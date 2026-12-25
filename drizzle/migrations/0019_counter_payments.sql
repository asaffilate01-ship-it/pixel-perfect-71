-- Install atomically with counter intake paused. No historical quote is enrolled.
create table mealdeck_private.counter_sales (
 id uuid primary key,
 tenant uuid not null, location uuid not null,
 device uuid references mealdeck_private.counter_devices, issuer uuid,
 digest bytea unique, recipient bytea unique, collector uuid,
 destination text not null check (destination in ('phone','cash')),
 created timestamptz not null default clock_timestamp(),
 claimed timestamptz, current_quote uuid, reserved timestamptz,
 order_id uuid unique references public.orders,
 check (num_nonnulls(device,issuer)=1),
 check (order_id is null or reserved is not null)
);
-- Retain superseded bindings. A late request must never become an ordinary checkout.
create table mealdeck_private.counter_quotes (
 quote_id uuid primary key references mealdeck_private.checkout_quotes,
 sale uuid not null references mealdeck_private.counter_sales,
 attempt uuid not null unique default gen_random_uuid()
);
create index counter_quotes_sale on mealdeck_private.counter_quotes(sale);
alter table mealdeck_private.counter_sales enable row level security;
alter table mealdeck_private.counter_quotes enable row level security;
revoke all on mealdeck_private.counter_sales,mealdeck_private.counter_quotes from public,anon,authenticated,service_role;
--> statement-breakpoint
-- Pairing and issue still use 0016. Serialise issue retries, takeover by the
-- issuing till and claims on the same row. Only a digest of each secret persists.
revoke execute on function public.md_counter_link(uuid,uuid,uuid,text,jsonb) from service_role;
create function public.md_counter_transfer(p_tenant uuid,p_location uuid,p_actor uuid,p_key text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 op text:=p_data->>'action'; draft uuid:=(p_data->>'draftId')::uuid;
 result jsonb; h bytea; receiver bytea; d uuid;
 s mealdeck_private.counter_sales%rowtype; b text;
begin
 if op in ('pair','heartbeat') then
   return public.md_counter_link(p_tenant,p_location,p_actor,p_key,p_data);
 elsif op='issue' and draft is not null then
   result:=public.md_counter_link(p_tenant,p_location,p_actor,p_key,p_data);
   h:=sha256(convert_to(result->>'token','UTF8'));
   select device into strict d from mealdeck_private.counter_links where digest=h;
   insert into mealdeck_private.counter_sales(id,tenant,location,device,issuer,destination)
    values(draft,p_tenant,p_location,d,p_actor,p_data->>'destination') on conflict(id) do nothing;
   select * into strict s from mealdeck_private.counter_sales where id=draft
    and tenant=p_tenant and location=p_location and device is not distinct from d
    and issuer is not distinct from p_actor for update;
   if s.recipient is not null or s.current_quote is not null or s.reserved is not null then raise exception 'counter_in_progress'; end if;
   delete from mealdeck_private.counter_links where digest=s.digest;
   update mealdeck_private.counter_sales set digest=h,destination=p_data->>'destination',claimed=null,collector=null where id=draft;
   return result;
 elsif op='inspect' and p_actor is not null then
   -- A second cashier can check a code without receiving a customer's
   -- basket, session, order reference or permission to collect.
   perform mealdeck_private.cash_authorize_locked(p_actor,p_tenant,p_location);
   select * into strict s from mealdeck_private.counter_sales
    where tenant=p_tenant and location=p_location
     and digest=sha256(convert_to(p_data->>'token','UTF8'))
     and claimed is not null for update;
   return jsonb_build_object('check',case
     when s.order_id is not null then 'order'
     when s.reserved is not null then 'reserved'
     else 'claimed' end);
 elsif op='claim' then
   if p_actor is not null then perform mealdeck_private.cash_authorize_locked(p_actor,p_tenant,p_location); end if;
   h:=sha256(convert_to(p_data->>'token','UTF8'));
   receiver:=sha256(convert_to((p_data->>'claimKey')::uuid::text,'UTF8'));
   select * into strict s from mealdeck_private.counter_sales where digest=h
    and tenant=p_tenant and location=p_location and destination=p_data->>'destination' for update;
   if receiver is null or (s.destination='cash')<>(p_actor is not null)
    or (s.claimed is not null and (s.recipient is distinct from receiver
        or s.collector is distinct from p_actor)) or s.reserved is not null
   then raise exception 'counter_in_progress'; end if;
   -- The one recipient may recover a lost response within the original TTL.
   -- Revocation deletes the link. Redemption never refreshes its expiry.
   select basket into strict b from mealdeck_private.counter_links where digest=h
    and tenant=p_tenant and location=p_location and expires>clock_timestamp() for update;
   update mealdeck_private.counter_sales set recipient=receiver,collector=p_actor,
    claimed=coalesce(claimed,clock_timestamp()) where id=s.id;
   return jsonb_build_object('basket',b,'bound',true);
 end if;
 raise exception 'counter_invalid';
end $$;
revoke all on function public.md_counter_transfer(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.md_counter_transfer(uuid,uuid,uuid,text,jsonb) to service_role;
--> statement-breakpoint
-- Quotes are made and validated by the existing checkout services. Attach
-- before disclosing a quote ID. Lock quote then sale, also in the tender path.
create function public.md_counter_payment(p_tenant uuid,p_location uuid,p_actor uuid,
 p_customer uuid,p_guest_hash text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 op text:=p_data->>'action'; draft uuid:=(p_data->>'draftId')::uuid;
 receiver bytea:=sha256(convert_to((p_data->>'claimKey')::uuid::text,'UTF8'));
 s mealdeck_private.counter_sales%rowtype; q mealdeck_private.checkout_quotes%rowtype;
 binding mealdeck_private.counter_quotes%rowtype; card mealdeck_private.stripe_orders%rowtype;
begin
 if num_nonnulls(p_actor,p_customer,p_guest_hash)<>1 then raise exception 'counter_identity'; end if;
 if p_actor is not null then perform mealdeck_private.cash_authorize_locked(p_actor,p_tenant,p_location); end if;
 select * into strict q from mealdeck_private.checkout_quotes where id=(p_data->>'quoteId')::uuid
  and tenant_id=p_tenant and location_id=p_location and staff_id is not distinct from p_actor
  and customer_id is not distinct from p_customer and
  ((p_guest_hash is null and guest_id is null) or exists(
   select 1 from mealdeck_private.guest_sessions g where g.id=guest_id and g.token_hash=p_guest_hash
   and g.tenant_id=p_tenant and g.location_id=p_location and g.revoked_at is null and g.expires_at>clock_timestamp()))
  for update;
 if op='attach' then
   if q.expires_at<=clock_timestamp() or num_nonnulls(receiver,draft)<>1
     or (p_actor is not null and not exists(select 1 from mealdeck_private.cash_checkout_quotes where quote_id=q.id))
     or exists(select 1 from mealdeck_private.stripe_orders where quote_id=q.id)
     or exists(select 1 from mealdeck_private.payment_orders where quote_id=q.id)
     or exists(select 1 from mealdeck_private.cash_orders where quote_id=q.id)
     or exists(select 1 from mealdeck_private.cash_closed_quotes where quote_id=q.id)
   then raise exception 'counter_quote_invalid'; end if;
   if draft is not null and p_actor is not null then
     -- The caller's unclaimed SMS and the current till draft are one sale.
     insert into mealdeck_private.counter_sales(id,tenant,location,issuer,destination)
      values(draft,p_tenant,p_location,p_actor,'cash') on conflict(id) do nothing;
     select * into strict s from mealdeck_private.counter_sales where id=draft and tenant=p_tenant
       and location=p_location and issuer=p_actor and recipient is null for update;
     delete from mealdeck_private.counter_links where digest=s.digest;
     update mealdeck_private.counter_sales set destination='cash',collector=p_actor,
       claimed=coalesce(claimed,clock_timestamp()),digest=null where id=s.id;
   else
     select * into strict s from mealdeck_private.counter_sales where recipient=receiver
      and tenant=p_tenant and location=p_location and collector is not distinct from p_actor
      and destination=case when p_actor is null then 'phone' else 'cash' end for update;
     if s.claimed+interval '30 minutes'<=clock_timestamp() or exists(
       select 1 from mealdeck_private.counter_devices where id=s.device and revoked is not null)
     then raise exception 'counter_expired'; end if;
   end if;
   if s.reserved is not null then raise exception 'counter_in_progress'; end if;
   insert into mealdeck_private.counter_quotes(quote_id,sale) values(q.id,s.id) returning * into binding;
   update mealdeck_private.counter_sales set current_quote=q.id where id=s.id;
   return jsonb_build_object('attemptId',binding.attempt);
 end if;
 select * into strict binding from mealdeck_private.counter_quotes where quote_id=q.id
   and attempt=(p_data->>'attemptId')::uuid;
 select * into strict s from mealdeck_private.counter_sales where id=binding.sale for update;
 if op='reserve' and p_actor is not null and s.collector=p_actor and s.destination='cash'
    and s.current_quote=q.id and s.reserved is null and q.expires_at>clock_timestamp()
    and not exists(select 1 from mealdeck_private.cash_closed_quotes where quote_id=q.id)
    and not exists(select 1 from mealdeck_private.counter_devices where id=s.device and revoked is not null) then
   update mealdeck_private.counter_sales set reserved=clock_timestamp() where id=s.id;
   return jsonb_build_object('reserved',true);
 elsif op='recover' and p_actor is null and s.recipient=receiver then
   if s.order_id is null then
     return jsonb_build_object('state',case when s.current_quote=q.id and q.expires_at>clock_timestamp()
       then 'retry' else 'review' end);
   end if;
   if s.current_quote is distinct from q.id then raise exception 'counter_in_progress'; end if;
   select * into strict card from mealdeck_private.stripe_orders where order_id=s.order_id
     and quote_id=q.id and attempt_id=binding.attempt;
   return jsonb_build_object('orderId',card.order_id,'state',
     case when card.captured_pence>0 or card.void_reason is not null or card.expires_at<=clock_timestamp()
       then 'receipt' else 'retry' end);
 end if;
 raise exception 'counter_in_progress';
end $$;
revoke all on function public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb) to service_role;
--> statement-breakpoint
-- Inside canonical preparation, before any provider request. A conflict rolls
-- back the entire order. Retry of an existing order uses its existing row.
create function mealdeck_private.counter_tender_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare b mealdeck_private.counter_quotes%rowtype; s mealdeck_private.counter_sales%rowtype;
begin
 select * into b from mealdeck_private.counter_quotes where quote_id=new.quote_id;
 if not found then return new; end if;
 select * into strict s from mealdeck_private.counter_sales where id=b.sale for update;
 if tg_table_name='payment_orders' then raise exception 'counter_wrong_tender'; end if;
 if new.attempt_id is distinct from b.attempt then raise exception 'counter_attempt_conflict'; end if;
 if tg_table_name='cash_closed_quotes' then
   if s.current_quote=b.quote_id and s.order_id is null and new.staff_id=s.collector then
     update mealdeck_private.counter_sales set reserved=null,current_quote=null where id=s.id;
   end if;
   return new;
 end if;
 if s.current_quote is distinct from b.quote_id or s.order_id is not null then raise exception 'counter_in_progress'; end if;
 if tg_table_name='cash_orders' then
   if s.destination<>'cash' or s.reserved is null or new.collector_id is distinct from s.collector then
     raise exception 'counter_cash_unreserved'; end if;
 elsif s.destination<>'phone' or s.reserved is not null or exists(
    select 1 from mealdeck_private.counter_devices where id=s.device and revoked is not null)
 then raise exception 'counter_wrong_tender'; end if;
 update mealdeck_private.counter_sales set order_id=new.order_id,reserved=coalesce(reserved,clock_timestamp())
  where id=s.id;
 return new;
end $$;
revoke all on function mealdeck_private.counter_tender_guard() from public,anon,authenticated,service_role;
create trigger counter_stripe before insert on mealdeck_private.stripe_orders
 for each row execute function mealdeck_private.counter_tender_guard();
create trigger counter_cash before insert on mealdeck_private.cash_orders
 for each row execute function mealdeck_private.counter_tender_guard();
create trigger counter_close before insert on mealdeck_private.cash_closed_quotes
 for each row execute function mealdeck_private.counter_tender_guard();
create trigger counter_shared before insert on mealdeck_private.payment_orders
 for each row execute function mealdeck_private.counter_tender_guard();

-- Apply immediately after 0019. The caller owns the transaction.
-- Fresh ordinary walk-ins keep a server binding when kiosk/SMS transfers are off.
do $check$
begin
 if to_regnamespace('dishbee_private') is not null or
    not exists(select from mealdeck_private.installation where singleton
     and business_id is not null and profile='mealdeck-independent-v1')
    or not exists(select from pg_class where oid='mealdeck_private.counter_sales'::regclass
       and relowner=current_user::regrole and relrowsecurity)
    or has_function_privilege('service_role','public.md_counter_link(uuid,uuid,uuid,text,jsonb)','execute')
    or not has_function_privilege('service_role','public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb)','execute')
 then raise exception 'review_counter_installation'; end if;
end $check$;

alter table mealdeck_private.counter_sales add column direct_cash boolean not null default false;
create function public.md_counter_direct_cash(p_tenant uuid,p_location uuid,p_actor uuid,
 p_customer uuid,p_guest_hash text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
 draft uuid:=(p_data->>'draftId')::uuid;
 quote uuid:=(p_data->>'quoteId')::uuid;
begin
 if p_actor is null or p_customer is not null or p_guest_hash is not null
    or p_data ? 'claimKey' or quote is null then raise exception 'counter_identity'; end if;
 perform mealdeck_private.cash_authorize_locked(p_actor,p_tenant,p_location);
 -- Match canonical quote-before-sale lock ordering. Only the first writer
 -- can designate a new ID as direct cash. Existing transfers are never converted.
 perform 1 from mealdeck_private.checkout_quotes
   where id=quote and staff_id=p_actor and tenant_id=p_tenant and location_id=p_location for update;
 if not found then raise exception 'counter_identity'; end if;
 if p_data->>'action'='attach' and draft is not null then
   insert into mealdeck_private.counter_sales(id,tenant,location,issuer,destination,direct_cash)
    values(draft,p_tenant,p_location,p_actor,'cash',true) on conflict(id) do nothing;
 elsif p_data->>'action'='reserve' and draft is null then
   select sale into strict draft from mealdeck_private.counter_quotes
    where quote_id=quote and attempt=(p_data->>'attemptId')::uuid;
 else raise exception 'counter_invalid'; end if;
 perform 1 from mealdeck_private.counter_sales where id=draft and tenant=p_tenant
    and location=p_location and issuer=p_actor and direct_cash and destination='cash'
    and digest is null and recipient is null and reserved is null and order_id is null for update;
 if not found then raise exception 'counter_in_progress'; end if;
 return public.md_counter_payment(p_tenant,p_location,p_actor,null,null,p_data);
end $$;
revoke all on function public.md_counter_direct_cash(uuid,uuid,uuid,uuid,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.md_counter_direct_cash(uuid,uuid,uuid,uuid,text,jsonb) to service_role;

do $verify$
declare f regprocedure := 'public.md_counter_direct_cash(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure;
begin
 if not exists (select from pg_proc where oid=f and proowner=current_user::regrole
       and prosecdef and proconfig @> array['search_path=pg_catalog'])
    or has_function_privilege('anon',f,'execute')
    or has_function_privilege('authenticated',f,'execute')
    or not has_function_privilege('service_role',f,'execute')
    or exists(select from mealdeck_private.counter_sales where direct_cash)
 then raise exception 'counter_direct_cash_installation_mismatch'; end if;
end $verify$;

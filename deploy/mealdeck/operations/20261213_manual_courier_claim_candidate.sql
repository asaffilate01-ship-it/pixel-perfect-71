-- Owner-review only, never auto-installed. Replaces the uninstalled #362 Uber-only claim candidate.
-- No approval rows, network calls, provider booking or payment changes.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;
do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('mealdeck_private.courier_booking_intents') is null
    or to_regclass('mealdeck_private.uber_dashboard_claims') is not null
    or to_regprocedure('mealdeck_private.courier_booking_context(uuid,uuid,uuid,uuid,uuid)') is null
    or to_regprocedure('public.mealdeck_ops_kds_transition_local_driver(uuid,uuid,uuid,text,text)') is null
  then raise exception 'mealdeck_manual_courier_wrong_installation'; end if;
end $guard$;
create table mealdeck_private.manual_courier_approvals (
  tenant_id uuid not null,location_id uuid not null,
  provider text not null check(provider in ('uber_direct','just_eat_go','deliveroo_express','stuart','third_party')),
  account_ref text not null check(account_ref ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  permission_reference text not null check(length(btrim(permission_reference)) between 1 and 500),
  approved_until timestamptz not null check(isfinite(approved_until)),
  max_fee_pence integer not null check(max_fee_pence between 0 and 100000),
  primary key(tenant_id,location_id,provider,account_ref),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id)
);
create table mealdeck_private.manual_courier_claims (
  order_id uuid primary key references mealdeck_private.local_driver_orders(order_id),
  claim_id uuid not null unique, tenant_id uuid not null,location_id uuid not null,
  provider text not null check(provider in ('uber_direct','just_eat_go','deliveroo_express','stuart','third_party')),
  account_ref text not null check(account_ref ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  store_order_id text not null check(store_order_id ~ '^[0-9]{4,19}$'),
  claimed_by uuid not null references auth.users(id),
  responsible_actor uuid not null references auth.users(id),
  max_fee_pence integer not null check(max_fee_pence between 0 and 100000),
  state text not null default 'claimed' check(state in ('claimed','uncertain','staff_recorded','handover_recorded','delivered_recorded')),
  version integer not null default 1 check(version between 1 and 2147483646),
  delivery_reference text check(delivery_reference ~ '^[A-Za-z0-9_.:-]{1,200}$'),
  fee_pence integer check(fee_pence between 0 and 100000),
  reviewed_fee_pence integer check(reviewed_fee_pence between 0 and 100000),
  handover_reference text check(handover_reference ~ '^[A-Za-z0-9_.:-]{1,200}$'),
  delivery_proof_reference text check(delivery_proof_reference ~ '^[A-Za-z0-9_.:-]{1,200}$'),
  claimed_at timestamptz not null default now(),updated_at timestamptz not null default now(),
  unique(tenant_id,location_id,store_order_id),
  unique(provider,account_ref,delivery_reference),
  check((state in ('claimed','uncertain') and delivery_reference is null and fee_pence is null)
    or (state in ('staff_recorded','handover_recorded','delivered_recorded') and delivery_reference is not null and fee_pence is not null)),
  check(reviewed_fee_pence is null or reviewed_fee_pence=fee_pence),
  check((handover_reference is not null)=(state in ('handover_recorded','delivered_recorded'))),
  check((delivery_proof_reference is not null)=(state='delivered_recorded'))
);
create table mealdeck_private.manual_courier_events (
  order_id uuid not null references mealdeck_private.manual_courier_claims(order_id),
  version integer not null,actor_id uuid not null references auth.users(id),
  action text not null, reference text, fee_pence integer, occurred_at timestamptz not null default now(),
  primary key(order_id,version)
);
alter table mealdeck_private.manual_courier_approvals enable row level security;
alter table mealdeck_private.manual_courier_claims enable row level security;
alter table mealdeck_private.manual_courier_events enable row level security;
revoke all on mealdeck_private.manual_courier_approvals,mealdeck_private.manual_courier_claims,
  mealdeck_private.manual_courier_events from public,anon,authenticated,service_role;

create function mealdeck_private.manual_courier_assert_scope(p_tenant uuid,p_location uuid)
returns void language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  perform mealdeck_private.courier_booking_assert_scope(actor,p_tenant,p_location);
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if aal<>'aal2' or not exists(select 1 from auth.mfa_factors where user_id=actor and status='verified')
  then raise exception 'mealdeck_manual_courier_mfa_required' using errcode='42501'; end if;
end $$;
create function mealdeck_private.manual_courier_summary(c mealdeck_private.manual_courier_claims,p_created boolean)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('orderId',c.order_id,'claimId',c.claim_id,'provider',c.provider,
    'accountRef',c.account_ref,'storeOrderId',c.store_order_id,'state',c.state,'version',c.version,
    'created',p_created,'responsibleForClaim',c.responsible_actor=auth.uid(),
    'maxFeePence',c.max_fee_pence,'staffDeliveryReference',c.delivery_reference,'staffFeePence',c.fee_pence,
    'feeReviewRequired',coalesce(c.fee_pence>c.max_fee_pence and c.reviewed_fee_pence is distinct from c.fee_pence,false),
    'handoverReference',c.handover_reference,'deliveryProofReference',c.delivery_proof_reference,
    'updatedAt',c.updated_at)
$$;

-- Same canonical lock as own-driver and external API booking. Never install the
-- old Uber-only draft alongside this alternative. No automatic fallback.
create function mealdeck_private.manual_courier_exclude_other()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.orders where id=new.order_id for update;
  if exists(select 1 from mealdeck_private.manual_courier_claims where order_id=new.order_id)
  then raise exception 'mealdeck_manual_courier_booking_exists'; end if;
  return new;
end $$;
create trigger manual_courier_exclusion before insert or update on mealdeck_private.driver_assignments
  for each row execute function mealdeck_private.manual_courier_exclude_other();
create trigger manual_courier_exclusion before insert on mealdeck_private.courier_booking_intents
  for each row execute function mealdeck_private.manual_courier_exclude_other();

-- Manual receipt/booking is never proof of collection or delivery. Only an
-- explicit, atomic evidence action can admit the canonical staff transition.
create function mealdeck_private.manual_courier_handover_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare c mealdeck_private.manual_courier_claims%rowtype;
begin
  if new.driver_status is not distinct from old.driver_status
    or new.driver_status not in ('with_driver','delivered') then return new; end if;
  perform 1 from public.orders where id=new.order_id for update;
  select * into c from mealdeck_private.manual_courier_claims where order_id=new.order_id;
  if not found then return new; end if;
  if new.driver_status='with_driver' and
    (old.driver_status<>'awaiting_driver' or c.state<>'handover_recorded' or c.handover_reference is null)
  then raise exception 'mealdeck_manual_courier_handover_unverified'; end if;
  if new.driver_status='delivered' and
    (old.driver_status<>'with_driver' or c.state<>'delivered_recorded' or c.delivery_proof_reference is null)
  then raise exception 'mealdeck_manual_courier_delivery_unverified'; end if;
  return new;
end $$;
create trigger manual_courier_handover_verified before update of driver_status on mealdeck_private.local_driver_orders
  for each row execute function mealdeck_private.manual_courier_handover_guard();

create function public.mealdeck_ops_manual_courier_claim(p_tenant uuid,p_location uuid,p_order uuid,p_claim uuid,p_provider text,p_account text)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare c mealdeck_private.manual_courier_claims%rowtype; a mealdeck_private.manual_courier_approvals%rowtype; n text;
begin
  perform mealdeck_private.manual_courier_assert_scope(p_tenant,p_location);
  if p_order is null or p_claim is null or p_provider is null or p_account is null
    or p_provider not in ('uber_direct','just_eat_go','deliveroo_express','stuart','third_party')
    or p_account !~ '^[A-Za-z0-9_.:-]{1,120}$'
  then raise exception 'mealdeck_manual_courier_invalid'; end if;
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_manual_courier_not_found'; end if;
  select * into c from mealdeck_private.manual_courier_claims where order_id=p_order;
  if found then return mealdeck_private.manual_courier_summary(c,false); end if;
  select * into a from mealdeck_private.manual_courier_approvals where tenant_id=p_tenant and location_id=p_location
    and provider=p_provider and account_ref=p_account for share;
  if not found or a.approved_until<=clock_timestamp() then raise exception 'mealdeck_manual_courier_disabled'; end if;
  perform 1 from mealdeck_private.local_driver_orders where order_id=p_order for update;
  perform 1 from public.mealdeck_pass_orders where order_id=p_order for update;
  perform mealdeck_private.courier_booking_context(auth.uid(),p_tenant,p_location,p_order,null);
  n:=mealdeck_private.paid_order_number(p_order);
  if n is null then raise exception 'mealdeck_manual_courier_not_ready'; end if;
  insert into mealdeck_private.manual_courier_claims(order_id,claim_id,tenant_id,location_id,provider,account_ref,
    store_order_id,claimed_by,responsible_actor,max_fee_pence)
    values(p_order,p_claim,p_tenant,p_location,p_provider,p_account,n,auth.uid(),auth.uid(),a.max_fee_pence) returning * into c;
  insert into mealdeck_private.manual_courier_events(order_id,version,actor_id,action) values(p_order,1,auth.uid(),'claim');
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'courier.manual.claim','order',p_order,jsonb_build_object('claimId',p_claim,'provider',p_provider));
  return mealdeck_private.manual_courier_summary(c,true);
end $$;
create function public.mealdeck_ops_manual_courier_read(p_tenant uuid,p_location uuid,p_order uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare c mealdeck_private.manual_courier_claims%rowtype;
begin
  perform mealdeck_private.manual_courier_assert_scope(p_tenant,p_location);
  select * into c from mealdeck_private.manual_courier_claims where order_id=p_order and tenant_id=p_tenant and location_id=p_location;
  if not found then return null; end if;
  return mealdeck_private.manual_courier_summary(c,false);
end $$;

-- The operator checks the original merchant dashboard/receipt and physical proof.
-- Reference fields are opaque record identifiers, never customer/contact data.
-- Takeover moves responsibility only; it cannot return new submission authority.
create function public.mealdeck_ops_manual_courier_record(
  p_tenant uuid,p_location uuid,p_order uuid,p_claim uuid,p_expected integer,p_action text,
  p_reference text,p_fee integer,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare c mealdeck_private.manual_courier_claims%rowtype; d mealdeck_private.local_driver_orders%rowtype;
  a mealdeck_private.manual_courier_approvals%rowtype; transition text; result jsonb;
begin
  perform mealdeck_private.manual_courier_assert_scope(p_tenant,p_location);
  if p_expected is null or p_expected<1 or p_expected>=2147483646 or p_confirmed is distinct from true
    or p_action is null or p_action not in ('uncertain','confirm_booking','takeover','approve_fee','handover','delivered')
    or (p_action='uncertain' and (p_reference is not null or p_fee is not null))
    or (p_action<>'uncertain' and (p_reference is null or p_reference !~ '^[A-Za-z0-9_.:-]{1,200}$'))
    or (p_action='confirm_booking' and (p_fee is null or p_fee not between 0 and 100000))
    or (p_action<>'confirm_booking' and p_fee is not null)
  then raise exception 'mealdeck_manual_courier_invalid'; end if;
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_manual_courier_not_found'; end if;
  select * into c from mealdeck_private.manual_courier_claims where order_id=p_order and claim_id=p_claim
    and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_manual_courier_not_found'; end if;
  if p_action in ('takeover','approve_fee') then
    if not mealdeck_ops_private.can_actor(auth.uid(),p_tenant,p_location,'staff.manage')
    then raise exception 'mealdeck_manual_courier_manager_required' using errcode='42501'; end if;
  elsif c.responsible_actor is distinct from auth.uid()
    then raise exception 'mealdeck_manual_courier_not_responsible' using errcode='42501';
  end if;
  if c.version=p_expected+1 and exists(select 1 from mealdeck_private.manual_courier_events e
    where e.order_id=p_order and e.version=c.version and e.actor_id=auth.uid() and e.action=p_action
      and e.reference is not distinct from p_reference and e.fee_pence is not distinct from p_fee)
    then return mealdeck_private.manual_courier_summary(c,false); end if;
  if c.version<>p_expected or c.state='delivered_recorded' then raise exception 'mealdeck_manual_courier_stale'; end if;
  if p_action='uncertain' and c.state='claimed' then c.state:='uncertain';
  elsif p_action='confirm_booking' and c.state in ('claimed','uncertain') then
    if c.provider='uber_direct' and p_reference !~ '^del_[A-Za-z0-9_-]{1,120}$'
      then raise exception 'mealdeck_manual_courier_invalid'; end if;
    c.state:='staff_recorded'; c.delivery_reference:=p_reference; c.fee_pence:=p_fee;
  elsif p_action='takeover' then
    if c.state='claimed' then c.state:='uncertain'; end if;
    c.responsible_actor:=auth.uid();
  elsif p_action='approve_fee' and c.state='staff_recorded' and c.fee_pence>c.max_fee_pence then
    select * into a from mealdeck_private.manual_courier_approvals where tenant_id=p_tenant and location_id=p_location
      and provider=c.provider and account_ref=c.account_ref for share;
    if not found or a.approved_until<=clock_timestamp() or a.max_fee_pence<c.fee_pence
    then raise exception 'mealdeck_manual_courier_fee_review_required'; end if;
    c.reviewed_fee_pence:=c.fee_pence;
  elsif p_action='handover' and c.state='staff_recorded' then
    if c.fee_pence>c.max_fee_pence and c.reviewed_fee_pence is distinct from c.fee_pence
    then raise exception 'mealdeck_manual_courier_fee_review_required'; end if;
    c.state:='handover_recorded'; c.handover_reference:=p_reference; transition:='with_driver';
  elsif p_action='delivered' and c.state='handover_recorded' then
    c.state:='delivered_recorded'; c.delivery_proof_reference:=p_reference; transition:='delivered';
  else raise exception 'mealdeck_manual_courier_transition_invalid'; end if;
  update mealdeck_private.manual_courier_claims set state=c.state,responsible_actor=c.responsible_actor,
    delivery_reference=c.delivery_reference,fee_pence=c.fee_pence,reviewed_fee_pence=c.reviewed_fee_pence,
    handover_reference=c.handover_reference,delivery_proof_reference=c.delivery_proof_reference,
    version=c.version+1,updated_at=clock_timestamp() where order_id=p_order returning * into c;
  if transition is not null then
    select * into strict d from mealdeck_private.local_driver_orders where order_id=p_order for update;
    if (transition='with_driver' and d.driver_status<>'awaiting_driver')
      or (transition='delivered' and d.driver_status<>'with_driver')
    then raise exception 'mealdeck_manual_courier_transition_invalid'; end if;
    result:=public.mealdeck_ops_kds_transition_local_driver(p_tenant,p_location,p_order,
      mealdeck_private.local_driver_version(d.order_id,d.driver_status,d.updated_at),transition);
    if result->>'ok' is distinct from 'true' or result->>'status' is distinct from transition
    then raise exception 'mealdeck_manual_courier_transition_unconfirmed'; end if;
  end if;
  insert into mealdeck_private.manual_courier_events(order_id,version,actor_id,action,reference,fee_pence)
    values(p_order,c.version,auth.uid(),p_action,p_reference,p_fee);
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'courier.manual.'||p_action,'order',p_order,
      jsonb_build_object('claimId',p_claim,'state',c.state,'version',c.version));
  return mealdeck_private.manual_courier_summary(c,false);
end $$;
revoke all on function mealdeck_private.manual_courier_assert_scope(uuid,uuid),
  mealdeck_private.manual_courier_summary(mealdeck_private.manual_courier_claims,boolean),
  mealdeck_private.manual_courier_exclude_other(),mealdeck_private.manual_courier_handover_guard()
  from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_manual_courier_claim(uuid,uuid,uuid,uuid,text,text),
  public.mealdeck_ops_manual_courier_read(uuid,uuid,uuid),
  public.mealdeck_ops_manual_courier_record(uuid,uuid,uuid,uuid,integer,text,text,integer,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_manual_courier_claim(uuid,uuid,uuid,uuid,text,text),
  public.mealdeck_ops_manual_courier_read(uuid,uuid,uuid),
  public.mealdeck_ops_manual_courier_record(uuid,uuid,uuid,uuid,integer,text,text,integer,boolean)
  to authenticated;
-- Authenticated staff board, not an authority to submit a dashboard job.
-- No addresses, phone numbers, credentials or provider network calls.
create function public.mealdeck_ops_manual_courier_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare accounts jsonb; claims jsonb; limited boolean;
begin
  perform mealdeck_private.manual_courier_assert_scope(p_tenant,p_location);
  select coalesce(jsonb_agg(jsonb_build_object('provider',a.provider,'accountRef',a.account_ref,
    'maxFeePence',a.max_fee_pence,'approvedUntil',a.approved_until) order by a.provider,a.account_ref),'[]'::jsonb)
    into accounts from (select * from mealdeck_private.manual_courier_approvals
      where tenant_id=p_tenant and location_id=p_location and approved_until>now()
      order by provider,account_ref limit 100)a;
  with candidates as (
    select c.*,row_number() over(order by (state='delivered_recorded'),updated_at desc,order_id) as pos
    from mealdeck_private.manual_courier_claims c where tenant_id=p_tenant and location_id=p_location
      and (state<>'delivered_recorded' or updated_at>=now()-interval '24 hours')
  )
  select coalesce(jsonb_agg(mealdeck_private.manual_courier_summary(c,false) order by q.pos)
    filter(where q.pos<=100),'[]'::jsonb),coalesce(max(q.pos)>100,false) into claims,limited
    from candidates q join mealdeck_private.manual_courier_claims c on c.order_id=q.order_id;
  limited:=limited or (select count(*)>100 from mealdeck_private.manual_courier_approvals
    where tenant_id=p_tenant and location_id=p_location and approved_until>now());
  return jsonb_build_object('tenantId',p_tenant,'locationId',p_location,'checkedAt',now(),
    'accounts',accounts,'claims',claims,'limited',limited);
end $$;
revoke all on function public.mealdeck_ops_manual_courier_board(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_manual_courier_board(uuid,uuid) to authenticated;
commit;

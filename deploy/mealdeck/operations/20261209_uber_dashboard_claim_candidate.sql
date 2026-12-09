-- Review candidate only. Not included in any installation or deployment workflow.
-- No approval rows are populated; no network calls or delivery state transitions.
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
    or to_regprocedure('mealdeck_private.courier_booking_context(uuid,uuid,uuid,uuid,uuid)') is null
  then raise exception 'mealdeck_uber_dashboard_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.uber_dashboard_approvals (
  tenant_id uuid not null,
  location_id uuid not null,
  approved_until timestamptz not null check(isfinite(approved_until)),
  max_fee_pence integer not null check(max_fee_pence between 0 and 100000),
  primary key(tenant_id,location_id)
);
create table if not exists mealdeck_private.uber_dashboard_claims (
  order_id uuid primary key references mealdeck_private.local_driver_orders(order_id),
  claim_id uuid not null unique,
  tenant_id uuid not null,
  location_id uuid not null,
  store_order_id text not null check(store_order_id ~ '^[0-9]{4,19}$'),
  claimed_by uuid not null references auth.users(id),
  claimed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  max_fee_pence integer not null check(max_fee_pence between 0 and 100000),
  state text not null default 'claimed' check(state in ('claimed','uncertain','staff_recorded')),
  version integer not null default 1 check(version between 1 and 3),
  staff_delivery_id text unique check(staff_delivery_id ~ '^del_[A-Za-z0-9_-]{1,120}$'),
  staff_fee_pence integer check(staff_fee_pence between 0 and 100000),
  unique(tenant_id,location_id,store_order_id),
  check(
    (state='staff_recorded' and staff_delivery_id is not null and staff_fee_pence is not null)
    or (state<>'staff_recorded' and staff_delivery_id is null and staff_fee_pence is null)
  )
);
alter table mealdeck_private.uber_dashboard_approvals enable row level security;
alter table mealdeck_private.uber_dashboard_claims enable row level security;
revoke all on mealdeck_private.uber_dashboard_approvals,mealdeck_private.uber_dashboard_claims
  from public,anon,authenticated,service_role;

create or replace function mealdeck_private.uber_dashboard_assert_scope(p_tenant uuid,p_location uuid)
returns void language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  perform mealdeck_private.courier_booking_assert_scope(actor,p_tenant,p_location);
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if aal<>'aal2' or not exists(select 1 from auth.mfa_factors
    where user_id=actor and status='verified')
  then raise exception 'mealdeck_uber_dashboard_mfa_required' using errcode='42501'; end if;
end $$;

create or replace function mealdeck_private.uber_dashboard_summary(
  b mealdeck_private.uber_dashboard_claims,p_created boolean
) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('orderId',b.order_id,'claimId',b.claim_id,
    'storeOrderId',b.store_order_id,'claimedByCurrentActor',b.claimed_by=auth.uid(),'state',b.state,
    'version',b.version,'created',p_created,'maxFeePence',b.max_fee_pence,
    'staffDeliveryId',b.staff_delivery_id,'staffFeePence',b.staff_fee_pence,
    'feeReviewRequired',coalesce(b.staff_fee_pence>b.max_fee_pence,false),
    'updatedAt',b.updated_at)
$$;

-- Reciprocal: all own and quote-bound external writes share the same order lock.
-- Do not replace or relax the existing own/external guards.
create or replace function mealdeck_private.uber_dashboard_exclude_other_dispatch()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.orders where id=new.order_id for update;
  if exists(select 1 from mealdeck_private.uber_dashboard_claims where order_id=new.order_id)
  then raise exception 'mealdeck_uber_dashboard_booking_exists'; end if;
  return new;
end $$;
drop trigger if exists uber_dashboard_exclusion on mealdeck_private.driver_assignments;
create trigger uber_dashboard_exclusion before insert or update on mealdeck_private.driver_assignments
  for each row execute function mealdeck_private.uber_dashboard_exclude_other_dispatch();
drop trigger if exists uber_dashboard_exclusion on mealdeck_private.courier_booking_intents;
create trigger uber_dashboard_exclusion before insert on mealdeck_private.courier_booking_intents
  for each row execute function mealdeck_private.uber_dashboard_exclude_other_dispatch();

-- Staff-entered evidence is never a provider pickup or delivery signal. Keep
-- both transitions blocked until a separate physical handover workflow exists.
create or replace function mealdeck_private.uber_dashboard_block_handover()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.driver_status is not distinct from old.driver_status
    or new.driver_status not in ('with_driver','delivered') then return new; end if;
  perform 1 from public.orders where id=new.order_id for update;
  if exists(select 1 from mealdeck_private.uber_dashboard_claims where order_id=new.order_id)
  then raise exception 'mealdeck_uber_dashboard_handover_unverified'; end if;
  return new;
end $$;
drop trigger if exists uber_dashboard_block_handover on mealdeck_private.local_driver_orders;
create trigger uber_dashboard_block_handover before update of driver_status on mealdeck_private.local_driver_orders
  for each row execute function mealdeck_private.uber_dashboard_block_handover();

create or replace function public.mealdeck_ops_uber_dashboard_claim(
  p_tenant uuid,p_location uuid,p_order uuid,p_claim uuid
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.uber_dashboard_claims%rowtype;
  approval mealdeck_private.uber_dashboard_approvals%rowtype; store_id text;
begin
  perform mealdeck_private.uber_dashboard_assert_scope(p_tenant,p_location);
  if p_order is null or p_claim is null then raise exception 'mealdeck_uber_dashboard_invalid'; end if;
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_uber_dashboard_not_found'; end if;
  select * into b from mealdeck_private.uber_dashboard_claims where order_id=p_order;
  if found then return mealdeck_private.uber_dashboard_summary(b,false); end if;
  select * into approval from mealdeck_private.uber_dashboard_approvals
    where tenant_id=p_tenant and location_id=p_location for share;
  if not found or approval.approved_until<=clock_timestamp()
  then raise exception 'mealdeck_uber_dashboard_disabled'; end if;
  perform 1 from mealdeck_private.local_driver_orders where order_id=p_order for update;
  perform 1 from public.mealdeck_pass_orders where order_id=p_order for update;
  -- Existing helper imposes real direct payment, acceptance, readiness, packing,
  -- recent order, awaiting-driver status and no own/API booking.
  perform mealdeck_private.courier_booking_context(auth.uid(),p_tenant,p_location,p_order,null);
  store_id:=mealdeck_private.paid_order_number(p_order);
  if store_id is null then raise exception 'mealdeck_uber_dashboard_not_ready'; end if;
  insert into mealdeck_private.uber_dashboard_claims(
    order_id,claim_id,tenant_id,location_id,store_order_id,claimed_by,max_fee_pence
  ) values(p_order,p_claim,p_tenant,p_location,store_id,auth.uid(),approval.max_fee_pence)
  returning * into b;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'courier.dashboard.claim','order',p_order,
      jsonb_build_object('claimId',p_claim,'storeOrderId',store_id));
  return mealdeck_private.uber_dashboard_summary(b,true);
end $$;

create or replace function public.mealdeck_ops_uber_dashboard_read(
  p_tenant uuid,p_location uuid,p_order uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b mealdeck_private.uber_dashboard_claims%rowtype;
begin
  perform mealdeck_private.uber_dashboard_assert_scope(p_tenant,p_location);
  select * into b from mealdeck_private.uber_dashboard_claims where order_id=p_order
    and tenant_id=p_tenant and location_id=p_location;
  if not found then return null; end if;
  return mealdeck_private.uber_dashboard_summary(b,false);
end $$;

create or replace function public.mealdeck_ops_uber_dashboard_record(
  p_tenant uuid,p_location uuid,p_order uuid,p_claim uuid,p_version integer,
  p_state text,p_staff_id text,p_fee_pence integer
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.uber_dashboard_claims%rowtype;
begin
  perform mealdeck_private.uber_dashboard_assert_scope(p_tenant,p_location);
  if p_version not between 1 and 3 or p_version is null or p_state is null or not (
     (p_state='uncertain' and p_staff_id is null and p_fee_pence is null)
     or (p_state='staff_recorded' and p_staff_id is not null and p_staff_id ~ '^del_[A-Za-z0-9_-]{1,120}$'
         and p_fee_pence is not null and p_fee_pence between 0 and 100000)
  ) then raise exception 'mealdeck_uber_dashboard_invalid'; end if;
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_uber_dashboard_not_found'; end if;
  select * into b from mealdeck_private.uber_dashboard_claims where order_id=p_order
    and tenant_id=p_tenant and location_id=p_location and claim_id=p_claim for update;
  if not found then raise exception 'mealdeck_uber_dashboard_not_found'; end if;
  if b.claimed_by is distinct from auth.uid()
  then raise exception 'mealdeck_uber_dashboard_not_claimant' using errcode='42501'; end if;
  if b.state=p_state and b.staff_delivery_id is not distinct from p_staff_id
    and b.staff_fee_pence is not distinct from p_fee_pence
  then return mealdeck_private.uber_dashboard_summary(b,false); end if;
  if b.version<>p_version or b.state='staff_recorded'
  then raise exception 'mealdeck_uber_dashboard_stale'; end if;
  update mealdeck_private.uber_dashboard_claims set state=p_state,staff_delivery_id=p_staff_id,
    staff_fee_pence=p_fee_pence,version=version+1,updated_at=clock_timestamp()
    where order_id=p_order returning * into b;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'courier.dashboard.record','order',p_order,
      jsonb_build_object('claimId',p_claim,'state',p_state,'version',b.version,
        'feeReviewRequired',coalesce(p_fee_pence>b.max_fee_pence,false)));
  return mealdeck_private.uber_dashboard_summary(b,false);
end $$;

revoke all on function mealdeck_private.uber_dashboard_assert_scope(uuid,uuid),
  mealdeck_private.uber_dashboard_summary(mealdeck_private.uber_dashboard_claims,boolean),
  mealdeck_private.uber_dashboard_exclude_other_dispatch(),
  mealdeck_private.uber_dashboard_block_handover() from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_uber_dashboard_claim(uuid,uuid,uuid,uuid),
  public.mealdeck_ops_uber_dashboard_read(uuid,uuid,uuid),
  public.mealdeck_ops_uber_dashboard_record(uuid,uuid,uuid,uuid,integer,text,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_uber_dashboard_claim(uuid,uuid,uuid,uuid),
  public.mealdeck_ops_uber_dashboard_read(uuid,uuid,uuid),
  public.mealdeck_ops_uber_dashboard_record(uuid,uuid,uuid,uuid,integer,text,text,integer)
  to authenticated;
commit;

-- Reviewed, additive native acceptance and reconciliation for MealDeck only.
-- Run after 20261129_marketplace_observe_board.sql. Installation enables no
-- connector. The old bridge dispatch and connector enabled locks stay intact.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regprocedure('public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb)') is null
    or to_regprocedure('public.mealdeck_ops_marketplace_board(uuid,uuid)') is null
    or to_regprocedure('mealdeck_ops_private.can_actor(uuid,uuid,uuid,text)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_marketplace_actions_wrong_installation'; end if;
end $guard$;

create table mealdeck_private.marketplace_native_action_settings(
  connector_id uuid primary key references mealdeck_private.marketplace_connectors(id),
  accept_enabled boolean not null default false,
  refresh_enabled boolean not null default false,
  registration text not null check(registration in ('deliveroo_tabletless','uber_order_manager_standard')),
  commissioned_at timestamptz,
  commissioning_reference text,
  permission_reference text,
  check(not(accept_enabled or refresh_enabled) or (commissioned_at is not null
    and nullif(btrim(commissioning_reference),'') is not null
    and nullif(btrim(permission_reference),'') is not null)),
  check(not accept_enabled or refresh_enabled)
);
create table mealdeck_private.marketplace_native_commands(
  id uuid primary key default gen_random_uuid(),
  connector_id uuid not null,
  order_id uuid not null unique,
  action text not null default 'accept' check(action='accept'),
  actor_id uuid not null references auth.users(id),
  requested_revision bigint not null check(requested_revision>0),
  created_at timestamptz not null default clock_timestamp(),
  status text not null check(status in ('sending','confirmed','needs_checking')),
  -- This token is returned only by the first atomic insertion. It is never
  -- reissued, and no worker or retry can claim another external mutation.
  dispatch_token uuid not null unique default gen_random_uuid(),
  dispatch_claimed_at timestamptz not null default clock_timestamp(),
  transport_outcome text check(transport_outcome in ('acknowledged','uncertain','rejected')),
  transport_recorded_at timestamptz,
  confirmed_at timestamptz,
  last_checked_at timestamptz,
  problem text check(problem in ('awaiting_source_confirmation','source_unavailable','source_cancelled','order_held','dispatch_uncertain')),
  foreign key(connector_id,order_id) references mealdeck_private.marketplace_orders(connector_id,id),
  check((transport_outcome is null)=(transport_recorded_at is null)),
  check((status='confirmed')=(confirmed_at is not null))
);
create index marketplace_native_commands_connector on mealdeck_private.marketplace_native_commands(connector_id);
alter table mealdeck_private.marketplace_native_action_settings enable row level security;
alter table mealdeck_private.marketplace_native_commands enable row level security;
revoke all on mealdeck_private.marketplace_native_action_settings,mealdeck_private.marketplace_native_commands
  from public,anon,authenticated,service_role;

alter table mealdeck_private.marketplace_orders
  add column preparation_requires_confirmation boolean,
  add column native_readback_claimed_at timestamptz,
  add column native_readback_token uuid;

-- Existing source history and outstanding commands must never be rebound to a
-- different external restaurant/order, even during an owner configuration edit.
-- Credential rotation and non-identity connector settings remain independent.
create function mealdeck_private.marketplace_immutable_source_identity()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='marketplace_orders' then
    if row(new.id,new.connector_id,new.tenant_id,new.location_id,new.external_order_id)
      is distinct from row(old.id,old.connector_id,old.tenant_id,old.location_id,old.external_order_id)
    then raise exception 'mealdeck_marketplace_order_identity_immutable'; end if;
  elsif row(new.id,new.tenant_id,new.location_id,new.platform,new.external_store_id)
    is distinct from row(old.id,old.tenant_id,old.location_id,old.platform,old.external_store_id)
    and (exists(select 1 from mealdeck_private.marketplace_orders where connector_id=old.id)
      or exists(select 1 from mealdeck_private.marketplace_native_events where connector_id=old.id))
  then raise exception 'mealdeck_marketplace_connector_identity_immutable'; end if;
  return new;
end $$;
revoke all on function mealdeck_private.marketplace_immutable_source_identity() from public,anon,authenticated,service_role;
create trigger marketplace_order_identity_immutable before update of id,connector_id,tenant_id,location_id,external_order_id
  on mealdeck_private.marketplace_orders for each row execute function mealdeck_private.marketplace_immutable_source_identity();
create trigger marketplace_connector_identity_immutable before update of id,tenant_id,location_id,platform,external_store_id
  on mealdeck_private.marketplace_connectors for each row execute function mealdeck_private.marketplace_immutable_source_identity();

-- A source event/GET is the only confirmation authority. A successful outbound
-- HTTP response cannot write accepted_at, source state or a kitchen release.
create function mealdeck_private.marketplace_confirm_native_acceptance()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.native_verified and new.payment_status='provider_prepaid' and new.hold_reason is null
    and new.platform_state in ('accepted','preparing','ready','handed_over') then
    update mealdeck_private.marketplace_native_commands set status='confirmed',
      confirmed_at=coalesce(confirmed_at,new.observed_at),last_checked_at=new.observed_at,problem=null
    where order_id=new.id and new.observed_at>=created_at-interval '5 seconds';
  elsif new.platform_state='cancelled' or new.hold_reason is not null or new.payment_status<>'provider_prepaid' then
    update mealdeck_private.marketplace_native_commands set
      status=case when status='confirmed' then status else 'needs_checking' end,
      last_checked_at=new.observed_at,
      problem=case when status='confirmed' then null when new.platform_state='cancelled' then 'source_cancelled' else 'order_held' end
    where order_id=new.id and new.observed_at>=created_at-interval '5 seconds';
  end if;
  return new;
end $$;
revoke all on function mealdeck_private.marketplace_confirm_native_acceptance() from public,anon,authenticated,service_role;
create trigger marketplace_confirm_native_acceptance after update of platform_state,observed_at,payment_status,hold_reason
  on mealdeck_private.marketplace_orders for each row execute function mealdeck_private.marketplace_confirm_native_acceptance();

-- Preserve the reviewed event ingestion transaction. Only native parsing can
-- supply the schedule flag; bridges cannot promote kitchen authority.
alter function public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb)
  rename to mealdeck_marketplace_ingest_native_event_observe_v1;
revoke all on function public.mealdeck_marketplace_ingest_native_event_observe_v1(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
create function public.mealdeck_marketplace_ingest_native_event(
  p_tenant uuid,p_location uuid,p_connector uuid,p_event jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_event jsonb:=p_event; r jsonb; v_requires boolean; o mealdeck_private.marketplace_orders%rowtype;
begin
  if current_setting('role',true)<>'service_role' then
    raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  if p_event->>'eventId' like 'readback:%' and not exists(
    select 1 from mealdeck_private.marketplace_orders r
    join mealdeck_private.marketplace_connectors c on c.id=r.connector_id
    where r.connector_id=p_connector and r.tenant_id=p_tenant and r.location_id=p_location
      and r.external_order_id=p_event->>'externalOrderId' and c.platform='uber_eats'
      and p_event->>'eventId'='readback:'||r.native_readback_token::text
      and r.native_readback_claimed_at>=clock_timestamp()-interval '1 minute')
  then raise exception 'mealdeck_marketplace_readback_claim_unverified'; end if;
  if p_event->'observation' ? 'preparationRequiresConfirmation' then
    if p_event->>'platform'<>'deliveroo'
      or jsonb_typeof(p_event->'observation'->'preparationRequiresConfirmation')<>'boolean'
    then raise exception 'mealdeck_marketplace_invalid_preparation_evidence'; end if;
    v_requires:=(p_event->'observation'->>'preparationRequiresConfirmation')::boolean;
    v_event:=jsonb_set(p_event,'{observation}',(p_event->'observation')-'preparationRequiresConfirmation');
  end if;
  r:=public.mealdeck_marketplace_ingest_native_event_observe_v1(p_tenant,p_location,p_connector,v_event);
  if v_requires is not null and not (r->>'replayed')::boolean and r->>'orderId' is not null then
    select * into o from mealdeck_private.marketplace_orders where id=(r->>'orderId')::uuid for update;
    if o.preparation_requires_confirmation is not null and o.preparation_requires_confirmation<>v_requires then
      raise exception 'mealdeck_marketplace_preparation_evidence_changed'; end if;
    update mealdeck_private.marketplace_orders set preparation_requires_confirmation=v_requires where id=o.id;
    if v_requires and o.platform_state in ('new','accepted') then r:=r||jsonb_build_object('held',true); end if;
  end if;
  return r;
end $$;
revoke all on function public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb) to service_role;

create function mealdeck_private.marketplace_native_action_metadata(p_actor uuid,p_order uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o mealdeck_private.marketplace_orders%rowtype; c mealdeck_private.marketplace_connectors%rowtype;
  s mealdeck_private.marketplace_native_action_settings%rowtype; a mealdeck_private.marketplace_native_commands%rowtype;
  v_allowed boolean; v_registration boolean; v_mode text; v_acceptance jsonb; v_status text; v_problem text;
begin
  select * into o from mealdeck_private.marketplace_orders where id=p_order;
  select * into c from mealdeck_private.marketplace_connectors where id=o.connector_id;
  select * into s from mealdeck_private.marketplace_native_action_settings where connector_id=c.id;
  select * into a from mealdeck_private.marketplace_native_commands where order_id=o.id;
  v_registration:=coalesce((c.platform='deliveroo' and s.registration='deliveroo_tabletless'
      and c.profile_id='deliveroo-order-events' and c.profile_version='1')
    or (c.platform='uber_eats' and s.registration='uber_order_manager_standard'
      and c.profile_id='uber-eats-order-api' and c.profile_version='2'),false);
  v_allowed:=coalesce(v_registration and c.ingestion_mode='native_api' and c.observe_enabled
    and exists(select 1 from public.kitchen_stations k where k.id=c.station_id and k.tenant_id=o.tenant_id
      and k.location_id=o.location_id and k.active)
    and mealdeck_ops_private.can_actor(p_actor,o.tenant_id,o.location_id,'orders.status'),false);
  v_mode:=case when v_allowed and s.refresh_enabled then
    case when c.platform='uber_eats' then 'source_readback' else 'signed_events' end else 'unsupported' end;
  if a.id is not null then
    v_status:=case when a.status='sending' and a.dispatch_claimed_at<now()-interval '30 seconds' then 'needs_checking' else a.status end;
    v_problem:=case when v_status='confirmed' then null
      when o.platform_state='cancelled' then 'source_cancelled'
      when o.hold_reason is not null or o.payment_status<>'provider_prepaid' then 'order_held'
      else a.problem end;
    v_acceptance:=jsonb_build_object('command_id',a.id,'status',v_status,'requested_at',a.created_at,
      'confirmed_at',a.confirmed_at,'last_checked_at',a.last_checked_at,'problem',v_problem);
  end if;
  return jsonb_build_object(
    'can_accept',coalesce(v_allowed and s.accept_enabled and a.id is null and o.platform_state='new'
      and o.native_verified and o.payment_status='provider_prepaid' and o.hold_reason is null
      and o.observed_at>=now()-case when c.platform='deliveroo' then interval '10 minutes' else interval '60 seconds' end,false),
    'can_refresh',coalesce(v_allowed and s.refresh_enabled,false),
    'refresh_mode',v_mode,'acceptance',v_acceptance);
end $$;
revoke all on function mealdeck_private.marketplace_native_action_metadata(uuid,uuid) from public,anon,authenticated,service_role;

-- Service verifies current Auth and enrolled MFA first. The SQL permission is
-- rechecked on every inspect, claim and recovery, including already claimed work.
create function public.mealdeck_marketplace_native_action_begin(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_action text,p_expected_revision bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o mealdeck_private.marketplace_orders%rowtype; c mealdeck_private.marketplace_connectors%rowtype;
  a mealdeck_private.marketplace_native_commands%rowtype; v_actions jsonb;
  v_dispatch uuid; v_readback uuid; v_execute boolean:=false;
begin
  if current_setting('role',true)<>'service_role' or p_actor is null
    or not exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,'orders.status')
    or not exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_action_forbidden' using errcode='42501'; end if;
  if p_action is null or p_action not in ('inspect','accept','refresh') or p_expected_revision is null or p_expected_revision<1
  then raise exception 'mealdeck_marketplace_invalid_action'; end if;
  -- Match ingestion's connector -> order lock order; a source cancellation wins
  -- before a new command can be admitted whenever it acquires this lock first.
  select c0.* into c from mealdeck_private.marketplace_connectors c0
    join mealdeck_private.marketplace_orders o0 on o0.connector_id=c0.id
    where o0.id=p_order and o0.tenant_id=p_tenant and o0.location_id=p_location
      and c0.tenant_id=p_tenant and c0.location_id=p_location for update of c0;
  if not found then raise exception 'mealdeck_marketplace_order_unavailable'; end if;
  select * into o from mealdeck_private.marketplace_orders where id=p_order for update;
  select * into a from mealdeck_private.marketplace_native_commands where order_id=o.id for update;
  v_actions:=mealdeck_private.marketplace_native_action_metadata(p_actor,o.id);
  if p_action='accept' and a.id is null then
    if o.revision<>p_expected_revision then raise exception 'mealdeck_marketplace_order_changed'; end if;
    if not (v_actions->>'can_accept')::boolean then raise exception 'mealdeck_marketplace_accept_unavailable'; end if;
    insert into mealdeck_private.marketplace_native_commands(connector_id,order_id,actor_id,requested_revision,status,problem)
      values(c.id,o.id,p_actor,o.revision,'sending','awaiting_source_confirmation') returning * into a;
    v_dispatch:=a.dispatch_token; v_execute:=true;
  elsif p_action='refresh' then
    if not (v_actions->>'can_refresh')::boolean then raise exception 'mealdeck_marketplace_refresh_unavailable'; end if;
  end if;
  -- The only automatic recovery is a GET/source-event check. This lease cannot
  -- grant another accept. Throttle manual refreshes to at most one GET/5 seconds.
  if (p_action='refresh' or v_execute) and (v_actions->>'refresh_mode')='source_readback'
    and (o.native_readback_claimed_at is null or o.native_readback_claimed_at<=clock_timestamp()-interval '5 seconds' or v_execute) then
    v_readback:=gen_random_uuid();
    update mealdeck_private.marketplace_orders set native_readback_claimed_at=clock_timestamp(),native_readback_token=v_readback where id=o.id;
  end if;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'orderId',o.id,
    'connectorId',c.id,'platform',c.platform,'externalStoreId',c.external_store_id,'externalOrderId',o.external_order_id,
    'serverTime',clock_timestamp(),'revision',o.revision,'platformState',o.platform_state,
    'nativeActions',mealdeck_private.marketplace_native_action_metadata(p_actor,o.id),
    'execute',v_execute,'dispatchToken',v_dispatch,'readbackToken',v_readback);
end $$;
revoke all on function public.mealdeck_marketplace_native_action_begin(uuid,uuid,uuid,uuid,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_native_action_begin(uuid,uuid,uuid,uuid,text,bigint) to service_role;

-- Record transport facts without treating them as acceptance. The unique token
-- binds the response to the original claim and a duplicate cannot change it.
create function public.mealdeck_marketplace_native_action_result(
  p_tenant uuid,p_location uuid,p_order uuid,p_command uuid,p_dispatch_token uuid,p_outcome text
) returns void language plpgsql security definer set search_path='' as $$
declare a mealdeck_private.marketplace_native_commands%rowtype;
begin
  if current_setting('role',true)<>'service_role' then
    raise exception 'mealdeck_marketplace_action_forbidden' using errcode='42501'; end if;
  if p_outcome not in ('acknowledged','uncertain','rejected') or p_outcome is null then
    raise exception 'mealdeck_marketplace_invalid_action_result'; end if;
  select a0.* into a from mealdeck_private.marketplace_native_commands a0
    join mealdeck_private.marketplace_orders o on o.id=a0.order_id
    where a0.id=p_command and a0.order_id=p_order and a0.dispatch_token=p_dispatch_token
      and o.tenant_id=p_tenant and o.location_id=p_location for update of a0;
  if not found then raise exception 'mealdeck_marketplace_action_result_unavailable'; end if;
  if a.transport_outcome is not null then
    if a.transport_outcome<>p_outcome then raise exception 'mealdeck_marketplace_action_result_conflict'; end if;
    return;
  end if;
  update mealdeck_private.marketplace_native_commands set transport_outcome=p_outcome,transport_recorded_at=clock_timestamp(),
    status=case when status='confirmed' then status when p_outcome='acknowledged' then 'sending' else 'needs_checking' end,
    problem=case when status='confirmed' then null when p_outcome='acknowledged' then 'awaiting_source_confirmation' else 'dispatch_uncertain' end
    where id=a.id;
end $$;
revoke all on function public.mealdeck_marketplace_native_action_result(uuid,uuid,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_native_action_result(uuid,uuid,uuid,uuid,uuid,text) to service_role;

alter function public.mealdeck_ops_marketplace_board(uuid,uuid) rename to mealdeck_ops_marketplace_board_observe_v1;
revoke all on function public.mealdeck_ops_marketplace_board_observe_v1(uuid,uuid) from public,anon,authenticated,service_role;
create function public.mealdeck_ops_marketplace_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b jsonb; rows jsonb;
begin
  b:=public.mealdeck_ops_marketplace_board_observe_v1(p_tenant,p_location);
  select coalesce(jsonb_agg(entry.value||jsonb_build_object(
    'preparation_requires_confirmation',c.platform='deliveroo' and coalesce(o.preparation_requires_confirmation,true),
    'kitchen_eligible',(entry.value->>'kitchen_eligible')::boolean and not
      (c.platform='deliveroo' and coalesce(o.preparation_requires_confirmation,true) and o.platform_state='accepted'),
    'native_actions',mealdeck_private.marketplace_native_action_metadata(auth.uid(),o.id)
  ) order by entry.ordinality),'[]'::jsonb) into rows
  from jsonb_array_elements(b->'orders') with ordinality entry(value,ordinality)
  join mealdeck_private.marketplace_orders o on o.id=(entry.value->>'order_id')::uuid
  join mealdeck_private.marketplace_connectors c on c.id=o.connector_id;
  return jsonb_set(b,'{orders}',rows);
end $$;
revoke all on function public.mealdeck_ops_marketplace_board(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_marketplace_board(uuid,uuid) to authenticated;
commit;

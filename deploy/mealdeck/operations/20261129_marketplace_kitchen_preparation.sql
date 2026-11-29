-- Reviewed manual owner operation for the independent MealDeck database.
-- Apply after just_eat_courier_evidence. Installing this operation enables no
-- preparation or provider-ready connection. Source/commercial facts stay owned
-- by authenticated native intake; local work never grants payment or handover.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.marketplace_native_action_settings') is null
    or to_regprocedure('mealdeck_private.marketplace_courier_safe(uuid)') is null
    or to_regprocedure('public.mealdeck_marketplace_native_action_begin(uuid,uuid,uuid,uuid,text,bigint)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_marketplace_preparation_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.marketplace_preparation_settings(
  connector_id uuid primary key references mealdeck_private.marketplace_connectors(id),
  preparation_enabled boolean not null default false,
  ready_enabled boolean not null default false,
  commissioned_at timestamptz,
  commissioning_reference text,
  permission_reference text,
  check(not ready_enabled or preparation_enabled),
  check(not(preparation_enabled or ready_enabled) or
    (commissioned_at is not null and isfinite(commissioned_at)
      and nullif(btrim(commissioning_reference),'') is not null
      and nullif(btrim(permission_reference),'') is not null)),
  check(commissioning_reference is null or length(commissioning_reference)<=500),
  check(permission_reference is null or length(permission_reference)<=500)
);
create table if not exists mealdeck_private.marketplace_preparation_state(
  order_id uuid primary key,
  connector_id uuid not null,
  snapshot_sha256 text not null check(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  revision bigint not null check(revision between 1 and 9007199254740991),
  packed_at timestamptz,
  packed_by uuid references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid not null references auth.users(id),
  unique(connector_id,order_id),
  foreign key(connector_id,order_id) references mealdeck_private.marketplace_orders(connector_id,id),
  check((packed_at is null)=(packed_by is null)),
  check(packed_at is null or isfinite(packed_at))
);
create table if not exists mealdeck_private.marketplace_ready_commands(
  id uuid primary key default gen_random_uuid(),
  connector_id uuid not null,
  order_id uuid not null unique,
  actor_id uuid not null references auth.users(id),
  source_revision bigint not null check(source_revision>0),
  preparation_revision bigint not null check(preparation_revision>0),
  snapshot_sha256 text not null check(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  -- This capability is returned only by the first insertion. There is no
  -- retry/worker claim, even when the process stops before or during the POST.
  dispatch_token uuid not null unique default gen_random_uuid(),
  status text not null default 'sending' check(status in ('sending','acknowledged','needs_checking')),
  transport_outcome text check(transport_outcome in ('acknowledged','uncertain','rejected')),
  transport_recorded_at timestamptz,
  foreign key(connector_id,order_id) references mealdeck_private.marketplace_preparation_state(connector_id,order_id),
  check((transport_outcome is null)=(transport_recorded_at is null)),
  check((status='sending')=(transport_outcome is null)),
  check((status='acknowledged')=(transport_outcome is not distinct from 'acknowledged')),
  check(transport_recorded_at is null or transport_recorded_at>=created_at)
);
create index if not exists marketplace_preparation_state_connector
  on mealdeck_private.marketplace_preparation_state(connector_id);
create index if not exists marketplace_ready_commands_connector
  on mealdeck_private.marketplace_ready_commands(connector_id);
alter table mealdeck_private.marketplace_preparation_settings enable row level security;
alter table mealdeck_private.marketplace_preparation_state enable row level security;
alter table mealdeck_private.marketplace_ready_commands enable row level security;
revoke all on mealdeck_private.marketplace_preparation_settings,
  mealdeck_private.marketplace_preparation_state,mealdeck_private.marketplace_ready_commands
  from public,anon,authenticated,service_role;

-- Harden the existing acceptance gate without changing its history, transport
-- contract or source-only confirmation trigger. Future/infinite commissioning
-- is not completed approval, even when an enabled row passed an old constraint.
create or replace function mealdeck_private.marketplace_native_action_metadata(p_actor uuid,p_order uuid)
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
    and isfinite(c.commissioned_at) and c.commissioned_at<=now()
    and length(btrim(c.commissioning_reference)) between 1 and 500
    and length(btrim(c.permission_reference)) between 1 and 500
    and isfinite(s.commissioned_at) and s.commissioned_at<=now()
    and length(btrim(s.commissioning_reference)) between 1 and 500
    and length(btrim(s.permission_reference)) between 1 and 500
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

create or replace function public.mealdeck_marketplace_native_action_begin(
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
  select c0.* into c from mealdeck_private.marketplace_connectors c0
    join mealdeck_private.marketplace_orders o0 on o0.connector_id=c0.id
    where o0.id=p_order and o0.tenant_id=p_tenant and o0.location_id=p_location
      and c0.tenant_id=p_tenant and c0.location_id=p_location for update of c0;
  if not found then raise exception 'mealdeck_marketplace_order_unavailable'; end if;
  -- A withdrawal holding this row first must commit before admission can read
  -- its settings. This also covers the first command when no ledger row exists.
  perform 1 from mealdeck_private.marketplace_native_action_settings where connector_id=c.id for share;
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

-- Compare every original line, quantity, option and note. Local readiness is
-- never an opportunity to drop an inconvenient line or replace purchased food.
create or replace function mealdeck_private.marketplace_preparation_items_match(p_order uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_typeof(o.snapshot->'items')='array'
    and jsonb_array_length(o.snapshot->'items') between 1 and 200
    and (select count(*) from mealdeck_private.marketplace_order_items i where i.order_id=o.id)
      =jsonb_array_length(o.snapshot->'items')
    and not exists(select 1 from jsonb_array_elements(o.snapshot->'items') with ordinality e(value,position)
      left join mealdeck_private.marketplace_order_items i on i.order_id=o.id
        and i.connector_id=o.connector_id and i.external_line_id=e.value->>'externalLineId'
      where i.id is null or row(i.position,i.name,i.quantity,i.unit_price_pence,i.modifiers,i.notes)
        is distinct from row(e.position::integer,e.value->>'name',(e.value->>'quantity')::integer,
          (e.value->>'unitPricePence')::integer,e.value->'modifiers',e.value->>'notes')),false)
  from mealdeck_private.marketplace_orders o where o.id=p_order
$$;

create or replace function mealdeck_private.marketplace_preparation_metadata(p_actor uuid,p_order uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare o mealdeck_private.marketplace_orders%rowtype; c mealdeck_private.marketplace_connectors%rowtype;
  s mealdeck_private.marketplace_preparation_settings%rowtype; p mealdeck_private.marketplace_preparation_state%rowtype;
  a mealdeck_private.marketplace_ready_commands%rowtype; lines jsonb; signal jsonb;
  allowed boolean; send_allowed boolean; all_ready boolean;
begin
  select * into o from mealdeck_private.marketplace_orders where id=p_order;
  if not found then return null; end if;
  select * into c from mealdeck_private.marketplace_connectors where id=o.connector_id;
  select * into s from mealdeck_private.marketplace_preparation_settings where connector_id=c.id;
  select * into p from mealdeck_private.marketplace_preparation_state where order_id=o.id;
  select * into a from mealdeck_private.marketplace_ready_commands where order_id=o.id;
  select jsonb_agg(jsonb_build_object('external_line_id',e.value->>'externalLineId',
      'ready_at',case when p.order_id is not null then i.ready_at end) order by e.position),
    coalesce(bool_and(i.id is not null and i.ready_at is not null),false)
    into lines,all_ready
    from jsonb_array_elements(o.snapshot->'items') with ordinality e(value,position)
    left join mealdeck_private.marketplace_order_items i on i.order_id=o.id
      and i.connector_id=o.connector_id and i.external_line_id=e.value->>'externalLineId';
  allowed:=coalesce(a.id is null and s.preparation_enabled
    and isfinite(s.commissioned_at) and s.commissioned_at<=now()
    and length(btrim(s.commissioning_reference)) between 1 and 500
    and length(btrim(s.permission_reference)) between 1 and 500
    and c.ingestion_mode='native_api' and c.observe_enabled
    and isfinite(c.commissioned_at) and c.commissioned_at<=now()
    and length(btrim(c.commissioning_reference)) between 1 and 500
    and length(btrim(c.permission_reference)) between 1 and 500
    and ((c.platform='deliveroo' and c.profile_id='deliveroo-order-events' and c.profile_version='1')
      or (c.platform='uber_eats' and c.profile_id='uber-eats-order-api' and c.profile_version='2')
      or (c.platform='just_eat' and c.profile_id='jet-connect-dispatch' and c.profile_version='0.0.1'))
    and o.native_verified and o.payment_status='provider_prepaid' and o.hold_reason is null
    and o.platform_state in ('accepted','preparing','ready')
    and (o.not_before is null or o.not_before<=now())
    and not(c.platform='deliveroo' and coalesce(o.preparation_requires_confirmation,true) and o.platform_state='accepted')
    and exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id=o.tenant_id)
    and exists(select 1 from public.tenant_locations l where l.id=o.location_id and l.tenant_id=o.tenant_id and l.slug='shared-kitchen' and l.active)
    and exists(select 1 from public.kitchen_stations k where k.id=c.station_id and k.tenant_id=o.tenant_id and k.location_id=o.location_id and k.active)
    and exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    and mealdeck_ops_private.can_actor(p_actor,o.tenant_id,o.location_id,'orders.read')
    and mealdeck_ops_private.can_actor(p_actor,o.tenant_id,o.location_id,'orders.status')
    and mealdeck_private.marketplace_preparation_items_match(o.id)
    and (p.order_id is null or p.snapshot_sha256=encode(sha256(convert_to(o.snapshot::text,'UTF8')),'hex'))
    and (p.order_id is not null or not exists(select 1 from mealdeck_private.marketplace_order_items i where i.order_id=o.id and i.ready_at is not null)),false);
  send_allowed:=coalesce(allowed and s.ready_enabled and c.platform='deliveroo'
    and o.fulfilment='platform_delivery' and o.platform_state in ('accepted','preparing')
    and p.packed_at is not null and all_ready
    and (mealdeck_private.marketplace_native_action_metadata(p_actor,o.id)->>'can_refresh')::boolean
    and o.external_order_id ~* '^gb:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false);
  if a.id is not null then
    signal:=jsonb_build_object('command_id',a.id,'status',a.status,'requested_at',a.created_at,
      'acknowledged_at',case when a.status='acknowledged' then a.transport_recorded_at end,
      'problem',case when a.status='acknowledged' then null when a.status='sending' then 'awaiting_acknowledgement'
        when a.transport_outcome='rejected' then 'provider_rejected' else 'dispatch_uncertain' end);
  end if;
  return jsonb_build_object('revision',coalesce(p.revision,0),'item_states',lines,'packed_at',p.packed_at,
    'can_update',allowed,'can_send_ready',send_allowed,'ready_signal',signal);
end $$;

create or replace function public.mealdeck_marketplace_preparation_begin(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_action text,
  p_expected_revision bigint,p_expected_preparation_revision bigint,p_external_line_id text,p_value boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare o mealdeck_private.marketplace_orders%rowtype; c mealdeck_private.marketplace_connectors%rowtype;
  p mealdeck_private.marketplace_preparation_state%rowtype; a mealdeck_private.marketplace_ready_commands%rowtype;
  i mealdeck_private.marketplace_order_items%rowtype; metadata jsonb; v_now timestamptz;
  v_dispatch uuid; v_occurred timestamptz; changed boolean:=false; prior jsonb;
begin
  if current_setting('role',true)<>'service_role' or p_actor is null
    or not exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,'orders.read')
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,'orders.status')
    or not exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_preparation_forbidden' using errcode='42501'; end if;
  if p_expected_revision is null or p_expected_revision not between 1 and 9007199254740991
    or p_expected_preparation_revision is null or p_expected_preparation_revision not between 0 and 9007199254740991
    or p_action is null or p_action not in ('inspect','set_item_ready','set_packed','claim_ready')
    or (p_action='set_item_ready' and (p_value is null or p_external_line_id is null
      or length(p_external_line_id) not between 1 and 200 or p_external_line_id<>btrim(p_external_line_id) or p_external_line_id ~ '[[:cntrl:]]'))
    or (p_action='set_packed' and (p_external_line_id is not null or p_value is null))
    or (p_action in ('inspect','claim_ready') and (p_external_line_id is not null or p_value is not null))
  then raise exception 'mealdeck_marketplace_preparation_invalid'; end if;
  select c0.* into c from mealdeck_private.marketplace_connectors c0
    join mealdeck_private.marketplace_orders o0 on o0.connector_id=c0.id
    where o0.id=p_order and o0.tenant_id=p_tenant and o0.location_id=p_location
      and c0.tenant_id=p_tenant and c0.location_id=p_location for update of c0;
  if not found then raise exception 'mealdeck_marketplace_preparation_unavailable'; end if;
  perform 1 from mealdeck_private.marketplace_native_action_settings where connector_id=c.id for share;
  perform 1 from mealdeck_private.marketplace_preparation_settings where connector_id=c.id for share;
  select * into o from mealdeck_private.marketplace_orders where id=p_order for update;
  select * into p from mealdeck_private.marketplace_preparation_state where order_id=o.id for update;
  select * into a from mealdeck_private.marketplace_ready_commands where order_id=o.id for update;
  perform id from mealdeck_private.marketplace_order_items where order_id=o.id order by position for update;
  metadata:=mealdeck_private.marketplace_preparation_metadata(p_actor,o.id);
  if p_action<>'inspect' and not(p_action='claim_ready' and a.id is not null) then
    if o.revision<>p_expected_revision or coalesce(p.revision,0)<>p_expected_preparation_revision
    then raise exception 'mealdeck_marketplace_preparation_changed'; end if;
    if not coalesce((metadata->>'can_update')::boolean,false)
    then raise exception 'mealdeck_marketplace_preparation_unavailable'; end if;
    v_now:=clock_timestamp(); prior:=metadata;
    if p_action='set_item_ready' then
      select * into i from mealdeck_private.marketplace_order_items
        where order_id=o.id and connector_id=c.id and external_line_id=p_external_line_id;
      if not found then raise exception 'mealdeck_marketplace_preparation_invalid'; end if;
      changed:=(i.ready_at is not null) is distinct from p_value;
      if changed then
        update mealdeck_private.marketplace_order_items set ready_at=case when p_value then v_now end where id=i.id;
      end if;
    elsif p_action='set_packed' then
      if p_value and exists(select 1 from mealdeck_private.marketplace_order_items where order_id=o.id and ready_at is null)
      then raise exception 'mealdeck_marketplace_preparation_all_items_required'; end if;
      changed:=(p.packed_at is not null) is distinct from p_value;
    else
      if not coalesce((metadata->>'can_send_ready')::boolean,false)
      then raise exception 'mealdeck_marketplace_ready_unavailable'; end if;
      insert into mealdeck_private.marketplace_ready_commands(connector_id,order_id,actor_id,
        source_revision,preparation_revision,snapshot_sha256,created_at)
      values(c.id,o.id,p_actor,o.revision,p.revision,p.snapshot_sha256,v_now) returning * into a;
      v_dispatch:=a.dispatch_token; v_occurred:=a.created_at; changed:=true;
    end if;
    if changed then
      insert into mealdeck_private.marketplace_preparation_state(order_id,connector_id,snapshot_sha256,
        revision,packed_at,packed_by,updated_at,updated_by)
      values(o.id,c.id,encode(sha256(convert_to(o.snapshot::text,'UTF8')),'hex'),1,
        case when p_action='set_packed' and p_value then v_now end,
        case when p_action='set_packed' and p_value then p_actor end,v_now,p_actor)
      on conflict(order_id) do update set revision=marketplace_preparation_state.revision+1,
        packed_at=case when p_action='set_packed' then excluded.packed_at
          when p_action='set_item_ready' and not p_value then null else marketplace_preparation_state.packed_at end,
        packed_by=case when p_action='set_packed' then excluded.packed_by
          when p_action='set_item_ready' and not p_value then null else marketplace_preparation_state.packed_by end,
        updated_at=v_now,updated_by=p_actor;
      insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
      values(p_tenant,p_location,p_actor,'marketplace.preparation.'||p_action,'marketplace_order',o.id,
        jsonb_build_object('revision',prior->'revision','packed_at',prior->'packed_at'),
        jsonb_build_object('revision',(select revision from mealdeck_private.marketplace_preparation_state where order_id=o.id),
          'externalLineId',p_external_line_id,'value',p_value,'commandId',a.id));
    end if;
  end if;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'orderId',o.id,
    'connectorId',c.id,'platform',c.platform,'externalStoreId',c.external_store_id,'externalOrderId',o.external_order_id,
    'serverTime',clock_timestamp(),'revision',o.revision,'platformState',o.platform_state,
    'preparation',mealdeck_private.marketplace_preparation_metadata(p_actor,o.id),
    'execute',v_dispatch is not null,'dispatchToken',v_dispatch,'occurredAt',v_occurred);
end $$;

create or replace function public.mealdeck_marketplace_ready_result(
  p_tenant uuid,p_location uuid,p_order uuid,p_command uuid,p_dispatch_token uuid,p_outcome text
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare c mealdeck_private.marketplace_connectors%rowtype; a mealdeck_private.marketplace_ready_commands%rowtype;
  p mealdeck_private.marketplace_preparation_state%rowtype; o mealdeck_private.marketplace_orders%rowtype;
  v_now timestamptz:=clock_timestamp();
begin
  if current_setting('role',true)<>'service_role'
    or not exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location and slug='shared-kitchen')
  then raise exception 'mealdeck_marketplace_preparation_forbidden' using errcode='42501'; end if;
  if p_outcome is null or p_outcome not in ('acknowledged','uncertain','rejected')
  then raise exception 'mealdeck_marketplace_preparation_invalid'; end if;
  select c0.* into c from mealdeck_private.marketplace_connectors c0
    join mealdeck_private.marketplace_orders o0 on o0.connector_id=c0.id
    join mealdeck_private.marketplace_ready_commands a0 on a0.order_id=o0.id and a0.connector_id=c0.id
    where o0.id=p_order and o0.tenant_id=p_tenant and o0.location_id=p_location
      and c0.tenant_id=p_tenant and c0.location_id=p_location and c0.platform='deliveroo'
      and a0.id=p_command and a0.dispatch_token=p_dispatch_token for update of c0;
  if not found then raise exception 'mealdeck_marketplace_ready_result_unavailable'; end if;
  select * into o from mealdeck_private.marketplace_orders where id=p_order for update;
  select * into p from mealdeck_private.marketplace_preparation_state where order_id=o.id for update;
  select * into a from mealdeck_private.marketplace_ready_commands where id=p_command for update;
  if a.snapshot_sha256<>p.snapshot_sha256 or a.snapshot_sha256<>encode(sha256(convert_to(o.snapshot::text,'UTF8')),'hex')
    or p.packed_at is null or not mealdeck_private.marketplace_preparation_items_match(o.id)
    or exists(select 1 from mealdeck_private.marketplace_order_items where order_id=o.id and ready_at is null)
  then raise exception 'mealdeck_marketplace_ready_result_unavailable'; end if;
  if a.transport_outcome is not null then
    if a.transport_outcome<>p_outcome then raise exception 'mealdeck_marketplace_ready_result_conflict'; end if;
  else
    update mealdeck_private.marketplace_ready_commands set transport_outcome=p_outcome,
      transport_recorded_at=v_now,status=case when p_outcome='acknowledged' then 'acknowledged' else 'needs_checking' end
      where id=a.id;
    update mealdeck_private.marketplace_preparation_state set revision=revision+1,updated_at=v_now where order_id=o.id returning * into p;
  end if;
  return jsonb_build_object('recorded',true,'commandId',a.id,'checkedAt',clock_timestamp(),'preparationRevision',p.revision);
end $$;

-- Keep native acceptance, scheduling and Just Eat courier evidence intact.
-- Saved local/command history remains visible after withdrawal; only its
-- capabilities fall. Source order revision is never advanced by local work.
create or replace function public.mealdeck_ops_marketplace_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b jsonb; rows jsonb;
begin
  b:=public.mealdeck_ops_marketplace_board_observe_v1(p_tenant,p_location);
  select coalesce(jsonb_agg(entry.value||jsonb_build_object(
    'preparation_requires_confirmation',c.platform='deliveroo' and coalesce(o.preparation_requires_confirmation,true),
    'kitchen_eligible',(entry.value->>'kitchen_eligible')::boolean and not
      (c.platform='deliveroo' and coalesce(o.preparation_requires_confirmation,true) and o.platform_state='accepted'),
    'native_actions',mealdeck_private.marketplace_native_action_metadata(auth.uid(),o.id),
    'courier_evidence',mealdeck_private.marketplace_courier_safe(o.id),
    'preparation',mealdeck_private.marketplace_preparation_metadata(auth.uid(),o.id)
  ) order by entry.ordinality),'[]'::jsonb) into rows
  from jsonb_array_elements(b->'orders') with ordinality entry(value,ordinality)
  join mealdeck_private.marketplace_orders o on o.id=(entry.value->>'order_id')::uuid
  join mealdeck_private.marketplace_connectors c on c.id=o.connector_id;
  return jsonb_set(b,'{orders}',rows);
end $$;

revoke all on function mealdeck_private.marketplace_native_action_metadata(uuid,uuid),
  mealdeck_private.marketplace_preparation_items_match(uuid),mealdeck_private.marketplace_preparation_metadata(uuid,uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_marketplace_preparation_begin(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean),
  public.mealdeck_marketplace_ready_result(uuid,uuid,uuid,uuid,uuid,text),
  public.mealdeck_marketplace_native_action_begin(uuid,uuid,uuid,uuid,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_preparation_begin(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean),
  public.mealdeck_marketplace_ready_result(uuid,uuid,uuid,uuid,uuid,text),
  public.mealdeck_marketplace_native_action_begin(uuid,uuid,uuid,uuid,text,bigint) to service_role;
revoke all on function public.mealdeck_ops_marketplace_board(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_marketplace_board(uuid,uuid) to authenticated;
commit;

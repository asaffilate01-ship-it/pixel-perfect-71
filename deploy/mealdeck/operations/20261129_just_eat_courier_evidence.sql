-- Read-only JET Connect courier evidence for the independent MealDeck kitchen.
-- Manual database-owner operation after marketplace_native_actions. No source
-- order, payment, acceptance, packing, assignment or KDS handover is changed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.marketplace_native_action_settings') is null
    or to_regprocedure('public.mealdeck_ops_marketplace_board_observe_v1(uuid,uuid)') is null
    or to_regprocedure('mealdeck_private.marketplace_native_action_metadata(uuid,uuid)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_marketplace_courier_wrong_installation'; end if;
end $guard$;

-- The callback's orderID is used only after the operator has recorded evidence
-- that it is this connector's exact dispatch id, never its display reference.
create table if not exists mealdeck_private.marketplace_courier_settings (
  connector_id uuid primary key references mealdeck_private.marketplace_connectors(id),
  identity_mode text not null default 'dispatch_id_exact' check(identity_mode='dispatch_id_exact'),
  enabled boolean not null default false,
  commissioned_at timestamptz,
  permission_reference text,
  mapping_evidence_reference text,
  check(permission_reference is null or length(permission_reference)<=500),
  check(mapping_evidence_reference is null or length(mapping_evidence_reference)<=500),
  check(not enabled or (commissioned_at is not null and isfinite(commissioned_at)
    and nullif(btrim(permission_reference),'') is not null
    and nullif(btrim(mapping_evidence_reference),'') is not null))
);
alter table mealdeck_private.marketplace_courier_settings enable row level security;
revoke all on mealdeck_private.marketplace_courier_settings from public,anon,authenticated,service_role;

create table if not exists mealdeck_private.marketplace_courier_receipts (
  connector_id uuid not null references mealdeck_private.marketplace_connectors(id),
  external_order_id text not null check(length(external_order_id) between 1 and 200
    and external_order_id=btrim(external_order_id) and external_order_id !~ '[[:cntrl:]]'),
  status text not null check(status in ('driverArrivingAtRestaurant','driverAtRestaurant','onItsWay','delivered')),
  happened_at timestamptz not null check(isfinite(happened_at)),
  body_sha256 text not null check(body_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz not null default clock_timestamp(),
  -- Null records that the callback arrived before the exact native source
  -- order. It is an immutable receipt fact, not a request to create an order.
  order_id_at_receipt uuid,
  disposition text not null check(disposition in ('reported','stale','conflict')),
  primary key(connector_id,external_order_id,happened_at,status),
  foreign key(connector_id,order_id_at_receipt)
    references mealdeck_private.marketplace_orders(connector_id,id)
);
create index if not exists marketplace_courier_receipts_retention
  on mealdeck_private.marketplace_courier_receipts(connector_id,received_at);
alter table mealdeck_private.marketplace_courier_receipts enable row level security;
revoke all on mealdeck_private.marketplace_courier_receipts from public,anon,authenticated,service_role;

-- A reduced pending projection can precede order injection. Only the board's
-- exact native-order join can reveal it. Independent revision never grants
-- restaurant acceptance or advances the source order's own revision.
create table if not exists mealdeck_private.marketplace_courier_evidence (
  connector_id uuid not null references mealdeck_private.marketplace_connectors(id),
  external_order_id text not null check(length(external_order_id) between 1 and 200
    and external_order_id=btrim(external_order_id) and external_order_id !~ '[[:cntrl:]]'),
  status text not null check(status in ('driverArrivingAtRestaurant','driverAtRestaurant','onItsWay','delivered')),
  reported_at timestamptz not null check(isfinite(reported_at)),
  received_at timestamptz not null,
  latest_event_at timestamptz not null check(isfinite(latest_event_at)),
  latest_received_at timestamptz not null,
  problem text check(problem in ('status_regressed','same_time_conflict')),
  revision bigint not null default 1 check(revision>0),
  primary key(connector_id,external_order_id),
  check(reported_at<=latest_event_at)
);
create index if not exists marketplace_courier_evidence_pending_retention
  on mealdeck_private.marketplace_courier_evidence(connector_id,latest_received_at);
alter table mealdeck_private.marketplace_courier_evidence enable row level security;
revoke all on mealdeck_private.marketplace_courier_evidence from public,anon,authenticated,service_role;

create or replace function mealdeck_private.marketplace_courier_identity_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='marketplace_courier_settings' then
    if new.connector_id is distinct from old.connector_id or new.identity_mode is distinct from old.identity_mode
    then raise exception 'mealdeck_marketplace_courier_identity_immutable'; end if;
  elsif row(new.id,new.tenant_id,new.location_id,new.platform,new.external_store_id)
    is distinct from row(old.id,old.tenant_id,old.location_id,old.platform,old.external_store_id)
    and (exists(select 1 from mealdeck_private.marketplace_courier_receipts where connector_id=old.id)
      or exists(select 1 from mealdeck_private.marketplace_courier_evidence where connector_id=old.id))
  then raise exception 'mealdeck_marketplace_courier_identity_immutable'; end if;
  return new;
end $$;
drop trigger if exists marketplace_courier_settings_identity on mealdeck_private.marketplace_courier_settings;
create trigger marketplace_courier_settings_identity before update on mealdeck_private.marketplace_courier_settings
  for each row execute function mealdeck_private.marketplace_courier_identity_guard();
drop trigger if exists marketplace_courier_connector_identity on mealdeck_private.marketplace_connectors;
create trigger marketplace_courier_connector_identity before update of id,tenant_id,location_id,platform,external_store_id
  on mealdeck_private.marketplace_connectors for each row execute function mealdeck_private.marketplace_courier_identity_guard();

create or replace function mealdeck_private.marketplace_courier_safe(p_order uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('source','just_eat_driver_status','status',e.status,
    'reported_at',e.reported_at,'received_at',e.received_at,'revision',e.revision,
    'verification',case when e.problem is null then 'reported' else 'needs_checking' end,'problem',e.problem)
  from mealdeck_private.marketplace_orders o
  join mealdeck_private.marketplace_connectors c on c.id=o.connector_id
  join mealdeck_private.marketplace_courier_settings s on s.connector_id=c.id
  join mealdeck_private.marketplace_courier_evidence e
    on e.connector_id=o.connector_id and e.external_order_id=o.external_order_id
  join public.kitchen_stations station on station.id=c.station_id
    and station.tenant_id=o.tenant_id and station.location_id=o.location_id and station.active
  where o.id=p_order and o.native_verified and o.fulfilment='platform_delivery' and o.platform_state<>'cancelled'
    and c.platform='just_eat' and c.ingestion_mode='native_api' and c.observe_enabled
    and c.profile_id='jet-connect-dispatch' and c.profile_version='0.0.1'
    and c.commissioned_at<=now() and nullif(btrim(c.commissioning_reference),'') is not null
    and nullif(btrim(c.permission_reference),'') is not null
    and s.enabled and s.identity_mode='dispatch_id_exact' and s.commissioned_at<=now()
    and nullif(btrim(s.permission_reference),'') is not null and nullif(btrim(s.mapping_evidence_reference),'') is not null
    and e.reported_at>=o.placed_at-interval '5 minutes'
$$;

create or replace function public.mealdeck_marketplace_receive_courier_status(
  p_tenant uuid,p_location uuid,p_connector uuid,p_event jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare c mealdeck_private.marketplace_connectors%rowtype;
  e mealdeck_private.marketplace_courier_evidence%rowtype;
  event_time timestamptz; seen_at timestamptz; source_order uuid;
  v_status text; external_id text; disposition text:='reported'; v_problem text;
begin
  if coalesce(current_setting('role',true),'')<>'service_role'
    or (jsonb_typeof(p_event)='object' and p_event ?& array
      ['externalStoreId','externalOrderId','status','happenedAt','bodySha256']
      and p_event-array['externalStoreId','externalOrderId','status','happenedAt','bodySha256']='{}'::jsonb
      and jsonb_typeof(p_event->'externalStoreId')='string'
      and length(p_event->>'externalStoreId') between 1 and 200
      and p_event->>'externalStoreId'=btrim(p_event->>'externalStoreId')
      and (p_event->>'externalStoreId') !~ '[[:cntrl:]]'
      and jsonb_typeof(p_event->'externalOrderId')='string'
      and length(p_event->>'externalOrderId') between 1 and 200
      and p_event->>'externalOrderId'=btrim(p_event->>'externalOrderId')
      and (p_event->>'externalOrderId') !~ '[[:cntrl:]]'
      and jsonb_typeof(p_event->'status')='string'
      and p_event->>'status' in ('driverArrivingAtRestaurant','driverAtRestaurant','onItsWay','delivered')
      and jsonb_typeof(p_event->'happenedAt')='string' and length(p_event->>'happenedAt')<=64
      and p_event->>'happenedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]+)?(Z|\+00:00)$'
      and jsonb_typeof(p_event->'bodySha256')='string' and p_event->>'bodySha256' ~ '^[a-f0-9]{64}$') is not true
  then raise exception 'mealdeck_marketplace_courier_invalid' using errcode='42501'; end if;
  if not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_courier_forbidden' using errcode='42501'; end if;

  -- Connector first matches native order/cancellation intake lock order. A
  -- settings withdrawal cannot pass the following share lock mid-receipt.
  select connector.* into c from mealdeck_private.marketplace_connectors connector
    join public.kitchen_stations station on station.id=connector.station_id
      and station.tenant_id=p_tenant and station.location_id=p_location and station.active
    where connector.id=p_connector and connector.tenant_id=p_tenant and connector.location_id=p_location
      and connector.platform='just_eat' and connector.external_store_id=p_event->>'externalStoreId'
      and connector.ingestion_mode='native_api' and connector.observe_enabled
      and connector.profile_id='jet-connect-dispatch' and connector.profile_version='0.0.1'
      and connector.commissioned_at<=clock_timestamp()
      and nullif(btrim(connector.commissioning_reference),'') is not null
      and nullif(btrim(connector.permission_reference),'') is not null for update of connector;
  if not found then raise exception 'mealdeck_marketplace_courier_forbidden' using errcode='42501'; end if;
  perform 1 from mealdeck_private.marketplace_courier_settings s where s.connector_id=c.id
    and s.enabled and s.identity_mode='dispatch_id_exact' and s.commissioned_at<=clock_timestamp()
    and nullif(btrim(s.permission_reference),'') is not null
    and nullif(btrim(s.mapping_evidence_reference),'') is not null for share;
  if not found then raise exception 'mealdeck_marketplace_courier_forbidden' using errcode='42501'; end if;
  seen_at:=clock_timestamp();
  begin event_time:=(p_event->>'happenedAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow
    then raise exception 'mealdeck_marketplace_courier_invalid_time'; end;
  if not isfinite(event_time) or event_time<seen_at-interval '30 days' or event_time>seen_at+interval '5 minutes'
  then raise exception 'mealdeck_marketplace_courier_invalid_time'; end if;
  external_id:=p_event->>'externalOrderId'; v_status:=p_event->>'status';
  if exists(select 1 from mealdeck_private.marketplace_courier_receipts r
    where r.connector_id=c.id and r.external_order_id=external_id and r.happened_at=event_time and r.status=v_status)
  then return jsonb_build_object('received',true,'duplicate',true,'checkedAt',clock_timestamp()); end if;

  -- No order is fabricated or changed. Pending evidence remains bound to its
  -- immutable connector and exact source id until the guarded board join fits.
  select o.id into source_order from mealdeck_private.marketplace_orders o
    where o.connector_id=c.id and o.external_order_id=external_id;
  delete from mealdeck_private.marketplace_courier_receipts where (connector_id,external_order_id,happened_at,status) in
    (select r.connector_id,r.external_order_id,r.happened_at,r.status
      from mealdeck_private.marketplace_courier_receipts r where r.connector_id=c.id
        and r.received_at<seen_at-interval '30 days' order by r.received_at limit 500);
  delete from mealdeck_private.marketplace_courier_evidence where (connector_id,external_order_id) in
    (select pending.connector_id,pending.external_order_id from mealdeck_private.marketplace_courier_evidence pending
      where pending.connector_id=c.id and pending.latest_received_at<seen_at-interval '30 days'
        and not exists(select 1 from mealdeck_private.marketplace_orders o
          where o.connector_id=pending.connector_id and o.external_order_id=pending.external_order_id)
      order by pending.latest_received_at limit 500);
  if (select count(*) from mealdeck_private.marketplace_courier_receipts r
      where r.connector_id=c.id and r.external_order_id=external_id)>=128
    or (select count(*) from mealdeck_private.marketplace_courier_receipts r
      where r.connector_id=c.id and r.received_at>=seen_at-interval '24 hours')>=10000
    or (source_order is null and (select count(*) from mealdeck_private.marketplace_courier_receipts r
      where r.connector_id=c.id and r.received_at>=seen_at-interval '24 hours' and r.order_id_at_receipt is null)>=1000)
  then raise exception 'mealdeck_marketplace_courier_receipt_limit'; end if;

  select * into e from mealdeck_private.marketplace_courier_evidence evidence
    where evidence.connector_id=c.id and evidence.external_order_id=external_id for update;
  if not found then
    insert into mealdeck_private.marketplace_courier_evidence
      (connector_id,external_order_id,status,reported_at,received_at,latest_event_at,latest_received_at)
      values(c.id,external_id,v_status,event_time,seen_at,event_time,seen_at);
  elsif event_time<e.latest_event_at then
    disposition:='stale';
  else
    v_problem:=case when event_time=e.latest_event_at then 'same_time_conflict'
      when array_position(array['driverArrivingAtRestaurant','driverAtRestaurant','onItsWay','delivered'],v_status)
        <array_position(array['driverArrivingAtRestaurant','driverAtRestaurant','onItsWay','delivered'],e.status)
      then 'status_regressed' end;
    if v_problem is not null then disposition:='conflict'; end if;
    update mealdeck_private.marketplace_courier_evidence set
      status=case when v_problem is null then v_status else status end,
      reported_at=case when v_problem is null then event_time else reported_at end,
      received_at=case when v_problem is null then seen_at else received_at end,
      latest_event_at=event_time,latest_received_at=seen_at,problem=v_problem,revision=revision+1
      where connector_id=c.id and external_order_id=external_id;
  end if;
  insert into mealdeck_private.marketplace_courier_receipts
    (connector_id,external_order_id,status,happened_at,body_sha256,received_at,order_id_at_receipt,disposition)
    values(c.id,external_id,v_status,event_time,p_event->>'bodySha256',seen_at,source_order,disposition);
  return jsonb_build_object('received',true,'duplicate',false,'checkedAt',clock_timestamp());
end $$;

-- Extend the current native-action board projection; retain its exact scoped
-- authority, preparation rules and capability metadata.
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
    'courier_evidence',mealdeck_private.marketplace_courier_safe(o.id)
  ) order by entry.ordinality),'[]'::jsonb) into rows
  from jsonb_array_elements(b->'orders') with ordinality entry(value,ordinality)
  join mealdeck_private.marketplace_orders o on o.id=(entry.value->>'order_id')::uuid
  join mealdeck_private.marketplace_connectors c on c.id=o.connector_id;
  return jsonb_set(b,'{orders}',rows);
end $$;

revoke all on function mealdeck_private.marketplace_courier_identity_guard(),
  mealdeck_private.marketplace_courier_safe(uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_marketplace_receive_courier_status(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_receive_courier_status(uuid,uuid,uuid,jsonb) to service_role;
revoke all on function public.mealdeck_ops_marketplace_board(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_marketplace_board(uuid,uuid) to authenticated;
commit;

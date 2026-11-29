-- Reviewed additive operation for the independent MealDeck database.
-- Install after 20261128_marketplace_ledger_foundation.sql. Installation leaves
-- every connector disabled. Commission exact provider/store/profile identities
-- separately before setting observe_enabled. Merchant commands remain locked.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;
do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.marketplace_connectors') is null
    or to_regprocedure('mealdeck_ops_private.kds_assert_scope(uuid,uuid,text)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_marketplace_independent_foundation_required'; end if;
  if exists(select 1 from information_schema.columns where table_schema='mealdeck_private'
      and table_name='marketplace_connectors' and column_name='observe_enabled')
  then raise exception 'mealdeck_marketplace_observe_already_installed'; end if;
end $guard$;

alter table mealdeck_private.marketplace_connectors
  drop constraint marketplace_connectors_platform_check;
alter table mealdeck_private.marketplace_connectors
  add constraint marketplace_connectors_platform_check
    check(platform in ('deliveroo','uber_eats','just_eat')),
  add column observe_enabled boolean not null default false,
  add column ingestion_mode text not null default 'bridge' check(ingestion_mode in ('bridge','native_api')),
  add constraint marketplace_observe_commissioned check(not observe_enabled or
    (commissioned_at is not null and commissioning_reference is not null and permission_reference is not null
      and length(btrim(commissioning_reference)) between 1 and 500
      and length(btrim(permission_reference)) between 1 and 500));

alter table mealdeck_private.marketplace_orders
  drop constraint marketplace_orders_hold_reason_check;
alter table mealdeck_private.marketplace_orders
  add constraint marketplace_orders_hold_reason_check
    check(hold_reason in ('snapshot_changed','state_regressed','stale_intake')),
  add column payment_status text not null default 'unverified'
    check(payment_status in ('provider_prepaid','cash_due','unverified')),
  add column native_verified boolean not null default false,
  add column source_event_at timestamptz,
  add column not_before timestamptz,
  add constraint marketplace_native_payment check(payment_status<>'provider_prepaid' or native_verified);

create table mealdeck_private.marketplace_native_events(
  connector_id uuid not null references mealdeck_private.marketplace_connectors(id),
  event_id text not null check(length(event_id) between 1 and 300),
  external_order_id text not null check(length(external_order_id) between 1 and 200),
  body_sha256 text not null check(body_sha256 ~ '^[a-f0-9]{64}$'),
  kind text not null check(kind in ('order','cancelled','held')),
  occurred_at timestamptz not null,received_at timestamptz not null default now(),
  order_id uuid,
  primary key(connector_id,event_id),
  foreign key(connector_id,order_id) references mealdeck_private.marketplace_orders(connector_id,id)
);
create index marketplace_native_events_cancellation
  on mealdeck_private.marketplace_native_events(connector_id,external_order_id) where kind='cancelled';
alter table mealdeck_private.marketplace_native_events enable row level security;
revoke all on mealdeck_private.marketplace_native_events from public,anon,authenticated,service_role;

-- Validation repeats the public wire boundary because a service credential
-- cannot turn incomplete/malformed JSON into kitchen evidence via direct RPC.
create function mealdeck_private.marketplace_observation_valid(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare i jsonb; m jsonb; line_ids text[] := '{}';
begin
  if (jsonb_typeof(p)='object' and p ?& array['platform','externalStoreId','externalOrderId',
      'displayReference','state','fulfilment','paymentResponsibility','currency','totalPence',
      'placedAt','observedAt','items','evidence'] and
      p-array['platform','externalStoreId','externalOrderId','displayReference','state','fulfilment',
        'paymentResponsibility','paymentStatus','cashDuePence','currency','totalPence','placedAt','observedAt','items','notes','evidence']='{}'::jsonb
      and p->>'platform' in ('deliveroo','uber_eats','just_eat')
      and p->>'state' in ('new','accepted','preparing','ready','handed_over','cancelled')
      and p->>'fulfilment' in ('collection','platform_delivery','merchant_delivery')
      and p->>'paymentResponsibility'='platform' and p->>'currency'='GBP'
      and (not p ? 'paymentStatus' or p->>'paymentStatus' in ('provider_prepaid','cash_due','unverified'))
      and (not p ? 'cashDuePence' or p->'cashDuePence'='null'::jsonb
        or (jsonb_typeof(p->'cashDuePence')='number' and p->>'cashDuePence' ~ '^\d+$'
          and (p->>'cashDuePence')::numeric between 0 and 10000000))
      and jsonb_typeof(p->'totalPence')='number' and p->>'totalPence' ~ '^\d+$'
      and (p->>'totalPence')::numeric between 0 and 10000000
      and jsonb_typeof(p->'items')='array' and jsonb_array_length(p->'items') between 1 and 200
      and length(p->>'externalStoreId') between 1 and 200
      and length(p->>'externalOrderId') between 1 and 200
      and length(p->>'displayReference') between 1 and 80
      and jsonb_typeof(p->'externalStoreId')='string'
      and jsonb_typeof(p->'externalOrderId')='string' and jsonb_typeof(p->'displayReference')='string'
      and p->>'externalStoreId'=btrim(p->>'externalStoreId')
      and p->>'externalOrderId'=btrim(p->>'externalOrderId')
      and p->>'displayReference'=btrim(p->>'displayReference')
      and (p->>'externalStoreId') !~ '[[:cntrl:]]'
      and (p->>'externalOrderId') !~ '[[:cntrl:]]'
      and (p->>'displayReference') !~ '[[:cntrl:]]'
      and length(coalesce(p->>'notes',''))<=1000
      and (not p ? 'notes' or p->'notes'='null'::jsonb or jsonb_typeof(p->'notes')='string')
      and jsonb_typeof(p->'placedAt')='string' and jsonb_typeof(p->'observedAt')='string'
      and (p->>'placedAt')::timestamptz <= (p->>'observedAt')::timestamptz
      and isfinite((p->>'placedAt')::timestamptz) and isfinite((p->>'observedAt')::timestamptz)
      and jsonb_typeof(p->'evidence')='object'
      and p->'evidence' ?& array['profileId','profileVersion']
      and (p->'evidence')-array['profileId','profileVersion']='{}'::jsonb
      and length(p->'evidence'->>'profileId') between 1 and 120
      and length(p->'evidence'->>'profileVersion') between 1 and 80
      and jsonb_typeof(p->'evidence'->'profileId')='string'
      and jsonb_typeof(p->'evidence'->'profileVersion')='string') is not true
  then return false; end if;
  for i in select value from jsonb_array_elements(p->'items') loop
    if (jsonb_typeof(i)='object' and i ?& array['externalLineId','name','quantity','unitPricePence','modifiers']
      and i-array['externalLineId','name','quantity','unitPricePence','modifiers','notes']='{}'::jsonb
      and jsonb_typeof(i->'externalLineId')='string' and length(btrim(i->>'externalLineId')) between 1 and 200
      and jsonb_typeof(i->'name')='string' and length(btrim(i->>'name')) between 1 and 300
      and (i->>'name') !~ '[[:cntrl:]]' and (i->>'externalLineId') !~ '[[:cntrl:]]'
      and jsonb_typeof(i->'quantity')='number' and i->>'quantity' ~ '^\d+$'
      and (i->>'quantity')::numeric between 1 and 999
      and (i->'unitPricePence'='null'::jsonb or (jsonb_typeof(i->'unitPricePence')='number'
        and i->>'unitPricePence' ~ '^\d+$' and (i->>'unitPricePence')::numeric between 0 and 10000000))
      and length(coalesce(i->>'notes',''))<=1000
      and (not i ? 'notes' or i->'notes'='null'::jsonb or jsonb_typeof(i->'notes')='string')
      and jsonb_typeof(i->'modifiers')='array' and jsonb_array_length(i->'modifiers')<=100
      and not ((i->>'externalLineId')=any(line_ids))) is not true
    then return false; end if;
    line_ids := array_append(line_ids,i->>'externalLineId');
    for m in select value from jsonb_array_elements(i->'modifiers') loop
      if (jsonb_typeof(m)='object' and m ?& array['name','quantity']
        and m-array['name','quantity']='{}'::jsonb
        and jsonb_typeof(m->'name')='string' and length(btrim(m->>'name')) between 1 and 300
        and (m->>'name') !~ '[[:cntrl:]]'
        and jsonb_typeof(m->'quantity')='number' and m->>'quantity' ~ '^\d+$'
        and (m->>'quantity')::numeric between 1 and 999) is not true
      then return false; end if;
    end loop;
  end loop;
  return true;
exception when others then return false;
end $$;
revoke all on function mealdeck_private.marketplace_observation_valid(jsonb)
  from public,anon,authenticated,service_role;

create function public.mealdeck_marketplace_observe_bridge(
  p_tenant uuid,p_location uuid,p_token_hash text,p_input jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare c mealdeck_private.marketplace_connectors%rowtype;
  o mealdeck_private.marketplace_orders%rowtype;
  p jsonb; v_snapshot jsonb; v_now timestamptz := clock_timestamp(); v_observed timestamptz;
  v_replay boolean := false; v_changed boolean := false; v_hold text; v_new_rank integer; v_old_rank integer;
begin
  if coalesce(current_setting('role',true),'')<>'service_role'
    or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
    or (jsonb_typeof(p_input)='object' and p_input ?& array['op','connectorId','payload']
      and p_input-array['op','connectorId','payload']='{}'::jsonb) is not true
  then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  if not exists(select 1 from mealdeck_private.installation where singleton and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location
      and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  -- This single connector lock serializes duplicate insert and state/snapshot
  -- reconciliation, and makes disabling observation race-safe.
  select * into c from mealdeck_private.marketplace_connectors
    where id=(p_input->>'connectorId')::uuid and tenant_id=p_tenant and location_id=p_location
      and token_hash=p_token_hash and observe_enabled and ingestion_mode='bridge'
      and commissioned_at<=v_now and commissioning_reference is not null and permission_reference is not null
    for update;
  if not found then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  p := p_input->'payload';
  if (jsonb_typeof(p)='object' and jsonb_typeof(p->'evidence')='object'
    and p->'evidence'->>'profileId'=c.profile_id
    and p->'evidence'->>'profileVersion'=c.profile_version
    and (p->'evidence')-array['profileId','profileVersion']='{}'::jsonb) is not true
  then raise exception 'mealdeck_marketplace_profile_mismatch'; end if;

  -- Observation commissioning never grants merchant-action execution.
  if p_input->>'op'='claim' then
    if p-array['evidence']<>'{}'::jsonb then raise exception 'mealdeck_marketplace_invalid'; end if;
    return jsonb_build_object('command',null);
  end if;
  if p_input->>'op' not in ('observe','heartbeat') then
    raise exception 'mealdeck_marketplace_commands_not_commissioned';
  end if;
  v_observed := (p->>'observedAt')::timestamptz;
  if v_observed is null or not isfinite(v_observed) or v_observed<v_now-interval '60 seconds'
    or v_observed>v_now+interval '5 seconds'
  then raise exception 'mealdeck_marketplace_stale_observation'; end if;
  if p_input->>'op'='heartbeat' then
    if (p ?& array['evidence','status','capabilities','observedAt']
      and p-array['evidence','status','capabilities','observedAt','errorCode']='{}'::jsonb
      and p->>'status' in ('healthy','degraded') and p->'capabilities'=c.capabilities
      and (p->>'status'<>'healthy' or not p ? 'errorCode')) is not true
    then raise exception 'mealdeck_marketplace_invalid_heartbeat'; end if;
    update mealdeck_private.marketplace_connectors set last_seen_at=v_now,
      health_status=p->>'status',health_error_code=p->>'errorCode' where id=c.id;
    return jsonb_build_object('ok',true,'platform',c.platform,'externalStoreId',c.external_store_id,
      'profileId',c.profile_id,'profileVersion',c.profile_version,
      'capabilities',jsonb_build_object('accept',false,'preparing',false,'ready',false,'handover',false),
      'enabled',true,'serverTime',v_now);
  end if;
  if not mealdeck_private.marketplace_observation_valid(p)
    or p->>'platform'<>c.platform or p->>'externalStoreId'<>c.external_store_id
  then raise exception 'mealdeck_marketplace_invalid_observation'; end if;

  -- Freeze commercial food/options/notes/reference; never reprice with direct
  -- MealDeck offers and never accept a timestamp as a payment assertion.
  v_snapshot := p-array['observedAt','state','evidence','paymentStatus','cashDuePence'];
  select * into o from mealdeck_private.marketplace_orders
    where connector_id=c.id and external_order_id=p->>'externalOrderId' for update;
  v_replay := found;
  if not v_replay then
    insert into mealdeck_private.marketplace_orders(connector_id,tenant_id,location_id,
      external_order_id,display_reference,snapshot,fulfilment,currency,total_pence,
      placed_at,platform_state,observed_at,notes,imported_after_handover)
    values(c.id,p_tenant,p_location,p->>'externalOrderId',p->>'displayReference',v_snapshot,
      p->>'fulfilment','GBP',(p->>'totalPence')::integer,(p->>'placedAt')::timestamptz,
      p->>'state',v_observed,p->>'notes',p->>'state'='handed_over') returning * into o;
    insert into mealdeck_private.marketplace_order_items(order_id,connector_id,external_line_id,
      position,name,quantity,unit_price_pence,modifiers,notes)
    select o.id,c.id,i.value->>'externalLineId',i.ordinality,i.value->>'name',
      (i.value->>'quantity')::integer,(i.value->>'unitPricePence')::integer,i.value->'modifiers',i.value->>'notes'
    from jsonb_array_elements(p->'items') with ordinality as i(value,ordinality);
    v_changed := true;
  elsif v_observed < o.observed_at then
    -- A late event cannot undo a newer accepted/ready/cancelled observation.
    null;
  else
    v_new_rank := array_position(array['new','accepted','preparing','ready','handed_over','cancelled'],p->>'state');
    v_old_rank := array_position(array['new','accepted','preparing','ready','handed_over','cancelled'],o.platform_state);
    v_hold := case when v_snapshot<>o.snapshot then 'snapshot_changed'
      when v_new_rank<v_old_rank or (v_observed=o.observed_at and p->>'state'<>o.platform_state)
      then 'state_regressed' else o.hold_reason end;
    v_changed := v_snapshot<>o.snapshot or p->>'state'<>o.platform_state;
    update mealdeck_private.marketplace_orders set
      platform_state=case when p->>'state'='cancelled' then 'cancelled'
        when v_hold is null then p->>'state' else platform_state end,
      observed_at=v_observed,hold_reason=coalesce(o.hold_reason,v_hold),
      revision=revision+case when v_changed then 1 else 0 end
      where id=o.id returning * into o;
  end if;
  if v_changed then
    insert into mealdeck_private.marketplace_observations(connector_id,order_id,observed_at,
      platform_state,snapshot,profile_id,profile_version)
    values(c.id,o.id,v_observed,p->>'state',v_snapshot,c.profile_id,c.profile_version);
  end if;
  update mealdeck_private.marketplace_connectors set last_seen_at=v_now,
    health_status='healthy',health_error_code=null where id=c.id;
  return jsonb_build_object('ok',true,'orderId',o.id,'replayed',v_replay,
    'held',o.hold_reason is not null,'platformState',o.platform_state,'receivedAt',v_now);
end $$;
revoke all on function public.mealdeck_marketplace_observe_bridge(uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_observe_bridge(uuid,uuid,text,jsonb) to service_role;

-- Called only after provider-specific raw-body authentication. The public HTTP
-- route owns verification; this RPC owns provisioned identity, replay, payment
-- provenance, tombstones and atomic order persistence. The legacy bearer bridge
-- cannot call this as a user or through its machine operation contract.
create function public.mealdeck_marketplace_ingest_native_event(
  p_tenant uuid,p_location uuid,p_connector uuid,p_event jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare c mealdeck_private.marketplace_connectors%rowtype;
  o mealdeck_private.marketplace_orders%rowtype; e mealdeck_private.marketplace_native_events%rowtype;
  p jsonb; v_snapshot jsonb; v_now timestamptz := clock_timestamp(); v_time timestamptz;
  v_hold text; v_payment text; v_cancelled boolean; v_changed boolean := false; v_before timestamptz;
begin
  if coalesce(current_setting('role',true),'')<>'service_role'
    or (jsonb_typeof(p_event)='object' and p_event ?& array['platform','externalStoreId','externalOrderId',
      'eventId','bodySha256','occurredAt','kind','observation','paymentEvidence','notBefore','holdReason']
      and p_event-array['platform','externalStoreId','externalOrderId','eventId','bodySha256','occurredAt',
        'kind','observation','paymentEvidence','notBefore','holdReason']='{}'::jsonb
      and p_event->>'kind' in ('order','cancelled','held')
      and length(p_event->>'eventId') between 1 and 300 and p_event->>'bodySha256' ~ '^[a-f0-9]{64}$'
      and length(p_event->>'externalOrderId') between 1 and 200
      and p_event->>'externalOrderId'=btrim(p_event->>'externalOrderId')
      and (p_event->>'externalOrderId') !~ '[[:cntrl:]]'
      and jsonb_typeof(p_event->'paymentEvidence')='object'
      and p_event->'paymentEvidence' ?& array['responsibility','cashDuePence']
      and (p_event->'paymentEvidence')-array['responsibility','cashDuePence']='{}'::jsonb
      and p_event->'paymentEvidence'->>'responsibility' in ('platform','cash_due','unknown')) is not true
  then raise exception 'mealdeck_marketplace_invalid_native_event' using errcode='42501'; end if;
  if not exists(select 1 from mealdeck_private.installation where singleton and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location
      and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  select * into c from mealdeck_private.marketplace_connectors where id=p_connector
    and tenant_id=p_tenant and location_id=p_location and observe_enabled and ingestion_mode='native_api'
    and commissioned_at<=v_now and commissioning_reference is not null and permission_reference is not null
    and platform=p_event->>'platform' and external_store_id=p_event->>'externalStoreId' for update;
  if not found then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  v_time := (p_event->>'occurredAt')::timestamptz;
  v_before := (p_event->>'notBefore')::timestamptz;
  if v_time is null or not isfinite(v_time) or v_time>v_now+interval '5 minutes'
    or (v_before is not null and not isfinite(v_before))
  then raise exception 'mealdeck_marketplace_invalid_native_time'; end if;
  select * into e from mealdeck_private.marketplace_native_events
    where connector_id=c.id and event_id=p_event->>'eventId';
  if found then
    if e.body_sha256<>p_event->>'bodySha256' or e.external_order_id<>p_event->>'externalOrderId'
    then raise exception 'mealdeck_marketplace_native_event_conflict'; end if;
    -- Uber's fresh order readback may change during a retry of the same signed
    -- notification. The exact raw event remains a replay, never a second update.
    select * into o from mealdeck_private.marketplace_orders
      where connector_id=c.id and external_order_id=e.external_order_id;
    return jsonb_build_object('ok',true,'replayed',true,'orderId',o.id,
      'held',e.kind='held' or o.hold_reason is not null or
        (o.id is not null and (o.payment_status<>'provider_prepaid' or coalesce(o.not_before>v_now,false))),
      'platformState',coalesce(o.platform_state,case when e.kind='cancelled' then 'cancelled' end),'receivedAt',v_now);
  end if;
  select * into o from mealdeck_private.marketplace_orders
    where connector_id=c.id and external_order_id=p_event->>'externalOrderId' for update;
  insert into mealdeck_private.marketplace_native_events(connector_id,event_id,external_order_id,
    body_sha256,kind,occurred_at,order_id)
  values(c.id,p_event->>'eventId',p_event->>'externalOrderId',p_event->>'bodySha256',p_event->>'kind',v_time,o.id);

  if p_event->>'kind'='cancelled' then
    if p_event->'observation'<>'null'::jsonb then raise exception 'mealdeck_marketplace_invalid_cancel'; end if;
    if o.id is not null then
      update mealdeck_private.marketplace_orders set platform_state='cancelled',
        observed_at=v_now,source_event_at=greatest(source_event_at,v_time),
        revision=revision+1 where id=o.id returning * into o;
    end if;
    -- The event row is a durable cancellation tombstone even before initial order.
  elsif p_event->>'kind'='held' then
    if p_event->'observation'<>'null'::jsonb then raise exception 'mealdeck_marketplace_invalid_hold'; end if;
    -- Stop preparation of an existing order when new provider evidence is
    -- incomplete/cash-due; never keep an earlier kitchen permission silently.
    if o.id is not null and v_time>=coalesce(o.source_event_at,o.observed_at) then
      update mealdeck_private.marketplace_orders set payment_status='unverified',
        source_event_at=v_time,revision=revision+1 where id=o.id returning * into o;
    end if;
  else
    p := p_event->'observation';
    if not mealdeck_private.marketplace_observation_valid(p)
      or p->>'platform'<>c.platform or p->>'externalStoreId'<>c.external_store_id
      or p->>'externalOrderId'<>p_event->>'externalOrderId'
      or p->'evidence'->>'profileId'<>c.profile_id or p->'evidence'->>'profileVersion'<>c.profile_version
      or (p->>'observedAt')::timestamptz<v_now-interval '60 seconds'
      or (p->>'observedAt')::timestamptz>v_now+interval '5 seconds'
      or v_time>(p->>'observedAt')::timestamptz+interval '5 seconds'
      or (p->>'placedAt')::timestamptz>v_time+interval '5 seconds'
    then raise exception 'mealdeck_marketplace_invalid_native_observation'; end if;
    v_payment := case when p_event->'paymentEvidence'->>'responsibility'='platform'
        and p_event->'paymentEvidence'->'cashDuePence'='0'::jsonb then 'provider_prepaid'
      when p_event->'paymentEvidence'->>'responsibility'='cash_due' then 'cash_due' else 'unverified' end;
    if exists(select 1 from mealdeck_private.marketplace_native_events
      where connector_id=c.id and external_order_id=p_event->>'externalOrderId'
        and kind='held' and occurred_at>=v_time)
    then v_payment := 'unverified'; end if;
    v_snapshot := p-array['observedAt','state','evidence','paymentStatus','cashDuePence'];
    select exists(select 1 from mealdeck_private.marketplace_native_events
      where connector_id=c.id and external_order_id=p_event->>'externalOrderId' and kind='cancelled') into v_cancelled;
    if o.id is null then
      v_hold := case when v_time<v_now-interval '15 minutes' then 'stale_intake' end;
      insert into mealdeck_private.marketplace_orders(connector_id,tenant_id,location_id,
        external_order_id,display_reference,snapshot,fulfilment,currency,total_pence,
        placed_at,platform_state,observed_at,notes,imported_after_handover,
        payment_status,native_verified,not_before,source_event_at,hold_reason)
      values(c.id,p_tenant,p_location,p->>'externalOrderId',p->>'displayReference',v_snapshot,
        p->>'fulfilment','GBP',(p->>'totalPence')::integer,(p->>'placedAt')::timestamptz,
        case when v_cancelled then 'cancelled' else p->>'state' end,(p->>'observedAt')::timestamptz,p->>'notes',p->>'state'='handed_over',
        v_payment,true,v_before,v_time,v_hold) returning * into o;
      insert into mealdeck_private.marketplace_order_items(order_id,connector_id,external_line_id,
        position,name,quantity,unit_price_pence,modifiers,notes)
      select o.id,c.id,i.value->>'externalLineId',i.ordinality,i.value->>'name',
        (i.value->>'quantity')::integer,(i.value->>'unitPricePence')::integer,i.value->'modifiers',i.value->>'notes'
      from jsonb_array_elements(p->'items') with ordinality as i(value,ordinality);
      v_changed := true;
    elsif v_time>=coalesce(o.source_event_at,o.observed_at) and not v_cancelled then
      v_hold := case when v_snapshot<>o.snapshot then 'snapshot_changed'
        when array_position(array['new','accepted','preparing','ready','handed_over','cancelled'],p->>'state')
          <array_position(array['new','accepted','preparing','ready','handed_over','cancelled'],o.platform_state)
          or (v_time=coalesce(o.source_event_at,o.observed_at) and p->>'state'<>o.platform_state)
        then 'state_regressed'
        when o.hold_reason='stale_intake' and v_time>coalesce(o.source_event_at,o.observed_at)
          and v_time>=v_now-interval '15 minutes' then null else o.hold_reason end;
      v_changed := v_snapshot<>o.snapshot or p->>'state'<>o.platform_state or v_payment<>o.payment_status
        or v_hold is distinct from o.hold_reason or greatest(o.not_before,v_before) is distinct from o.not_before;
      update mealdeck_private.marketplace_orders set
        platform_state=case when p->>'state'='cancelled' then 'cancelled'
          when v_hold is null then p->>'state' else platform_state end,
        observed_at=(p->>'observedAt')::timestamptz,source_event_at=v_time,
        hold_reason=v_hold,native_verified=true,
        payment_status=v_payment,not_before=greatest(o.not_before,v_before),
        revision=revision+case when v_changed then 1 else 0 end
        where id=o.id returning * into o;
    end if;
    if v_changed then
      insert into mealdeck_private.marketplace_observations(connector_id,order_id,observed_at,
        platform_state,snapshot,profile_id,profile_version)
      values(c.id,o.id,v_time,p->>'state',v_snapshot,c.profile_id,c.profile_version);
    end if;
    update mealdeck_private.marketplace_native_events set order_id=o.id
      where connector_id=c.id and event_id=p_event->>'eventId';
  end if;
  update mealdeck_private.marketplace_connectors set last_seen_at=v_now,
    health_status=case when p_event->>'kind'='held' then 'degraded' else 'healthy' end,
    health_error_code=case when p_event->>'kind'='held' then 'observation_incomplete' else null end where id=c.id;
  return jsonb_build_object('ok',true,'replayed',false,'orderId',o.id,
    'held',p_event->>'kind'='held' or o.hold_reason is not null or
      (o.id is not null and (o.payment_status<>'provider_prepaid' or coalesce(o.not_before>v_now,false))),
    'platformState',coalesce(o.platform_state,case when p_event->>'kind'='cancelled' then 'cancelled' end),'receivedAt',v_now);
end $$;
revoke all on function public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_ingest_native_event(uuid,uuid,uuid,jsonb) to service_role;

create function public.mealdeck_ops_marketplace_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_orders jsonb; v_connections jsonb; v_more boolean; v_connections_more boolean;
  v_held jsonb; v_held_more boolean;
begin
  perform mealdeck_ops_private.kds_assert_scope(p_tenant,p_location,'orders.read');
  if not exists(select 1 from mealdeck_private.installation where singleton and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location
      and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_forbidden' using errcode='42501'; end if;
  select count(*)>100 into v_connections_more from mealdeck_private.marketplace_connectors
    where tenant_id=p_tenant and location_id=p_location;
  select coalesce(jsonb_agg(jsonb_build_object('connector_id',c.id,'platform',c.platform,'label',c.label,
    'observe_enabled',c.observe_enabled,'commissioned_at',c.commissioned_at,'last_seen_at',c.last_seen_at,
    'health_status',c.health_status,'health_error_code',c.health_error_code) order by c.platform,c.label,c.id),'[]')
    into v_connections from (select * from mealdeck_private.marketplace_connectors
      where tenant_id=p_tenant and location_id=p_location order by platform,label,id limit 100) c;
  with candidates as (
    select o.*,c.platform,c.station_id,c.brand_id,c.observe_enabled,c.ingestion_mode,
      s.name station_name,s.active station_active,b.name brand_name,
      row_number() over(order by (o.platform_state in ('handed_over','cancelled')),o.received_at,o.id) position
    from mealdeck_private.marketplace_orders o
    join mealdeck_private.marketplace_connectors c on c.id=o.connector_id
    join public.kitchen_stations s on s.id=c.station_id and s.tenant_id=p_tenant and s.location_id=p_location
    left join public.tenant_brands b on b.id=c.brand_id and b.tenant_id=p_tenant
    where o.tenant_id=p_tenant and o.location_id=p_location
      and (o.platform_state not in ('handed_over','cancelled') or o.observed_at>=now()-interval '24 hours'
        or o.hold_reason is not null)
  ) select coalesce(jsonb_agg(jsonb_build_object(
      'order_id',o.id,'connector_id',o.connector_id,'station_id',o.station_id,'station_name',o.station_name,
      'brand_id',o.brand_id,'brand_name',o.brand_name,
      'marketplace',jsonb_build_object('platform',o.platform,'display_reference',o.display_reference,
        'platform_state',o.platform_state,'confirmed_at',o.observed_at,
        'sync_state',case when o.hold_reason is not null then 'needs_checking'
          when not o.observe_enabled then 'unconfigured' else 'idle' end,
        'pending_action',null,'capabilities',jsonb_build_object('accept',false,'preparing',false,'ready',false,'handover',false)),
      'fulfilment',o.fulfilment,'payment_responsibility','platform','currency',o.currency,
      'payment_status',o.payment_status,'not_before',o.not_before,
      'kitchen_eligible',o.native_verified and o.payment_status='provider_prepaid' and o.hold_reason is null
        and o.platform_state in ('accepted','preparing','ready') and o.observe_enabled
        and o.ingestion_mode='native_api' and o.station_active
        and (o.not_before is null or o.not_before<=now()),
      'total_pence',o.total_pence,'placed_at',o.placed_at,'received_at',o.received_at,
      'hold_reason',o.hold_reason,'revision',o.revision,'items',o.snapshot->'items','notes',o.notes
    ) order by o.position) filter(where o.position<=200),'[]'),coalesce(max(o.position)>200,false)
    into v_orders,v_more from candidates o;
  with holds as (
    select distinct on(e.connector_id,e.external_order_id) e.connector_id,c.platform,e.external_order_id,e.received_at
    from mealdeck_private.marketplace_native_events e
    join mealdeck_private.marketplace_connectors c on c.id=e.connector_id
    where c.tenant_id=p_tenant and c.location_id=p_location and e.kind='held'
      and not exists(select 1 from mealdeck_private.marketplace_native_events resolved
        where resolved.connector_id=e.connector_id and resolved.external_order_id=e.external_order_id
          and resolved.kind in ('order','cancelled') and resolved.occurred_at>e.occurred_at)
    order by e.connector_id,e.external_order_id,e.received_at desc
  ), numbered as (select *,row_number() over(order by received_at,connector_id,external_order_id) position from holds)
  select coalesce(jsonb_agg(jsonb_build_object('connector_id',connector_id,'platform',platform,
    'external_order_id',external_order_id,'received_at',received_at,'reason','provider_review_required')
    order by position) filter(where position<=100),'[]'),coalesce(max(position)>100,false)
    into v_held,v_held_more from numbered;
  return jsonb_build_object('version',1,'tenant_id',p_tenant,'location_id',p_location,
    'server_time',now(),'board_limit',200,'has_more',v_more,'connections_limited',v_connections_more,
    'connections',v_connections,'orders',v_orders,'held_events',v_held,'held_events_limited',v_held_more);
end $$;
revoke all on function public.mealdeck_ops_marketplace_board(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_marketplace_board(uuid,uuid) to authenticated;
commit;

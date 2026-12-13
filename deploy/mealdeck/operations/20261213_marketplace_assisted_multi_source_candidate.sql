-- Forward-only review candidate; not auto-installed. Apply after 20261209 Uber assisted operation.
-- Preserve existing store approvals, orders, RPC names and ACLs; no new approvals or provider calls.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;
do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id is not null)
    or to_regclass('mealdeck_private.uber_assisted_orders') is null
    or to_regclass('mealdeck_private.uber_assisted_approvals') is null
    or to_regprocedure('public.mealdeck_ops_uber_assisted_board(uuid,uuid)') is null
    or to_regprocedure('public.mealdeck_ops_uber_assisted_write(uuid,uuid,uuid,text,text,bigint,jsonb,integer,boolean,boolean)') is null
  then raise exception 'mealdeck_assisted_marketplace_wrong_installation'; end if;
end $guard$;

create or replace function mealdeck_private.uber_assisted_available(p_connector uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from mealdeck_private.marketplace_connectors c
    join mealdeck_private.uber_assisted_approvals a on a.connector_id=c.id
    join public.kitchen_stations s on s.tenant_id=c.tenant_id and s.location_id=c.location_id and s.id=c.station_id
    where c.id=p_connector and c.platform in ('uber_eats','just_eat','deliveroo') and c.ingestion_mode='bridge'
      and not c.enabled and not c.observe_enabled and s.active and a.enabled and a.approved_until>now())
$$;

create or replace function mealdeck_private.uber_assisted_exclude_live()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- A connector with any historical assisted order cannot be repurposed for another store.
  -- Cutover is a change of ingestion mode, never a change of economic source identity.
  if (new.platform is distinct from old.platform or new.external_store_id<>old.external_store_id
      or new.tenant_id<>old.tenant_id or new.location_id<>old.location_id
      or new.station_id<>old.station_id or new.brand_id is distinct from old.brand_id)
    and exists(select 1 from mealdeck_private.uber_assisted_orders where connector_id=old.id)
  then raise exception 'mealdeck_assisted_marketplace_identity_immutable'; end if;
  if (new.observe_enabled or new.enabled or new.ingestion_mode<>'bridge'
      or new.platform is distinct from old.platform or new.external_store_id<>old.external_store_id
      or new.tenant_id<>old.tenant_id or new.location_id<>old.location_id
      or new.station_id<>old.station_id or new.brand_id is distinct from old.brand_id)
    and (exists(select 1 from mealdeck_private.uber_assisted_approvals
      where connector_id=old.id and enabled)
      or exists(select 1 from mealdeck_private.uber_assisted_orders
        where connector_id=old.id and state not in ('cancelled','handover_recorded')))
  then raise exception 'mealdeck_uber_assisted_cutover_required'; end if;
  return new;
end $$;

create or replace function mealdeck_private.uber_assisted_approval_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare c mealdeck_private.marketplace_connectors%rowtype;
begin
  select * into c from mealdeck_private.marketplace_connectors where id=new.connector_id for update;
  if new.enabled and (not found or c.platform not in ('uber_eats','just_eat','deliveroo') or c.enabled or c.observe_enabled
      or c.ingestion_mode<>'bridge')
  then raise exception 'mealdeck_uber_assisted_cutover_required'; end if;
  return new;
end $$;

create or replace function public.mealdeck_ops_uber_assisted_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare connections jsonb; orders jsonb; more boolean;
begin
  perform mealdeck_private.uber_assisted_assert_scope(p_tenant,p_location,false);
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'label',c.label,'storeId',c.external_store_id,
    'station',s.name,'brand',b.name,'available',mealdeck_private.uber_assisted_available(c.id))
    order by c.label,c.id),'[]'::jsonb) into connections
  from (select * from mealdeck_private.marketplace_connectors where tenant_id=p_tenant
    and location_id=p_location and platform in ('uber_eats','just_eat','deliveroo') order by label,id limit 100)c
  join public.kitchen_stations s on s.id=c.station_id and s.tenant_id=c.tenant_id and s.location_id=c.location_id
  left join public.tenant_brands b on b.id=c.brand_id and b.tenant_id=c.tenant_id;
  with candidates as (
    select o.*,row_number() over(order by (state in ('handover_recorded','cancelled')),updated_at desc,id) pos
    from mealdeck_private.uber_assisted_orders o where o.tenant_id=p_tenant and o.location_id=p_location
      and (state not in ('handover_recorded','cancelled') or updated_at>=now()-interval '24 hours')
  )
  select coalesce(jsonb_agg(mealdeck_private.uber_assisted_summary(o) order by c.pos)
    filter(where c.pos<=100),'[]'::jsonb),coalesce(max(c.pos)>100,false) into orders,more
    from candidates c join mealdeck_private.uber_assisted_orders o on o.id=c.id;
  return jsonb_build_object('tenantId',p_tenant,'locationId',p_location,'checkedAt',now(),
    'connections',connections,'orders',orders,'limited',more);
end $$;

create or replace function public.mealdeck_ops_uber_assisted_write(
  p_tenant uuid,p_location uuid,p_connector uuid,p_external text,p_action text,
  p_expected bigint,p_snapshot jsonb,p_position integer,p_value boolean,p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare c mealdeck_private.marketplace_connectors%rowtype; o mealdeck_private.uber_assisted_orders%rowtype;
  t timestamptz:=clock_timestamp(); n integer; changed boolean:=false; approval mealdeck_private.uber_assisted_approvals%rowtype;
begin
  perform mealdeck_private.uber_assisted_assert_scope(p_tenant,p_location,true);
  if p_external is null or length(p_external) not between 1 and 200
    or p_external<>btrim(p_external) or p_external ~ '[[:cntrl:]]'
    or p_action is null or p_action not in ('capture','verify','item','pack','ready','handover','cancel')
    or p_expected is null or p_expected not between 0 and 9007199254740990
    or (p_action<>'capture' and (p_expected=0 or p_snapshot is not null))
    or (p_action='capture' and p_expected<>0)
    or (p_action='item' and (p_position is null or p_value is null))
    or (p_action<>'item' and (p_position is not null or p_value is not null))
    or (p_action in ('capture','verify','ready','handover','cancel') and p_confirmed is distinct from true)
    or (p_action in ('item','pack') and p_confirmed is distinct from false)
  then raise exception 'mealdeck_uber_assisted_invalid'; end if;
  select * into c from mealdeck_private.marketplace_connectors where id=p_connector
    and tenant_id=p_tenant and location_id=p_location and platform in ('uber_eats','just_eat','deliveroo') for update;
  if not found then raise exception 'mealdeck_uber_assisted_forbidden' using errcode='42501'; end if;
  select * into approval from mealdeck_private.uber_assisted_approvals where connector_id=c.id for share;
  select * into o from mealdeck_private.uber_assisted_orders where connector_id=c.id and external_order_id=p_external for update;
  if c.ingestion_mode<>'bridge' or c.enabled or c.observe_enabled
    or (p_action<>'cancel' and not mealdeck_private.uber_assisted_available(c.id))
    or (p_action<>'cancel' and (exists(select 1 from mealdeck_private.marketplace_orders
      where connector_id=c.id and external_order_id=p_external)
      or exists(select 1 from mealdeck_private.marketplace_native_events
        where connector_id=c.id and external_order_id=p_external)))
  then raise exception 'mealdeck_uber_assisted_unavailable'; end if;
  if p_action='capture' then
    if not mealdeck_private.uber_assisted_snapshot_valid(p_snapshot)
      or (p_snapshot->>'placedAt')::timestamptz>t+interval '1 minute'
      or (p_snapshot->>'placedAt')::timestamptz<t-interval '14 days'
      or (p_snapshot->>'notBefore')::timestamptz>t+interval '14 days'
    then raise exception 'mealdeck_uber_assisted_invalid'; end if;
    if o.id is not null then
      if o.snapshot<>p_snapshot then raise exception 'mealdeck_uber_assisted_conflict'; end if;
      return mealdeck_private.uber_assisted_summary(o);
    end if;
    insert into mealdeck_private.uber_assisted_orders(tenant_id,location_id,connector_id,external_order_id,snapshot)
      values(p_tenant,p_location,c.id,p_external,p_snapshot) returning * into o;
    insert into mealdeck_private.uber_assisted_events(order_id,version,actor_id,action)
      values(o.id,o.version,auth.uid(),p_action);
    return mealdeck_private.uber_assisted_summary(o);
  end if;
  if o.id is null or o.version<>p_expected or o.state in ('handover_recorded','cancelled')
  then raise exception 'mealdeck_uber_assisted_conflict'; end if;
  n:=jsonb_array_length(o.snapshot->'items');
  if p_action='cancel' then
    o.state:='cancelled';
  elsif p_action='verify' then
    if o.state not in ('review','preparing','packed','ready_recorded')
      or coalesce((o.snapshot->>'notBefore')::timestamptz,t)>t
    then raise exception 'mealdeck_uber_assisted_not_ready'; end if;
    -- Staff reports checking original accepted/prepaid order and food, NOT native evidence.
    o.checked_at:=t;
    if o.state='review' then o.state:='preparing'; end if;
  else
    if o.checked_at is null or o.checked_at<t-interval '15 minutes' or o.checked_at>t
      then raise exception 'mealdeck_uber_assisted_recheck_required'; end if;
    if p_action='item' then
      if o.state<>'preparing' or p_position not between 1 and n
        then raise exception 'mealdeck_uber_assisted_not_ready'; end if;
      changed:=(p_position=any(o.ready_positions)) is distinct from p_value;
      if not changed then return mealdeck_private.uber_assisted_summary(o); end if;
      if p_value then o.ready_positions:=array_append(o.ready_positions,p_position);
      else o.ready_positions:=array_remove(o.ready_positions,p_position); end if;
    elsif p_action='pack' then
      if o.state<>'preparing' or cardinality(o.ready_positions)<>n
        then raise exception 'mealdeck_uber_assisted_all_items_required'; end if;
      o.state:='packed';
    elsif p_action='ready' then
      if o.state<>'packed' then raise exception 'mealdeck_uber_assisted_not_ready'; end if;
      o.state:='ready_recorded';
    elsif p_action='handover' then
      if o.state<>'ready_recorded' then raise exception 'mealdeck_uber_assisted_not_ready'; end if;
      o.state:='handover_recorded';
    end if;
  end if;
  update mealdeck_private.uber_assisted_orders set state=o.state,ready_positions=o.ready_positions,
    checked_at=o.checked_at,version=o.version+1,updated_at=t where id=o.id returning * into o;
  insert into mealdeck_private.uber_assisted_events(order_id,version,actor_id,action,position)
    values(o.id,o.version,auth.uid(),p_action,p_position);
  return mealdeck_private.uber_assisted_summary(o);
end $$;

-- A source ID already transcribed must not create a second native ticket after cutover.
-- Retain original staff evidence and reconcile at the merchant system; never delete to bypass.
create function mealdeck_private.marketplace_assisted_exclude_duplicate()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from mealdeck_private.marketplace_connectors where id=new.connector_id for update;
  if exists(select 1 from mealdeck_private.uber_assisted_orders
      where connector_id=new.connector_id and external_order_id=new.external_order_id)
  then raise exception 'mealdeck_assisted_marketplace_duplicate_requires_reconciliation'; end if;
  return new;
end $$;
create trigger marketplace_assisted_exclude_duplicate before insert on mealdeck_private.marketplace_orders
  for each row execute function mealdeck_private.marketplace_assisted_exclude_duplicate();
revoke all on function mealdeck_private.marketplace_assisted_exclude_duplicate(),
  mealdeck_private.uber_assisted_available(uuid),mealdeck_private.uber_assisted_exclude_live(),
  mealdeck_private.uber_assisted_approval_guard() from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_uber_assisted_board(uuid,uuid),
  public.mealdeck_ops_uber_assisted_write(uuid,uuid,uuid,text,text,bigint,jsonb,integer,boolean,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_uber_assisted_board(uuid,uuid),
  public.mealdeck_ops_uber_assisted_write(uuid,uuid,uuid,text,text,bigint,jsonb,integer,boolean,boolean) to authenticated;
commit;

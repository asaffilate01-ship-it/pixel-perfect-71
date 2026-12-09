-- Review candidate for the independent MealDeck installation. NOT auto-installed.
-- Staff evidence stays in a separate ledger; no native payment, Stripe, direct KDS
-- ticket, provider API command, or courier dispatch is created by this operation.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;
do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('mealdeck_private.marketplace_connectors') is null
    or to_regclass('mealdeck_private.marketplace_native_events') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_uber_assisted_wrong_installation'; end if;
end $guard$;

create table mealdeck_private.uber_assisted_approvals (
  connector_id uuid primary key references mealdeck_private.marketplace_connectors(id),
  enabled boolean not null default false,
  approved_until timestamptz not null check(isfinite(approved_until)),
  permission_reference text not null check(length(btrim(permission_reference)) between 1 and 500)
);
create table mealdeck_private.uber_assisted_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,location_id uuid not null,connector_id uuid not null,
  external_order_id text not null check(length(external_order_id) between 1 and 200),
  snapshot jsonb not null,
  state text not null default 'review' check(state in
    ('review','preparing','packed','ready_recorded','handover_recorded','cancelled')),
  ready_positions integer[] not null default '{}',
  checked_at timestamptz,
  version bigint not null default 1 check(version between 1 and 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(connector_id,external_order_id),
  foreign key(tenant_id,location_id,connector_id)
    references mealdeck_private.marketplace_connectors(tenant_id,location_id,id)
);
create index uber_assisted_scope on mealdeck_private.uber_assisted_orders(tenant_id,location_id,updated_at,id);
create table mealdeck_private.uber_assisted_events (
  order_id uuid not null references mealdeck_private.uber_assisted_orders(id),
  version bigint not null,
  actor_id uuid not null references auth.users(id),
  action text not null,
  position integer,
  occurred_at timestamptz not null default now(),
  primary key(order_id,version)
);
alter table mealdeck_private.uber_assisted_approvals enable row level security;
alter table mealdeck_private.uber_assisted_orders enable row level security;
alter table mealdeck_private.uber_assisted_events enable row level security;
revoke all on mealdeck_private.uber_assisted_approvals,mealdeck_private.uber_assisted_orders,
  mealdeck_private.uber_assisted_events from public,anon,authenticated,service_role;

create function mealdeck_private.uber_assisted_assert_scope(p_tenant uuid,p_location uuid,p_write boolean)
returns void language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  perform mealdeck_ops_private.kds_assert_scope(p_tenant,p_location,'orders.read');
  if not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
    or not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()))
  then raise exception 'mealdeck_uber_assisted_forbidden' using errcode='42501'; end if;
  if p_write then
    perform mealdeck_ops_private.kds_assert_scope(p_tenant,p_location,'orders.status');
    aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
      nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
    if aal<>'aal2' or not exists(select 1 from auth.mfa_factors
        where user_id=actor and status='verified')
    then raise exception 'mealdeck_uber_assisted_mfa_required' using errcode='42501'; end if;
  end if;
end $$;

create function mealdeck_private.uber_assisted_snapshot_valid(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare i jsonb; placed timestamptz; scheduled timestamptz;
begin
  if p is null or jsonb_typeof(p)<>'object' or octet_length(p::text)>64000
    or not (p ?& array['displayReference','fulfilment','placedAt','notBefore','items','notes'])
    or p-array['displayReference','fulfilment','placedAt','notBefore','items','notes']<>'{}'::jsonb
    or jsonb_typeof(p->'displayReference')<>'string'
    or length(p->>'displayReference') not between 1 and 80
    or p->>'displayReference'<>btrim(p->>'displayReference')
    or p->>'displayReference' ~ '[[:cntrl:]]'
    or jsonb_typeof(p->'fulfilment')<>'string'
    or p->>'fulfilment' not in ('collection','platform_delivery')
    or jsonb_typeof(p->'placedAt')<>'string'
    or p->>'placedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    or jsonb_typeof(p->'notBefore') not in ('null','string')
    or jsonb_typeof(p->'notes')<>'string' or length(p->>'notes')>1000
    or p->>'notes' ~ '[[:cntrl:]]' or jsonb_typeof(p->'items')<>'array'
  then return false; end if;
  if jsonb_array_length(p->'items') not between 1 and 40 then return false; end if;
  placed:=(p->>'placedAt')::timestamptz;
  if not isfinite(placed) then return false; end if;
  if p->>'notBefore' is not null then
    if p->>'notBefore' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
      then return false; end if;
    scheduled:=(p->>'notBefore')::timestamptz;
    if not isfinite(scheduled) or scheduled<placed then return false; end if;
  end if;
  for i in select value from jsonb_array_elements(p->'items') loop
    if jsonb_typeof(i)<>'object'
      or not (i ?& array['name','quantity','modifiers','instructions'])
      or i-array['name','quantity','modifiers','instructions']<>'{}'::jsonb
      or jsonb_typeof(i->'name')<>'string' or length(btrim(i->>'name')) not between 1 and 160
      or i->>'name' ~ '[[:cntrl:]]'
      or jsonb_typeof(i->'quantity')<>'number' or i->>'quantity' !~ '^[0-9]{1,2}$'
      or (i->>'quantity')::integer not between 1 and 99
      or jsonb_typeof(i->'modifiers')<>'string' or length(i->>'modifiers')>500
      or i->>'modifiers' ~ '[[:cntrl:]]'
      or jsonb_typeof(i->'instructions')<>'string' or length(i->>'instructions')>500
      or i->>'instructions' ~ '[[:cntrl:]]'
    then return false; end if;
  end loop;
  return true;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation
  then return false;
end $$;

create function mealdeck_private.uber_assisted_available(p_connector uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from mealdeck_private.marketplace_connectors c
    join mealdeck_private.uber_assisted_approvals a on a.connector_id=c.id
    join public.kitchen_stations s on s.tenant_id=c.tenant_id and s.location_id=c.location_id and s.id=c.station_id
    where c.id=p_connector and c.platform='uber_eats' and c.ingestion_mode='bridge'
      and not c.enabled and not c.observe_enabled and s.active and a.enabled and a.approved_until>now())
$$;

-- Do not permit overlapping automatic and assisted lanes at one store.
-- The writer and commissioning update share the connector row lock.
create function mealdeck_private.uber_assisted_exclude_live()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if (new.observe_enabled or new.enabled or new.ingestion_mode<>'bridge'
      or new.platform<>'uber_eats' or new.external_store_id<>old.external_store_id
      or new.tenant_id<>old.tenant_id or new.location_id<>old.location_id
      or new.station_id<>old.station_id or new.brand_id is distinct from old.brand_id)
    and (exists(select 1 from mealdeck_private.uber_assisted_approvals
      where connector_id=old.id and enabled)
      or exists(select 1 from mealdeck_private.uber_assisted_orders
        where connector_id=old.id and state not in ('cancelled','handover_recorded')))
  then raise exception 'mealdeck_uber_assisted_cutover_required'; end if;
  return new;
end $$;
create trigger uber_assisted_exclude_live before update on mealdeck_private.marketplace_connectors
  for each row execute function mealdeck_private.uber_assisted_exclude_live();

create function mealdeck_private.uber_assisted_approval_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare c mealdeck_private.marketplace_connectors%rowtype;
begin
  select * into c from mealdeck_private.marketplace_connectors where id=new.connector_id for update;
  if new.enabled and (not found or c.platform<>'uber_eats' or c.enabled or c.observe_enabled
      or c.ingestion_mode<>'bridge')
  then raise exception 'mealdeck_uber_assisted_cutover_required'; end if;
  return new;
end $$;
create trigger uber_assisted_approval_guard before insert or update on mealdeck_private.uber_assisted_approvals
  for each row execute function mealdeck_private.uber_assisted_approval_guard();

create function mealdeck_private.uber_assisted_summary(o mealdeck_private.uber_assisted_orders)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('id',o.id,'connectorId',o.connector_id,'externalOrderId',o.external_order_id,
    'snapshot',o.snapshot,'state',o.state,'readyPositions',to_jsonb(o.ready_positions),
    'checkedAt',o.checked_at,'version',o.version,'updatedAt',o.updated_at)
$$;

create function public.mealdeck_ops_uber_assisted_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare connections jsonb; orders jsonb; more boolean;
begin
  perform mealdeck_private.uber_assisted_assert_scope(p_tenant,p_location,false);
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'label',c.label,'storeId',c.external_store_id,
    'station',s.name,'brand',b.name,'available',mealdeck_private.uber_assisted_available(c.id))
    order by c.label,c.id),'[]'::jsonb) into connections
  from (select * from mealdeck_private.marketplace_connectors where tenant_id=p_tenant
    and location_id=p_location and platform='uber_eats' order by label,id limit 100)c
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

create function public.mealdeck_ops_uber_assisted_write(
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
    and tenant_id=p_tenant and location_id=p_location and platform='uber_eats' for update;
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

revoke all on function mealdeck_private.uber_assisted_assert_scope(uuid,uuid,boolean),
  mealdeck_private.uber_assisted_snapshot_valid(jsonb),mealdeck_private.uber_assisted_available(uuid),
  mealdeck_private.uber_assisted_exclude_live(),mealdeck_private.uber_assisted_approval_guard(),
  mealdeck_private.uber_assisted_summary(mealdeck_private.uber_assisted_orders)
  from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_uber_assisted_board(uuid,uuid),
  public.mealdeck_ops_uber_assisted_write(uuid,uuid,uuid,text,text,bigint,jsonb,integer,boolean,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_uber_assisted_board(uuid,uuid),
  public.mealdeck_ops_uber_assisted_write(uuid,uuid,uuid,text,text,bigint,jsonb,integer,boolean,boolean)
  to authenticated;
commit;

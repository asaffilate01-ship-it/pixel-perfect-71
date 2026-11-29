-- Reviewed additive operation for the independently verified MealDeck database.
-- Generic stock movements only: no procurement posting, automatic consumption,
-- catalogue availability, payment, recipe or historical migration is changed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.mealdeck_ops_ingredients') is null
    or to_regclass('public.mealdeck_ops_stock_movements') is null
    or to_regclass('public.mealdeck_ops_audit_log') is null
    or to_regprocedure('mealdeck_ops_private.can(uuid,uuid,text)') is null
    or to_regprocedure('public.mealdeck_ops_record_stock(uuid,uuid,uuid,numeric,text,text)') is null
  then raise exception 'mealdeck_stock_wrong_installation'; end if;
  if current_user in ('anon','authenticated','service_role','authenticator')
    or not exists(select 1 from pg_class c where c.oid='mealdeck_private.installation'::regclass
      and pg_has_role(current_user,c.relowner,'USAGE'))
  then raise exception 'mealdeck_stock_database_owner_required'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_stock_wrong_installation'; end if;
  -- The ingredient operation also protects owner-run legacy unit edits whose
  -- original reference check occurred before waiting for a new stock row.
  if to_regprocedure('mealdeck_private.ingredient_canonical_guard()') is null
    or to_regprocedure('mealdeck_private.ingredient_reference_guard()') is null
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_canonical_guard' and not tgisinternal and tgenabled in ('O','A')
      and tgfoid=to_regprocedure('mealdeck_private.ingredient_canonical_guard()'))
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_stock_movements'::regclass
      and tgname='mealdeck_ingredient_reference_guard' and not tgisinternal and tgenabled in ('O','A')
      and tgfoid=to_regprocedure('mealdeck_private.ingredient_reference_guard()'))
  then raise exception 'mealdeck_stock_ingredient_guard_required'; end if;
end $guard$;

create table if not exists mealdeck_private.stock_movement_requests (
  tenant_id uuid not null,
  location_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  request_id uuid not null,
  movement_id uuid unique references public.mealdeck_ops_stock_movements(id) on delete restrict,
  state text not null check(state in ('recorded','closed')),
  request_document jsonb,
  created_at timestamptz not null default now(),
  primary key(tenant_id,location_id,actor_id,request_id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id),
  check((state='recorded' and movement_id is not null and request_document is not null
      and jsonb_typeof(request_document)='object')
    or (state='closed' and movement_id is null and request_document is null))
);
alter table mealdeck_private.stock_movement_requests enable row level security;
revoke all on mealdeck_private.stock_movement_requests from public,anon,authenticated,service_role;

-- VOLATILE is deliberate: a post-lock check must see a committed revocation.
-- Inactive kitchens remain readable/recoverable with current authority; only
-- a NEW movement below requires active kitchen and ingredient rows.
create or replace function mealdeck_private.stock_movement_assert_scope(p_tenant uuid,p_location uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or actor is null
    or not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=clock_timestamp()))
    or not mealdeck_ops_private.can(p_tenant,p_location,'inventory.read')
    or (p_write and not mealdeck_ops_private.can(p_tenant,p_location,'inventory.write'))
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location)
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
  then raise exception 'mealdeck_stock_forbidden' using errcode='42501'; end if;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=actor and status='verified') and aal<>'aal2'
  then raise exception 'mealdeck_stock_mfa_required' using errcode='42501'; end if;
end $$;
revoke all on function mealdeck_private.stock_movement_assert_scope(uuid,uuid,boolean)
  from public,anon,authenticated,service_role;

create or replace function mealdeck_private.stock_movement_request_result(p_tenant uuid,p_location uuid,p_actor uuid,p_request uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'actorId',p_actor,'requestId',p_request,'state',coalesce(r.state,'not_recorded'),
    'movement',case when m.id is null then null else jsonb_build_object(
      'movementId',m.id,'ingredientId',m.ingredient_id,'deltaThousandths',(m.delta_qty*1000)::bigint,
      'reason',m.reason,'note',m.note,'recordedAt',m.created_at,'snapshot',r.request_document->'source') end)
  from (values(1)) one(n) left join mealdeck_private.stock_movement_requests r
    on r.tenant_id=p_tenant and r.location_id=p_location and r.actor_id=p_actor and r.request_id=p_request
  left join public.mealdeck_ops_stock_movements m
    on m.id=r.movement_id and m.tenant_id=p_tenant and m.location_id=p_location;
$$;
revoke all on function mealdeck_private.stock_movement_request_result(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create or replace function public.mealdeck_ops_stock_movement_list(p_tenant uuid,p_location uuid,p_ingredient uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare ingredient public.mealdeck_ops_ingredients%rowtype; total bigint; rows jsonb; location_active boolean;
begin
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,false);
  select * into ingredient from public.mealdeck_ops_ingredients i where i.tenant_id=p_tenant and i.id=p_ingredient
    and (mealdeck_ops_private.can(p_tenant,null,'recipes.read')
      or mealdeck_ops_private.can(p_tenant,p_location,'costs.read')
      or exists(select 1 from public.mealdeck_ops_stock_movements m where m.tenant_id=p_tenant
        and m.location_id=p_location and m.ingredient_id=i.id)
      or exists(select 1 from public.mealdeck_ops_recipe_lines l
        join public.mealdeck_ops_recipes r on r.tenant_id=l.tenant_id and r.id=l.recipe_id
        join public.menu_item_station_routes route on route.tenant_id=r.tenant_id
          and route.item_id=r.menu_item_id and route.location_id=p_location
        where l.tenant_id=p_tenant and l.ingredient_id=i.id));
  if not found then raise exception 'mealdeck_stock_forbidden' using errcode='42501'; end if;
  select active into location_active from public.tenant_locations where tenant_id=p_tenant and id=p_location;
  select count(*) into total from public.mealdeck_ops_stock_movements
    where tenant_id=p_tenant and location_id=p_location and ingredient_id=p_ingredient;
  select coalesce(jsonb_agg(jsonb_build_object('movementId',m.id,'ingredientId',m.ingredient_id,
    'deltaThousandths',(m.delta_qty*1000)::bigint,'reason',m.reason,'note',m.note,
    'recordedAt',m.created_at,'snapshot',r.request_document->'source') order by m.created_at desc,m.id desc),'[]'::jsonb)
    into rows from (
      select * from public.mealdeck_ops_stock_movements
      where tenant_id=p_tenant and location_id=p_location and ingredient_id=p_ingredient
      order by created_at desc,id desc limit 100
    ) m left join mealdeck_private.stock_movement_requests r
      on r.movement_id=m.id and r.tenant_id=p_tenant and r.location_id=p_location and r.state='recorded';
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'generatedAt',now(),'locationActive',location_active,'ingredient',jsonb_build_object(
      'ingredientId',ingredient.id,'name',ingredient.name,'unit',ingredient.base_unit,
      'updatedAt',ingredient.updated_at,'active',ingredient.active),
    'count',total,'limit',100,'truncated',total>100,'rows',rows);
end $$;
revoke all on function public.mealdeck_ops_stock_movement_list(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_stock_movement_list(uuid,uuid,uuid) to authenticated;

create or replace function public.mealdeck_ops_record_stock_v2(
  p_tenant uuid,p_location uuid,p_request uuid,p_ingredient uuid,
  p_delta_thousandths text,p_reason text,p_note text,p_expected jsonb
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='3s' as $$
declare actor uuid:=auth.uid(); amount bigint; request jsonb; saved mealdeck_private.stock_movement_requests%rowtype;
  ingredient public.mealdeck_ops_ingredients%rowtype; source jsonb; movement uuid;
begin
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,true);
  -- Text input avoids PostgreSQL rounding a numeric argument during a bigint
  -- cast. Only canonical integer thousandths reach the numeric(14,3) column.
  if p_request is null or p_ingredient is null or p_delta_thousandths is null
    or length(p_delta_thousandths)>11 or p_delta_thousandths!~'^-?(0|[1-9][0-9]*)$'
    or p_reason is null or p_reason not in ('opening','purchase','production','waste','adjustment','transfer_in','transfer_out')
    or p_note is null or length(p_note)>300
    or jsonb_typeof(p_expected) is distinct from 'object'
    or not(p_expected ?& array['name','unit','updatedAt'])
    or p_expected-array['name','unit','updatedAt']<>'{}'::jsonb
    or jsonb_typeof(p_expected->'name') is distinct from 'string'
    or length(p_expected->>'name') not between 2 and 140
    or jsonb_typeof(p_expected->'unit') is distinct from 'string'
    or p_expected->>'unit' not in ('g','ml','each')
    or jsonb_typeof(p_expected->'updatedAt') is distinct from 'string'
    or length(p_expected->>'updatedAt') not between 20 and 64
  then raise exception 'mealdeck_stock_invalid_movement' using errcode='22023'; end if;
  amount:=p_delta_thousandths::bigint;
  if amount=0 or abs(amount)>1000000000
    or (p_reason in ('opening','purchase','transfer_in') and amount<=0)
    or (p_reason in ('production','waste','transfer_out') and amount>=0)
    or exists(select 1 from generate_series(1,length(p_note)) n
      cross join (values(0,31),(127,159),(173,173),(1536,1541),(1564,1564),(1757,1757),
        (1807,1807),(2192,2193),(2274,2274),(6158,6158),(8203,8207),(8232,8238),(8288,8292),
        (8294,8303),(65279,65279),(65529,65531),(69821,69821),(69837,69837),(78896,78911),
        (113824,113827),(119155,119162),(917505,917505),(917536,917631)) banned(lo,hi)
      where ascii(substr(p_note,n,1)) between banned.lo and banned.hi)
  then raise exception 'mealdeck_stock_invalid_movement' using errcode='22023'; end if;
  request:=jsonb_build_object('ingredientId',p_ingredient,'source',p_expected,
    'deltaThousandths',amount,'reason',p_reason,'note',p_note);
  perform pg_advisory_xact_lock(hashtextextended(
    'mealdeck-stock:'||p_tenant::text||':'||p_location::text||':'||actor::text||':'||p_request::text,0));
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,true);
  select * into saved from mealdeck_private.stock_movement_requests
    where tenant_id=p_tenant and location_id=p_location and actor_id=actor and request_id=p_request;
  if found then
    if saved.state<>'recorded' or saved.request_document is distinct from request
    then raise exception 'mealdeck_stock_request_conflict' using errcode='22023'; end if;
    return mealdeck_private.stock_movement_request_result(p_tenant,p_location,actor,p_request);
  end if;

  -- The request lock precedes canonical parent locks. Ingredient/recipe editors
  -- never acquire this request lock. Parent SHARE also blocks a concurrent unit
  -- edit until the new immutable movement and its snapshot have committed.
  perform 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location and active for share;
  if not found then raise exception 'mealdeck_stock_ingredient_unavailable' using errcode='22023'; end if;
  select * into ingredient from public.mealdeck_ops_ingredients
    where tenant_id=p_tenant and id=p_ingredient for share;
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,true);
  if ingredient.id is null or not ingredient.active
  then raise exception 'mealdeck_stock_ingredient_unavailable' using errcode='22023'; end if;
  if not (mealdeck_ops_private.can(p_tenant,null,'recipes.read')
    or mealdeck_ops_private.can(p_tenant,p_location,'costs.read')
    or exists(select 1 from public.mealdeck_ops_stock_movements m where m.tenant_id=p_tenant
      and m.location_id=p_location and m.ingredient_id=p_ingredient)
    or exists(select 1 from public.mealdeck_ops_recipe_lines l
      join public.mealdeck_ops_recipes r on r.tenant_id=l.tenant_id and r.id=l.recipe_id
      join public.menu_item_station_routes route on route.tenant_id=r.tenant_id
        and route.item_id=r.menu_item_id and route.location_id=p_location
      where l.tenant_id=p_tenant and l.ingredient_id=p_ingredient))
  then raise exception 'mealdeck_stock_forbidden' using errcode='42501'; end if;
  source:=jsonb_build_object('name',ingredient.name,'unit',ingredient.base_unit,'updatedAt',ingredient.updated_at);
  if source is distinct from p_expected
  then raise exception 'mealdeck_stock_ingredient_changed' using errcode='40001'; end if;
  insert into public.mealdeck_ops_stock_movements(tenant_id,location_id,ingredient_id,delta_qty,reason,note,recorded_by)
    values(p_tenant,p_location,p_ingredient,amount::numeric/1000,p_reason,p_note,actor) returning id into movement;
  insert into mealdeck_private.stock_movement_requests(tenant_id,location_id,actor_id,request_id,movement_id,state,request_document)
    values(p_tenant,p_location,actor,p_request,movement,'recorded',request);
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,actor,'inventory.stock_recorded','stock_movement',movement,
      request||jsonb_build_object('requestId',p_request,'movementId',movement));
  return mealdeck_private.stock_movement_request_result(p_tenant,p_location,actor,p_request);
end $$;
revoke all on function public.mealdeck_ops_record_stock_v2(uuid,uuid,uuid,uuid,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_record_stock_v2(uuid,uuid,uuid,uuid,text,text,text,jsonb) to authenticated;

create or replace function public.mealdeck_ops_stock_request_status(p_tenant uuid,p_location uuid,p_request uuid,p_close boolean default false)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='3s' as $$
declare actor uuid:=auth.uid(); changed integer;
begin
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,true);
  if p_request is null or p_close is null then raise exception 'mealdeck_stock_invalid_movement' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'mealdeck-stock:'||p_tenant::text||':'||p_location::text||':'||actor::text||':'||p_request::text,0));
  perform mealdeck_private.stock_movement_assert_scope(p_tenant,p_location,true);
  if p_close then
    insert into mealdeck_private.stock_movement_requests(tenant_id,location_id,actor_id,request_id,state)
      values(p_tenant,p_location,actor,p_request,'closed') on conflict do nothing;
    get diagnostics changed=row_count;
    if changed>0 then
      insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
        values(p_tenant,p_location,actor,'inventory.stock_request_closed','stock_request',p_request,
          jsonb_build_object('requestId',p_request));
    end if;
  end if;
  return mealdeck_private.stock_movement_request_result(p_tenant,p_location,actor,p_request);
end $$;
revoke all on function public.mealdeck_ops_stock_request_status(uuid,uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_stock_request_status(uuid,uuid,uuid,boolean) to authenticated;
-- Coordinated UI/DB rollout: retain the legacy definition for owner-controlled
-- compatibility, but prevent API clients bypassing request identity and MFA.
revoke all on function public.mealdeck_ops_record_stock(uuid,uuid,uuid,numeric,text,text)
  from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;

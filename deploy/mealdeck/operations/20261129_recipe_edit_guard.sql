-- Protected recipe editing and future ingredient metadata captured at save.
-- Additive operation for the independently bootstrapped MealDeck database.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.mealdeck_ops_recipe_history') is null
    or to_regprocedure('mealdeck_ops_private.can(uuid,uuid,text)') is null
    or to_regprocedure('mealdeck_private.ingredient_canonical_guard()') is null
    or to_regprocedure('mealdeck_private.ingredient_reference_guard()') is null
    or to_regprocedure('public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb)') is null
  then raise exception 'mealdeck_recipe_edit_wrong_installation'; end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_canonical_guard' and tgenabled in ('O','A')
      and tgfoid='mealdeck_private.ingredient_canonical_guard()'::regprocedure)
    or (select count(*) from pg_trigger where tgname='mealdeck_ingredient_reference_guard'
      and tgenabled in ('O','A') and tgfoid='mealdeck_private.ingredient_reference_guard()'::regprocedure
      and tgrelid=any(array['public.mealdeck_ops_recipe_lines'::regclass,
        'public.mealdeck_ops_stock_movements'::regclass,'public.mealdeck_ops_ingredient_costs'::regclass]))<>3
  then raise exception 'mealdeck_recipe_edit_ingredient_guards_required'; end if;
  if not exists(select 1 from pg_class c where c.oid='mealdeck_private.installation'::regclass
      and pg_has_role(current_user,c.relowner,'USAGE'))
  then raise exception 'mealdeck_recipe_edit_database_owner_required'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_recipe_edit_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.recipe_version_snapshots (
  tenant_id uuid not null,
  item_id uuid not null,
  recipe_id uuid not null,
  recipe_version integer not null check(recipe_version>0),
  snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
  recorded_by uuid not null,
  recorded_at timestamptz not null,
  primary key(recipe_id,recipe_version),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  foreign key(tenant_id,recipe_id) references public.mealdeck_ops_recipes(tenant_id,id)
);
alter table mealdeck_private.recipe_version_snapshots enable row level security;
revoke all on mealdeck_private.recipe_version_snapshots from public,anon,authenticated,service_role;

create or replace function mealdeck_private.recipe_snapshot_immutable()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'mealdeck_recipe_snapshot_immutable' using errcode='55000'; end $$;
drop trigger if exists mealdeck_recipe_snapshot_immutable on mealdeck_private.recipe_version_snapshots;
create trigger mealdeck_recipe_snapshot_immutable before update or delete or truncate
  on mealdeck_private.recipe_version_snapshots for each statement
  execute function mealdeck_private.recipe_snapshot_immutable();

-- Rechecked after every potentially blocking row lock. Auth-owned MFA factors,
-- current staff access and the selected kitchen remain authoritative.
create or replace function mealdeck_private.recipe_edit_assert_scope(
  p_tenant uuid,p_location uuid,p_item uuid,p_write boolean
) returns void language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or actor is null
    or not exists(select 1 from auth.users u where u.id=actor
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp()))
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where id=p_location and tenant_id=p_tenant and active)
    or not mealdeck_ops_private.can(p_tenant,p_location,'recipes.read')
    or (p_write and not mealdeck_ops_private.can(p_tenant,null,'recipes.write'))
    or not exists(select 1 from public.menu_items i where i.tenant_id=p_tenant and i.id=p_item
      and (mealdeck_ops_private.can(p_tenant,null,'recipes.read')
        or exists(select 1 from public.menu_item_station_routes r
          where r.tenant_id=p_tenant and r.location_id=p_location and r.item_id=p_item)))
  then raise exception 'mealdeck_recipe_edit_forbidden' using errcode='42501'; end if;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=actor and status='verified') and aal<>'aal2'
  then raise exception 'mealdeck_recipe_edit_mfa_required' using errcode='42501'; end if;
end $$;

create or replace function mealdeck_private.recipe_ingredient_source(p_tenant uuid,p_ingredient uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('ingredientId',i.id,'name',i.name,'unit',i.base_unit,
    'allergens',i.allergens,'active',i.active,'updatedAt',i.updated_at)
  from public.mealdeck_ops_ingredients i where i.tenant_id=p_tenant and i.id=p_ingredient
$$;

create or replace function mealdeck_private.recipe_edit_current(p_tenant uuid,p_item uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('recipeId',r.id,'recipeVersion',r.version,
    'yieldUnits',r.yield_units::text,'prepMinutes',r.prep_minutes,'instructions',r.instructions,
    'updatedAt',r.updated_at,'ingredients',coalesce((
      select jsonb_agg(mealdeck_private.recipe_ingredient_source(p_tenant,l.ingredient_id)
        ||jsonb_build_object('quantity',l.quantity::text,'wastePercent',l.waste_pct::text)
        order by l.ingredient_id)
      from public.mealdeck_ops_recipe_lines l where l.tenant_id=p_tenant and l.recipe_id=r.id
    ),'[]'::jsonb))
  from public.mealdeck_ops_recipes r where r.tenant_id=p_tenant and r.menu_item_id=p_item
$$;

create or replace function mealdeck_private.recipe_edit_basis(p_tenant uuid,p_item uuid,p_sources uuid[])
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('itemName',i.name,'recipeUpdatedAt',(
    select r.updated_at from public.mealdeck_ops_recipes r where r.tenant_id=p_tenant and r.menu_item_id=p_item
  ),'ingredients',coalesce((
    select jsonb_agg(mealdeck_private.recipe_ingredient_source(p_tenant,g.id) order by g.id)
    from public.mealdeck_ops_ingredients g where g.tenant_id=p_tenant and g.id=any(p_sources)
  ),'[]'::jsonb)) from public.menu_items i where i.tenant_id=p_tenant and i.id=p_item
$$;

create or replace function public.mealdeck_ops_recipe_detail(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  perform mealdeck_private.recipe_edit_assert_scope(p_tenant,p_location,p_item,false);
  return (
    select jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
      'item',jsonb_build_object('itemId',i.id,'name',i.name,'brandName',b.name),
      'recipe',mealdeck_private.recipe_edit_current(p_tenant,p_item),
      'snapshotCaptured',exists(select 1 from public.mealdeck_ops_recipes r
        join mealdeck_private.recipe_version_snapshots s on s.recipe_id=r.id and s.recipe_version=r.version
        where r.tenant_id=p_tenant and r.menu_item_id=p_item),
      'sources',coalesce((select jsonb_agg(mealdeck_private.recipe_ingredient_source(p_tenant,g.id) order by g.id)
        from public.mealdeck_ops_ingredients g where g.tenant_id=p_tenant and (
          (mealdeck_ops_private.can(p_tenant,null,'recipes.write') and g.id in (
            select a.id from public.mealdeck_ops_ingredients a where a.tenant_id=p_tenant
              order by a.name,a.id limit 1000))
          or exists(select 1 from public.mealdeck_ops_recipe_lines l join public.mealdeck_ops_recipes r
            on r.tenant_id=l.tenant_id and r.id=l.recipe_id
            where l.tenant_id=p_tenant and l.ingredient_id=g.id and r.menu_item_id=p_item)
        )),'[]'::jsonb),
      'sourceLimit',1000,'sourcesTruncated',mealdeck_ops_private.can(p_tenant,null,'recipes.write')
        and (select count(*)>1000 from public.mealdeck_ops_ingredients where tenant_id=p_tenant))
    from public.menu_items i left join public.tenant_brands b on b.tenant_id=i.tenant_id and b.id=i.brand_id
    where i.tenant_id=p_tenant and i.id=p_item
  );
end $$;

create or replace function public.mealdeck_ops_save_recipe_checked(
  p_tenant uuid,p_location uuid,p_item uuid,p_expected_version integer,p_expected_basis jsonb,
  p_yield numeric,p_prep integer,p_instructions text,p_ingredients jsonb
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='3s' as $$
declare previous public.mealdeck_ops_recipes%rowtype; recipe_id uuid; source_ids uuid[];
  line jsonb; ingredient_id uuid; quantity numeric; waste numeric; actual_basis jsonb;
  captured jsonb; saved_at timestamptz; actual_version integer;
begin
  perform mealdeck_private.recipe_edit_assert_scope(p_tenant,p_location,p_item,true);
  if p_expected_version is null or p_expected_version<0 or p_expected_version>=2147483647
    or p_yield is null or p_yield<=0 or p_yield>100000 or p_yield<>trunc(p_yield,3)
    or p_prep is null or p_prep<0 or p_prep>1440
    or p_instructions is null or length(p_instructions)>12000
    or jsonb_typeof(p_ingredients) is distinct from 'array'
    or jsonb_typeof(p_expected_basis) is distinct from 'object'
  then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
  if jsonb_array_length(p_ingredients)>60
    or not(p_expected_basis ?& array['itemName','recipeUpdatedAt','ingredients'])
    or p_expected_basis-array['itemName','recipeUpdatedAt','ingredients']<>'{}'::jsonb
    or jsonb_typeof(p_expected_basis->'itemName') is distinct from 'string'
    or jsonb_typeof(p_expected_basis->'recipeUpdatedAt') not in ('string','null')
    or jsonb_typeof(p_expected_basis->'ingredients') is distinct from 'array'
  then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
  if jsonb_array_length(p_expected_basis->'ingredients')>120
  then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
  for line in select value from jsonb_array_elements(p_ingredients) loop
    if jsonb_typeof(line) is distinct from 'object'
    then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
    if not(line ?& array['ingredientId','quantity','wastePercent'])
      or line-array['ingredientId','quantity','wastePercent']<>'{}'::jsonb
      or jsonb_typeof(line->'ingredientId') is distinct from 'string'
      or (line->>'ingredientId')!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      or jsonb_typeof(line->'quantity') is distinct from 'string'
      or (line->>'quantity')!~'^[0-9]{1,7}([.][0-9]{1,3})?$'
      or jsonb_typeof(line->'wastePercent') is distinct from 'string'
      or (line->>'wastePercent')!~'^[0-9]{1,3}([.][0-9]{1,2})?$'
    then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
    quantity:=(line->>'quantity')::numeric; waste:=(line->>'wastePercent')::numeric;
    if quantity<=0 or quantity>1000000 or waste<0 or waste>100
    then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
  end loop;
  if (select count(distinct (v->>'ingredientId')::uuid) from jsonb_array_elements(p_ingredients) v)
      <>jsonb_array_length(p_ingredients)
  then raise exception 'mealdeck_recipe_edit_duplicate_ingredient' using errcode='22023'; end if;

  -- The stable product parent also serializes concurrent first-recipe creation.
  -- Every writer in this operation takes item -> recipe -> sorted ingredients.
  perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
  select * into previous from public.mealdeck_ops_recipes r
    where r.tenant_id=p_tenant and r.menu_item_id=p_item for update;
  actual_version:=coalesce(previous.version,0);
  select coalesce(array_agg(distinct ingredient order by ingredient),'{}'::uuid[]) into source_ids from (
    select (v->>'ingredientId')::uuid ingredient from jsonb_array_elements(p_ingredients) v
    union select l.ingredient_id from public.mealdeck_ops_recipe_lines l
      where l.tenant_id=p_tenant and l.recipe_id=previous.id
  ) sources;
  perform g.id from public.mealdeck_ops_ingredients g where g.tenant_id=p_tenant and g.id=any(source_ids)
    order by g.id for share;
  perform mealdeck_private.recipe_edit_assert_scope(p_tenant,p_location,p_item,true);
  actual_basis:=mealdeck_private.recipe_edit_basis(p_tenant,p_item,source_ids);
  if actual_version<>p_expected_version or actual_basis is distinct from p_expected_basis
  then raise exception 'mealdeck_recipe_edit_conflict' using errcode='40001'; end if;
  for line in select value from jsonb_array_elements(p_ingredients) loop
    if not exists(select 1 from public.mealdeck_ops_ingredients g where g.tenant_id=p_tenant
      and g.id=(line->>'ingredientId')::uuid and g.active)
    then raise exception 'mealdeck_recipe_edit_ingredient_unavailable' using errcode='22023'; end if;
  end loop;
  saved_at:=clock_timestamp();
  if previous.id is null then
    insert into public.mealdeck_ops_recipes(tenant_id,menu_item_id,yield_units,prep_minutes,instructions,updated_by,updated_at)
      values(p_tenant,p_item,p_yield,p_prep,p_instructions,auth.uid(),saved_at)
      on conflict(tenant_id,menu_item_id) do nothing returning id into recipe_id;
    if recipe_id is null
    then raise exception 'mealdeck_recipe_edit_conflict' using errcode='40001'; end if;
  else
    -- Preserve the legacy quantity-only archive exactly as that contract records
    -- it. It cannot acquire historical ingredient metadata retroactively.
    insert into public.mealdeck_ops_recipe_history(tenant_id,recipe_id,version,snapshot,archived_by)
      values(p_tenant,previous.id,previous.version,jsonb_build_object('yield',previous.yield_units,
        'prepMinutes',previous.prep_minutes,'instructions',previous.instructions,'ingredients',coalesce((
          select jsonb_agg(jsonb_build_object('ingredientId',l.ingredient_id,'quantity',l.quantity,
            'wastePercent',l.waste_pct) order by l.ingredient_id)
          from public.mealdeck_ops_recipe_lines l where l.tenant_id=p_tenant and l.recipe_id=previous.id
        ),'[]'::jsonb)),auth.uid());
    update public.mealdeck_ops_recipes r set yield_units=p_yield,prep_minutes=p_prep,
      instructions=p_instructions,version=r.version+1,updated_by=auth.uid(),updated_at=saved_at
      where r.tenant_id=p_tenant and r.id=previous.id returning r.id into recipe_id;
    delete from public.mealdeck_ops_recipe_lines l where l.tenant_id=p_tenant and l.recipe_id=previous.id;
  end if;
  for line in select value from jsonb_array_elements(p_ingredients) loop
    insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity,waste_pct)
      values(p_tenant,recipe_id,(line->>'ingredientId')::uuid,(line->>'quantity')::numeric,(line->>'wastePercent')::numeric);
  end loop;
  captured:=mealdeck_private.recipe_edit_current(p_tenant,p_item)
    ||jsonb_build_object('schemaVersion',1,'itemId',p_item,'itemName',actual_basis->>'itemName');
  insert into mealdeck_private.recipe_version_snapshots(tenant_id,item_id,recipe_id,recipe_version,snapshot,recorded_by,recorded_at)
    values(p_tenant,p_item,recipe_id,actual_version+1,captured,auth.uid(),saved_at);
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,auth.uid(),'recipe.save_checked','recipe',recipe_id,
      jsonb_build_object('version',actual_version),jsonb_build_object('version',actual_version+1,'snapshotCaptured',true));
  return public.mealdeck_ops_recipe_detail(p_tenant,p_location,p_item);
end $$;

create or replace function public.mealdeck_ops_recipe_history_checked(
  p_tenant uuid,p_location uuid,p_item uuid,p_before_version integer default null,p_limit integer default 20
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare selected_recipe uuid; rows jsonb; has_more boolean;
begin
  perform mealdeck_private.recipe_edit_assert_scope(p_tenant,p_location,p_item,false);
  if p_limit is null or p_limit<1 or p_limit>50 or (p_before_version is not null and p_before_version<1)
  then raise exception 'mealdeck_recipe_edit_invalid' using errcode='22023'; end if;
  select id into selected_recipe from public.mealdeck_ops_recipes where tenant_id=p_tenant and menu_item_id=p_item;
  with combined as (
    select s.recipe_version,'captured'::text kind,s.recorded_at,s.snapshot
      from mealdeck_private.recipe_version_snapshots s where s.tenant_id=p_tenant and s.recipe_id=selected_recipe
    union all
    select h.version,'legacy_incomplete',h.archived_at,jsonb_build_object(
      'yieldUnits',h.snapshot->>'yield','prepMinutes',h.snapshot->'prepMinutes','instructions',h.snapshot->'instructions',
      'ingredients',coalesce((select jsonb_agg(jsonb_build_object('ingredientId',l->'ingredientId',
        'quantity',l->>'quantity','wastePercent',l->>'wastePercent') order by l->>'ingredientId')
        from jsonb_array_elements(h.snapshot->'ingredients') l),'[]'::jsonb))
      from public.mealdeck_ops_recipe_history h where h.tenant_id=p_tenant and h.recipe_id=selected_recipe
        and not exists(select 1 from mealdeck_private.recipe_version_snapshots s
          where s.recipe_id=h.recipe_id and s.recipe_version=h.version)
  ), page as (
    select * from combined where p_before_version is null or recipe_version<p_before_version
      order by recipe_version desc limit p_limit+1
  ), numbered as (select *,row_number() over(order by recipe_version desc) n from page)
  select coalesce(jsonb_agg(jsonb_build_object('recipeVersion',recipe_version,'kind',kind,
      'recordedAt',recorded_at,'snapshot',snapshot) order by recipe_version desc) filter(where n<=p_limit),'[]'::jsonb),
    coalesce(bool_or(n>p_limit),false) into rows,has_more from numbered;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'itemId',p_item,
    'recipeId',selected_recipe,'entries',rows,'nextBeforeVersion',case when has_more then
      (rows->(jsonb_array_length(rows)-1)->>'recipeVersion')::integer else null end);
end $$;

revoke all on function mealdeck_private.recipe_snapshot_immutable() from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.recipe_edit_assert_scope(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.recipe_ingredient_source(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.recipe_edit_current(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.recipe_edit_basis(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_recipe_detail(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_recipe_history_checked(uuid,uuid,uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_recipe_detail(uuid,uuid,uuid) to authenticated;
grant execute on function public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb) to authenticated;
grant execute on function public.mealdeck_ops_recipe_history_checked(uuid,uuid,uuid,integer,integer) to authenticated;
-- Retain the old definition/history for privileged compatibility, while API
-- clients must use the checked writer and its current authority requirements.
revoke all on function public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;

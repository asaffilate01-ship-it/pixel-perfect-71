-- Reviewed additive operation for the independent MealDeck database only.
-- Install after product food information, before publishing the checked editor.
-- No ingredients, supplier statements or allergen declarations are seeded.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.mealdeck_ops_ingredients') is null
    or to_regprocedure('mealdeck_private.food_information_basis(uuid,uuid)') is null
    or to_regclass('mealdeck_private.product_food_information') is null
  then raise exception 'mealdeck_ingredient_wrong_installation'; end if;
  if not exists(select 1 from mealdeck_private.installation where singleton
    and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_ingredient_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.ingredient_provenance(
  tenant_id uuid not null, ingredient_id uuid primary key,
  revision bigint not null check(revision>0),
  source jsonb not null check(jsonb_typeof(source)='object'),
  updated_at timestamptz not null, updated_by uuid,
  foreign key(tenant_id,ingredient_id) references public.mealdeck_ops_ingredients(tenant_id,id)
);
create table if not exists mealdeck_private.ingredient_source_history(
  tenant_id uuid not null, ingredient_id uuid not null, revision bigint not null check(revision>0),
  action text not null check(action in ('created','updated','archived','reactivated')),
  origin text not null check(origin in ('checked_editor','database')),
  previous_value jsonb, next_value jsonb not null,
  change_note text not null, actor_id uuid, recorded_at timestamptz not null default clock_timestamp(),
  primary key(ingredient_id,revision),
  foreign key(tenant_id,ingredient_id) references public.mealdeck_ops_ingredients(tenant_id,id)
);
-- Transaction-local handoff to the canonical-table trigger. API clients have
-- no grants; an ordinary custom setting cannot forge this provenance context.
create table if not exists mealdeck_private.ingredient_write_context(
  transaction_id bigint not null, ingredient_id uuid not null,
  tenant_id uuid not null, location_id uuid not null, source jsonb not null,
  change_note text not null,
  primary key(transaction_id,ingredient_id)
);
create table if not exists mealdeck_private.ingredient_write_requests(
  tenant_id uuid not null, location_id uuid not null, actor_id uuid not null,
  request_id uuid not null, state text not null check(state in ('recorded','closed')),
  payload jsonb, receipt jsonb, created_at timestamptz not null default clock_timestamp(),
  primary key(tenant_id,location_id,actor_id,request_id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id),
  check((state='recorded')=(payload is not null and receipt is not null))
);
do $private$ declare name text; begin
  foreach name in array array['ingredient_provenance','ingredient_source_history','ingredient_write_context','ingredient_write_requests'] loop
    execute format('alter table mealdeck_private.%I enable row level security',name);
    execute format('revoke all on mealdeck_private.%I from public,anon,authenticated,service_role',name);
  end loop;
end $private$;
create index if not exists mealdeck_ingredient_recipe_reference on public.mealdeck_ops_recipe_lines(tenant_id,ingredient_id,recipe_id);
create index if not exists mealdeck_ingredient_stock_reference on public.mealdeck_ops_stock_movements(tenant_id,ingredient_id);
create index if not exists mealdeck_ingredient_cost_reference on public.mealdeck_ops_ingredient_costs(tenant_id,ingredient_id);

create or replace function mealdeck_private.ingredient_empty_source()
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('supplier','','productCode','','specification','','evidence','','checkedOn',null)
$$;
create or replace function mealdeck_private.ingredient_row(p_row public.mealdeck_ops_ingredients)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('name',p_row.name,'baseUnit',p_row.base_unit,'allergens',p_row.allergens,
    'reorderThreshold',p_row.reorder_threshold,'active',p_row.active,'updatedAt',p_row.updated_at)
$$;
create or replace function mealdeck_private.ingredient_snapshot(p_tenant uuid,p_ingredient uuid)
returns text language sql stable security definer set search_path='' as $$
  select md5(jsonb_build_object('ingredient',to_jsonb(i),'revision',coalesce(p.revision,0),
    'source',coalesce(p.source,mealdeck_private.ingredient_empty_source()),'recipes',coalesce((
      select jsonb_agg(jsonb_build_object('id',r.id,'version',r.version) order by r.id)
      from public.mealdeck_ops_recipe_lines l join public.mealdeck_ops_recipes r on r.id=l.recipe_id and r.tenant_id=l.tenant_id
      where l.tenant_id=p_tenant and l.ingredient_id=p_ingredient),'[]'::jsonb))::text)
  from public.mealdeck_ops_ingredients i left join mealdeck_private.ingredient_provenance p
    on p.ingredient_id=i.id and p.tenant_id=i.tenant_id where i.tenant_id=p_tenant and i.id=p_ingredient
$$;

create or replace function mealdeck_private.ingredient_assert_scope(p_tenant uuid,p_location uuid,p_ingredient uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
declare aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or auth.uid() is null
    or not exists(select 1 from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations where tenant_id=p_tenant and id=p_location and active)
    or not (mealdeck_ops_private.can(p_tenant,p_location,'recipes.read') or mealdeck_ops_private.can(p_tenant,p_location,'inventory.read'))
    or (p_write and not mealdeck_ops_private.can(p_tenant,null,'recipes.write'))
  then raise exception 'mealdeck_ingredient_forbidden' using errcode='42501'; end if;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified') and aal<>'aal2'
  then raise exception 'mealdeck_ingredient_mfa_required' using errcode='42501'; end if;
  if p_ingredient is not null and not exists(select 1 from public.mealdeck_ops_ingredients i where i.tenant_id=p_tenant and i.id=p_ingredient
    and (mealdeck_ops_private.can(p_tenant,null,'recipes.read') or mealdeck_ops_private.can(p_tenant,p_location,'costs.read')
      or exists(select 1 from public.mealdeck_ops_stock_movements sm where sm.tenant_id=p_tenant and sm.location_id=p_location and sm.ingredient_id=i.id)
      or exists(select 1 from public.mealdeck_ops_recipe_lines l join public.mealdeck_ops_recipes r on r.id=l.recipe_id and r.tenant_id=l.tenant_id
        join public.menu_item_station_routes route on route.tenant_id=r.tenant_id and route.item_id=r.menu_item_id and route.location_id=p_location
        where l.tenant_id=p_tenant and l.ingredient_id=i.id)))
  then raise exception 'mealdeck_ingredient_forbidden' using errcode='42501'; end if;
end $$;

-- Reference writers hold SHARE until commit. A unit editor holds the ingredient
-- row exclusively and checks references after acquiring it, including legacy
-- owner-run calls whose original unit precheck happened before a lock wait.
create or replace function mealdeck_private.ingredient_reference_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.mealdeck_ops_ingredients where tenant_id=new.tenant_id and id=new.ingredient_id for share;
  if not found then raise exception 'mealdeck_ingredient_reference_missing' using errcode='23503'; end if;
  return new;
end $$;
create or replace function mealdeck_private.ingredient_canonical_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.id<>old.id or new.tenant_id<>old.tenant_id then raise exception 'mealdeck_ingredient_identity_immutable'; end if;
    if new.base_unit is distinct from old.base_unit and (
      exists(select 1 from public.mealdeck_ops_recipe_lines where tenant_id=old.tenant_id and ingredient_id=old.id)
      or exists(select 1 from public.mealdeck_ops_stock_movements where tenant_id=old.tenant_id and ingredient_id=old.id)
      or exists(select 1 from public.mealdeck_ops_ingredient_costs where tenant_id=old.tenant_id and ingredient_id=old.id))
    then raise exception 'mealdeck_ingredient_unit_in_use' using errcode='22023'; end if;
    new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
  else new.updated_at:=clock_timestamp(); end if;
  return new;
end $$;
create or replace function mealdeck_private.ingredient_history_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'mealdeck_ingredient_history_immutable' using errcode='42501'; end $$;
create or replace function mealdeck_private.ingredient_record_change()
returns trigger language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare context mealdeck_private.ingredient_write_context%rowtype; prior mealdeck_private.ingredient_provenance%rowtype;
  next_revision bigint; old_value jsonb; new_value jsonb; new_source jsonb; action text; origin text; note text;
begin
  delete from mealdeck_private.ingredient_write_context where transaction_id=txid_current() and ingredient_id=new.id and tenant_id=new.tenant_id returning * into context;
  select * into prior from mealdeck_private.ingredient_provenance where tenant_id=new.tenant_id and ingredient_id=new.id for update;
  next_revision:=coalesce(prior.revision,0)+1;
  new_source:=coalesce(context.source,prior.source,mealdeck_private.ingredient_empty_source());
  action:=case when tg_op='INSERT' then 'created' when old.active and not new.active then 'archived' when not old.active and new.active then 'reactivated' else 'updated' end;
  origin:=case when context.ingredient_id is null then 'database' else 'checked_editor' end;
  note:=coalesce(context.change_note,'Canonical database change; no new supplier evidence was supplied.');
  if tg_op='UPDATE' then old_value:=jsonb_build_object('ingredient',mealdeck_private.ingredient_row(old),'source',coalesce(prior.source,mealdeck_private.ingredient_empty_source())); end if;
  new_value:=jsonb_build_object('ingredient',mealdeck_private.ingredient_row(new),'source',new_source);
  insert into mealdeck_private.ingredient_provenance(tenant_id,ingredient_id,revision,source,updated_at,updated_by)
    values(new.tenant_id,new.id,next_revision,new_source,new.updated_at,auth.uid())
    on conflict(ingredient_id) do update set revision=excluded.revision,source=excluded.source,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
  insert into mealdeck_private.ingredient_source_history(tenant_id,ingredient_id,revision,action,origin,previous_value,next_value,change_note,actor_id)
    values(new.tenant_id,new.id,next_revision,action,origin,old_value,new_value,note,auth.uid());
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(new.tenant_id,context.location_id,auth.uid(),'ingredient.source.'||action,'ingredient',new.id,old_value,new_value||jsonb_build_object('revision',next_revision,'origin',origin,'changeNote',note));
  return new;
end $$;

drop trigger if exists mealdeck_ingredient_canonical_guard on public.mealdeck_ops_ingredients;
create trigger mealdeck_ingredient_canonical_guard before insert or update on public.mealdeck_ops_ingredients for each row execute function mealdeck_private.ingredient_canonical_guard();
drop trigger if exists mealdeck_ingredient_record_change on public.mealdeck_ops_ingredients;
create trigger mealdeck_ingredient_record_change after insert or update on public.mealdeck_ops_ingredients for each row execute function mealdeck_private.ingredient_record_change();
do $triggers$ declare name text; begin
  foreach name in array array['mealdeck_ops_recipe_lines','mealdeck_ops_stock_movements','mealdeck_ops_ingredient_costs'] loop
    execute format('drop trigger if exists mealdeck_ingredient_reference_guard on public.%I',name);
    execute format('create trigger mealdeck_ingredient_reference_guard before insert or update on public.%I for each row execute function mealdeck_private.ingredient_reference_guard()',name);
  end loop;
  foreach name in array array['ingredient_source_history','ingredient_write_requests'] loop
    execute format('drop trigger if exists mealdeck_ingredient_history_guard on mealdeck_private.%I',name);
    execute format('create trigger mealdeck_ingredient_history_guard before update or delete on mealdeck_private.%I for each row execute function mealdeck_private.ingredient_history_guard()',name);
    execute format('drop trigger if exists mealdeck_ingredient_truncate_guard on mealdeck_private.%I',name);
    execute format('create trigger mealdeck_ingredient_truncate_guard before truncate on mealdeck_private.%I for each statement execute function mealdeck_private.ingredient_history_guard()',name);
  end loop;
end $triggers$;

create or replace function public.mealdeck_ops_ingredient_detail(p_tenant uuid,p_location uuid,p_ingredient uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare item public.mealdeck_ops_ingredients%rowtype; provenance mealdeck_private.ingredient_provenance%rowtype;
  history jsonb; recipes jsonb; history_count bigint; recipe_count bigint;
begin
  perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,p_ingredient,false);
  select * into item from public.mealdeck_ops_ingredients where tenant_id=p_tenant and id=p_ingredient;
  if not found then raise exception 'mealdeck_ingredient_forbidden' using errcode='42501'; end if;
  select * into provenance from mealdeck_private.ingredient_provenance where tenant_id=p_tenant and ingredient_id=p_ingredient;
  select count(*) into history_count from mealdeck_private.ingredient_source_history where tenant_id=p_tenant and ingredient_id=p_ingredient;
  select coalesce(jsonb_agg(jsonb_build_object('revision',h.revision,'action',h.action,'origin',h.origin,'before',h.previous_value,
    'after',h.next_value,'changeNote',h.change_note,'recordedAt',h.recorded_at) order by h.revision desc),'[]'::jsonb) into history
    from (select * from mealdeck_private.ingredient_source_history where tenant_id=p_tenant and ingredient_id=p_ingredient order by revision desc limit 20) h;
  with visible as (
    select r.id,r.menu_item_id,r.version,m.name,m.active,
      case when f.reviewed and f.basis=mealdeck_private.food_information_basis(p_tenant,m.id) then 'reviewed'
        when f.reviewed then 'needs_review' else 'unreviewed' end review_state
    from public.mealdeck_ops_recipe_lines l join public.mealdeck_ops_recipes r on r.id=l.recipe_id and r.tenant_id=l.tenant_id
    join public.menu_items m on m.id=r.menu_item_id and m.tenant_id=r.tenant_id
    left join mealdeck_private.product_food_information f on f.item_id=m.id and f.tenant_id=m.tenant_id
    where l.tenant_id=p_tenant and l.ingredient_id=p_ingredient and (mealdeck_ops_private.can(p_tenant,null,'recipes.read')
      or exists(select 1 from public.menu_item_station_routes route where route.tenant_id=p_tenant and route.location_id=p_location and route.item_id=m.id))
  ) select (select count(*) from visible),coalesce(jsonb_agg(jsonb_build_object('recipeId',v.id,'itemId',v.menu_item_id,
      'itemName',v.name,'version',v.version,'productActive',v.active,'foodReviewState',v.review_state) order by v.name,v.id),'[]'::jsonb)
    into recipe_count,recipes from (select * from visible order by name,id limit 100) v;
  return jsonb_build_object('tenantId',p_tenant,'locationId',p_location,'ingredientId',p_ingredient,
    'revision',coalesce(provenance.revision,0),'snapshot',mealdeck_private.ingredient_snapshot(p_tenant,p_ingredient),
    'ingredient',mealdeck_private.ingredient_row(item),'source',coalesce(provenance.source,mealdeck_private.ingredient_empty_source()),
    'unitLocked',exists(select 1 from public.mealdeck_ops_recipe_lines where tenant_id=p_tenant and ingredient_id=p_ingredient)
      or exists(select 1 from public.mealdeck_ops_stock_movements where tenant_id=p_tenant and ingredient_id=p_ingredient)
      or exists(select 1 from public.mealdeck_ops_ingredient_costs where tenant_id=p_tenant and ingredient_id=p_ingredient),
    'affectedRecipes',recipes,'affectedRecipeCount',recipe_count,'affectedRecipeLimit',100,'affectedRecipeTruncated',recipe_count>100,
    'history',history,'historyCount',history_count,'historyLimit',20,'historyTruncated',history_count>20);
end $$;

create or replace function mealdeck_private.ingredient_validate_document(p_document jsonb,p_note text)
returns void language plpgsql immutable set search_path='' as $$
declare value text; field text; source jsonb; checked date;
begin
  if jsonb_typeof(p_document) is distinct from 'object'
    or not(p_document ?& array['name','baseUnit','allergens','reorderThreshold','active','source'])
    or p_document-array['name','baseUnit','allergens','reorderThreshold','active','source']<>'{}'::jsonb
    or jsonb_typeof(p_document->'name') is distinct from 'string' or length(btrim(p_document->>'name')) not between 2 and 140
    or p_document->>'baseUnit' not in ('g','ml','each') or jsonb_typeof(p_document->'active') is distinct from 'boolean'
    or jsonb_typeof(p_document->'reorderThreshold') is distinct from 'number'
    or (p_document->>'reorderThreshold')::numeric not between 0 and 100000000
    or round((p_document->>'reorderThreshold')::numeric,3)<>(p_document->>'reorderThreshold')::numeric
    or jsonb_typeof(p_document->'allergens') is distinct from 'array'
    or p_note is null or length(btrim(p_note)) not between 5 and 500
  then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  if jsonb_array_length(p_document->'allergens')>30
    or exists(select 1 from jsonb_array_elements(p_document->'allergens') a where jsonb_typeof(a) is distinct from 'string' or length(btrim(a#>>'{}')) not between 1 and 80)
    or (select count(distinct lower(btrim(a))) from jsonb_array_elements_text(p_document->'allergens') a)<>jsonb_array_length(p_document->'allergens')
  then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  source:=p_document->'source';
  if jsonb_typeof(source) is distinct from 'object' or not(source ?& array['supplier','productCode','specification','evidence','checkedOn'])
    or source-array['supplier','productCode','specification','evidence','checkedOn']<>'{}'::jsonb
  then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  foreach field in array array['supplier','productCode','specification','evidence'] loop
    if jsonb_typeof(source->field) is distinct from 'string'
      or length(source->>field)>(case field when 'supplier' then 160 when 'productCode' then 120 when 'specification' then 300 else 1500 end)
    then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  end loop;
  if source->'checkedOn'<>'null'::jsonb then
    if jsonb_typeof(source->'checkedOn') is distinct from 'string' or source->>'checkedOn' !~ '^\d{4}-\d{2}-\d{2}$'
    then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
    begin checked:=(source->>'checkedOn')::date; exception when others then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end;
    if checked<date '2000-01-01' or checked>date '2100-12-31' then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  end if;
  for value in select p_document->>'name' union all select p_note union all select a from jsonb_array_elements_text(p_document->'allergens') a
      union all select source->>key from unnest(array['supplier','productCode','specification','evidence']) key loop
    if exists(select 1 from generate_series(1,length(value)) n cross join
      (values(0,8),(11,12),(14,31),(127,159),(173,173),(1536,1541),(1564,1564),(1757,1757),(1807,1807),(2192,2193),
        (2274,2274),(6158,6158),(8203,8207),(8232,8238),(8288,8292),(8294,8303),(65279,65279),(65529,65531),
        (69821,69821),(69837,69837),(78896,78911),(113824,113827),(119155,119162),(917505,917505),(917536,917631)) banned(lo,hi)
      where ascii(substr(value,n,1)) between banned.lo and banned.hi)
    then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  end loop;
end $$;

create or replace function public.mealdeck_ops_save_ingredient_provenance(
  p_tenant uuid,p_location uuid,p_request uuid,p_ingredient uuid,p_expected_revision bigint,p_expected_snapshot text,
  p_document jsonb,p_change_note text,p_acknowledge_impacts boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare actor uuid:=auth.uid(); request mealdeck_private.ingredient_write_requests%rowtype; item public.mealdeck_ops_ingredients%rowtype;
  payload jsonb; result jsonb; ingredient uuid; revision bigint;
begin
  perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,null,true);
  if p_request is null or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=9007199254740991
    or p_acknowledge_impacts is null or (p_ingredient is null and (p_expected_revision<>0 or p_expected_snapshot is not null))
    or (p_ingredient is not null and (p_expected_snapshot is null or p_expected_snapshot!~'^[a-f0-9]{32}$'))
  then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  perform mealdeck_private.ingredient_validate_document(p_document,p_change_note);
  if p_document->'source'->>'checkedOn' is not null and (p_document->'source'->>'checkedOn')::date>(now() at time zone 'Europe/London')::date
  then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  payload:=jsonb_build_object('ingredientId',p_ingredient,'revision',p_expected_revision,'snapshot',p_expected_snapshot,
    'document',p_document,'changeNote',p_change_note,'acknowledgeImpacts',p_acknowledge_impacts);
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-ingredient:'||p_tenant||':'||p_location||':'||actor||':'||p_request,0));
  perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,null,true);
  select * into request from mealdeck_private.ingredient_write_requests where tenant_id=p_tenant and location_id=p_location and actor_id=actor and request_id=p_request;
  if found then
    if request.state='closed' then raise exception 'mealdeck_ingredient_request_closed' using errcode='22023'; end if;
    if request.payload is distinct from payload then raise exception 'mealdeck_ingredient_request_conflict' using errcode='22023'; end if;
    return request.receipt;
  end if;
  ingredient:=coalesce(p_ingredient,gen_random_uuid());
  if p_ingredient is not null then
    select * into item from public.mealdeck_ops_ingredients where tenant_id=p_tenant and id=p_ingredient for update;
    perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,p_ingredient,true);
    select coalesce((select p.revision from mealdeck_private.ingredient_provenance p where p.tenant_id=p_tenant and p.ingredient_id=p_ingredient),0) into revision;
    if revision<>p_expected_revision or mealdeck_private.ingredient_snapshot(p_tenant,p_ingredient) is distinct from p_expected_snapshot
    then raise exception 'mealdeck_ingredient_conflict' using errcode='40001'; end if;
    if item.active and not(p_document->>'active')::boolean and not p_acknowledge_impacts
      and exists(select 1 from public.mealdeck_ops_recipe_lines where tenant_id=p_tenant and ingredient_id=p_ingredient)
    then raise exception 'mealdeck_ingredient_impacts_required' using errcode='22023'; end if;
  end if;
  insert into mealdeck_private.ingredient_write_context(transaction_id,ingredient_id,tenant_id,location_id,source,change_note)
    values(txid_current(),ingredient,p_tenant,p_location,p_document->'source',p_change_note);
  if p_ingredient is null then
    insert into public.mealdeck_ops_ingredients(id,tenant_id,name,base_unit,allergens,reorder_threshold,active)
      values(ingredient,p_tenant,btrim(p_document->>'name'),p_document->>'baseUnit',array(select btrim(a) from jsonb_array_elements_text(p_document->'allergens') a),
        (p_document->>'reorderThreshold')::numeric,(p_document->>'active')::boolean);
  else
    update public.mealdeck_ops_ingredients set name=btrim(p_document->>'name'),base_unit=p_document->>'baseUnit',
      allergens=array(select btrim(a) from jsonb_array_elements_text(p_document->'allergens') a),
      reorder_threshold=(p_document->>'reorderThreshold')::numeric,active=(p_document->>'active')::boolean where tenant_id=p_tenant and id=ingredient;
  end if;
  result:=public.mealdeck_ops_ingredient_detail(p_tenant,p_location,ingredient);
  insert into mealdeck_private.ingredient_write_requests(tenant_id,location_id,actor_id,request_id,state,payload,receipt)
    values(p_tenant,p_location,actor,p_request,'recorded',payload,result);
  return result;
end $$;

create or replace function public.mealdeck_ops_ingredient_request(p_tenant uuid,p_location uuid,p_request uuid,p_close boolean)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare request mealdeck_private.ingredient_write_requests%rowtype; actor uuid:=auth.uid();
begin
  perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,null,true);
  if p_request is null or p_close is null then raise exception 'mealdeck_ingredient_invalid' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-ingredient:'||p_tenant||':'||p_location||':'||actor||':'||p_request,0));
  perform mealdeck_private.ingredient_assert_scope(p_tenant,p_location,null,true);
  select * into request from mealdeck_private.ingredient_write_requests where tenant_id=p_tenant and location_id=p_location and actor_id=actor and request_id=p_request;
  if not found and p_close then
    insert into mealdeck_private.ingredient_write_requests(tenant_id,location_id,actor_id,request_id,state) values(p_tenant,p_location,actor,p_request,'closed');
    return jsonb_build_object('state','closed','requestId',p_request);
  end if;
  if request.state='recorded' then return jsonb_build_object('state','recorded','requestId',p_request,'record',request.receipt); end if;
  return jsonb_build_object('state',coalesce(request.state,'open'),'requestId',p_request);
end $$;

-- Preserve the old function definition for historical/owner tooling, but old
-- API clients must reload: its blind writes cannot bypass checked revisions/MFA.
revoke all on function public.mealdeck_ops_upsert_ingredient(uuid,uuid,text,text,text[],numeric) from public,anon,authenticated,service_role;
do $acl$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='mealdeck_private' and p.proname in ('ingredient_empty_source','ingredient_row','ingredient_snapshot','ingredient_assert_scope',
      'ingredient_reference_guard','ingredient_canonical_guard','ingredient_history_guard','ingredient_record_change','ingredient_validate_document') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
  end loop;
end $acl$;
revoke all on function public.mealdeck_ops_ingredient_detail(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_save_ingredient_provenance(uuid,uuid,uuid,uuid,bigint,text,jsonb,text,boolean) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_ingredient_request(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_ingredient_detail(uuid,uuid,uuid) to authenticated;
grant execute on function public.mealdeck_ops_save_ingredient_provenance(uuid,uuid,uuid,uuid,bigint,text,jsonb,text,boolean) to authenticated;
grant execute on function public.mealdeck_ops_ingredient_request(uuid,uuid,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;

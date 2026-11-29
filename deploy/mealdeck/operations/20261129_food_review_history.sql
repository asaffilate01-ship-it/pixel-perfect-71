-- Reviewed additive operation for the independent MealDeck database only.
-- Install after food information, ingredient provenance and checked recipes.
-- Captures future review inputs; it never reconstructs historical ingredients.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('mealdeck_private.product_food_information') is null
    or to_regclass('mealdeck_private.ingredient_provenance') is null
    or to_regclass('mealdeck_private.recipe_version_snapshots') is null
    or to_regprocedure('mealdeck_private.food_information_basis(uuid,uuid)') is null
    or to_regprocedure('mealdeck_private.food_information_assert_scope(uuid,uuid,uuid,boolean)') is null
    or to_regprocedure('mealdeck_private.ingredient_canonical_guard()') is null
    or to_regprocedure('mealdeck_private.ingredient_record_change()') is null
    or to_regprocedure('mealdeck_private.ingredient_reference_guard()') is null
    or to_regprocedure('mealdeck_private.food_information_product_changed()') is null
    or to_regprocedure('public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb)') is null
    or to_regprocedure('public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean)') is null
  then raise exception 'mealdeck_food_review_wrong_installation'; end if;
  if not exists(select 1 from pg_class c where c.oid='mealdeck_private.installation'::regclass
    and pg_has_role(current_user,c.relowner,'USAGE'))
  then raise exception 'mealdeck_food_review_database_owner_required'; end if;
  if not exists(select 1 from mealdeck_private.installation where singleton
    and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_food_review_wrong_installation'; end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_canonical_guard' and tgenabled in ('O','A')
      and tgfoid='mealdeck_private.ingredient_canonical_guard()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_record_change' and tgenabled in ('O','A')
      and tgfoid='mealdeck_private.ingredient_record_change()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_recipe_lines'::regclass
      and tgname='mealdeck_ingredient_reference_guard' and tgenabled in ('O','A')
      and tgfoid='mealdeck_private.ingredient_reference_guard()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.menu_items'::regclass
      and tgname='mealdeck_food_information_product_changed' and tgenabled in ('O','A')
      and tgfoid='mealdeck_private.food_information_product_changed()'::regprocedure)
    or (select provolatile from pg_proc where oid='mealdeck_private.food_information_assert_scope(uuid,uuid,uuid,boolean)'::regprocedure)<>'v'
    or exists(select 1 from (values('anon'),('authenticated'),('service_role')) roles(name)
      where has_function_privilege(roles.name,'public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb)','EXECUTE')
        or has_function_privilege(roles.name,'public.mealdeck_ops_upsert_ingredient(uuid,uuid,text,text,text[],numeric)','EXECUTE'))
  then raise exception 'mealdeck_food_review_source_guards_required'; end if;
end $guard$;

create table if not exists mealdeck_private.food_review_revisions (
  tenant_id uuid not null,
  item_id uuid not null,
  revision bigint not null check(revision>0 and revision<=9007199254740991),
  origin text not null check(origin in ('captured','legacy_baseline')),
  basis text not null check(basis~'^[a-f0-9]{32}$'),
  document jsonb not null check(jsonb_typeof(document)='object'),
  reviewed boolean not null,
  attested boolean,
  reviewed_by uuid,
  reviewed_at timestamptz,
  recorded_by uuid not null,
  recorded_at timestamptz not null,
  location_id uuid,
  source jsonb,
  primary key(item_id,revision),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id),
  check(reviewed=(reviewed_by is not null and reviewed_at is not null)),
  check((origin='captured' and source is not null and jsonb_typeof(source)='object'
      and attested is not null and (not reviewed or attested) and location_id is not null)
    or (origin='legacy_baseline' and source is null and attested is null and location_id is null))
);
alter table mealdeck_private.food_review_revisions enable row level security;
revoke all on mealdeck_private.food_review_revisions from public,anon,authenticated,service_role;
create index if not exists mealdeck_food_review_latest_review on mealdeck_private.food_review_revisions(tenant_id,item_id,revision desc) where reviewed;

create or replace function mealdeck_private.food_review_history_immutable()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'mealdeck_food_review_history_immutable' using errcode='55000'; end $$;
drop trigger if exists mealdeck_food_review_history_immutable on mealdeck_private.food_review_revisions;
create trigger mealdeck_food_review_history_immutable before update or delete or truncate
  on mealdeck_private.food_review_revisions for each statement
  execute function mealdeck_private.food_review_history_immutable();

-- Only the currently retained declaration is knowable at installation. Its
-- old source hash cannot be reversed into a historical recipe or attestation.
insert into mealdeck_private.food_review_revisions
  (tenant_id,item_id,revision,origin,basis,document,reviewed,reviewed_by,reviewed_at,recorded_by,recorded_at)
select tenant_id,item_id,revision,'legacy_baseline',basis,document,reviewed,reviewed_by,reviewed_at,updated_by,updated_at
from mealdeck_private.product_food_information on conflict(item_id,revision) do nothing;

create or replace function mealdeck_private.food_review_assert_scope(p_tenant uuid,p_location uuid,p_item uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
begin
  if current_setting('role',true) is distinct from 'authenticated'
  then raise exception 'mealdeck_food_review_forbidden' using errcode='42501'; end if;
  perform mealdeck_private.food_information_assert_scope(p_tenant,p_location,p_item,p_write);
end $$;

-- Supplier names, codes, specifications, evidence, prices and stock are not
-- returned to menu.read. The provenance revision is only a changed-source token.
create or replace function mealdeck_private.food_review_source(p_tenant uuid,p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare product jsonb; recipe jsonb; ingredients jsonb; selected_recipe uuid; line_count bigint;
begin
  select jsonb_build_object('itemId',i.id,'name',i.name,'description',i.description,
    'allergens',i.allergens,'dietary',i.dietary,'productVersion',coalesce(f.product_version,0)) into product
    from public.menu_items i left join mealdeck_private.product_food_information f on f.tenant_id=i.tenant_id and f.item_id=i.id
    where i.tenant_id=p_tenant and i.id=p_item;
  if product is null then raise exception 'mealdeck_food_review_source_unavailable' using errcode='22023'; end if;
  select r.id,jsonb_build_object('recipeId',r.id,'version',r.version,'updatedAt',r.updated_at,
    'yieldUnits',r.yield_units::text,'prepMinutes',r.prep_minutes,'instructions',r.instructions) into selected_recipe,recipe
    from public.mealdeck_ops_recipes r where r.tenant_id=p_tenant and r.menu_item_id=p_item;
  select count(*) into line_count from public.mealdeck_ops_recipe_lines l where l.tenant_id=p_tenant and l.recipe_id=selected_recipe;
  if line_count>200 or exists(select 1 from public.mealdeck_ops_recipe_lines l
    left join public.mealdeck_ops_ingredients g on g.tenant_id=l.tenant_id and g.id=l.ingredient_id
    where l.tenant_id=p_tenant and l.recipe_id=selected_recipe and g.id is null)
  then raise exception 'mealdeck_food_review_source_unavailable' using errcode='22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('ingredientId',g.id,'name',g.name,'unit',g.base_unit,
    'allergens',g.allergens,'active',g.active,'updatedAt',g.updated_at,'quantity',l.quantity::text,
    'wastePercent',l.waste_pct::text,'provenanceRevision',coalesce(p.revision,0)) order by g.id),'[]'::jsonb) into ingredients
    from public.mealdeck_ops_recipe_lines l join public.mealdeck_ops_ingredients g on g.tenant_id=l.tenant_id and g.id=l.ingredient_id
    left join mealdeck_private.ingredient_provenance p on p.tenant_id=g.tenant_id and p.ingredient_id=g.id
    where l.tenant_id=p_tenant and l.recipe_id=selected_recipe;
  return jsonb_build_object('version',1,'product',product,'recipe',recipe,'ingredients',ingredients);
end $$;

create or replace function mealdeck_private.food_review_comparison(p_current jsonb,p_basis text,p_review mealdeck_private.food_review_revisions)
returns jsonb language plpgsql immutable set search_path='' as $$
declare reasons text[]:='{}'; changed_ids uuid[]:='{}'; before_line jsonb; after_line jsonb; ingredient uuid; prior jsonb:=p_review.source;
  coverage text:=case when p_review.item_id is null then 'none' when prior is null then 'legacy' else 'captured' end;
begin
  if p_review.item_id is null or p_review.basis=p_basis then
    return jsonb_build_object('coverage',coverage,'changed',false,'reasons','[]'::jsonb,'changedIngredientIds','[]'::jsonb);
  end if;
  if prior is null then
    return jsonb_build_object('coverage','legacy','changed',true,'reasons',jsonb_build_array('legacy_source_unknown'),'changedIngredientIds','[]'::jsonb);
  end if;
  if prior->'product' is distinct from p_current->'product' then reasons:=array_append(reasons,'product_details'); end if;
  if prior->'recipe'='null'::jsonb and p_current->'recipe'<>'null'::jsonb then reasons:=array_append(reasons,'recipe_added');
  elsif prior->'recipe'<>'null'::jsonb and p_current->'recipe'='null'::jsonb then reasons:=array_append(reasons,'recipe_removed');
  elsif prior->'recipe' is distinct from p_current->'recipe' then reasons:=array_append(reasons,'recipe_details'); end if;
  for ingredient in select distinct (v->>'ingredientId')::uuid from jsonb_array_elements((prior->'ingredients')||(p_current->'ingredients')) v order by 1 loop
    select v into before_line from jsonb_array_elements(prior->'ingredients') v where v->>'ingredientId'=ingredient::text;
    select v into after_line from jsonb_array_elements(p_current->'ingredients') v where v->>'ingredientId'=ingredient::text;
    if before_line is distinct from after_line then
      changed_ids:=array_append(changed_ids,ingredient);
      if before_line is null then reasons:=array_append(reasons,'ingredient_added');
      elsif after_line is null then reasons:=array_append(reasons,'ingredient_removed');
      else
        if before_line-array['updatedAt','provenanceRevision'] is distinct from after_line-array['updatedAt','provenanceRevision']
        then reasons:=array_append(reasons,'ingredient_details'); end if;
        if before_line->'updatedAt' is distinct from after_line->'updatedAt' or before_line->'provenanceRevision' is distinct from after_line->'provenanceRevision'
        then reasons:=array_append(reasons,'ingredient_source'); end if;
      end if;
    end if;
  end loop;
  return jsonb_build_object('coverage','captured','changed',true,
    'reasons',coalesce((select jsonb_agg(reason order by reason) from (select distinct unnest(reasons) reason) d),'[]'::jsonb),
    'changedIngredientIds',to_jsonb(changed_ids));
end $$;

-- Shared queue projection: no source documents, declaration text or evidence.
create or replace function mealdeck_private.food_review_summary(p_tenant uuid,p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare saved mealdeck_private.product_food_information%rowtype; reviewed mealdeck_private.food_review_revisions%rowtype; basis text; source jsonb;
begin
  select * into saved from mealdeck_private.product_food_information where tenant_id=p_tenant and item_id=p_item;
  select * into reviewed from mealdeck_private.food_review_revisions h where h.tenant_id=p_tenant and h.item_id=p_item and h.reviewed order by h.revision desc limit 1;
  basis:=mealdeck_private.food_information_basis(p_tenant,p_item);
  source:=mealdeck_private.food_review_source(p_tenant,p_item);
  return jsonb_build_object('revision',coalesce(saved.revision,0),'basis',basis,
    'status',case when saved.reviewed and saved.basis=basis then 'reviewed' when saved.reviewed then 'needs_review' else 'unreviewed' end,
    'reviewedAt',saved.reviewed_at,'updatedAt',saved.updated_at,'comparison',mealdeck_private.food_review_comparison(source,basis,reviewed));
end $$;

create or replace function public.mealdeck_ops_food_review_context(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare record jsonb; source jsonb; reviewed mealdeck_private.food_review_revisions%rowtype; coverage text;
begin
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,false);
  record:=public.mealdeck_ops_food_information(p_tenant,p_location,p_item);
  source:=mealdeck_private.food_review_source(p_tenant,p_item);
  select * into reviewed from mealdeck_private.food_review_revisions h where h.tenant_id=p_tenant and h.item_id=p_item and h.reviewed order by h.revision desc limit 1;
  coverage:=case when reviewed.item_id is null then 'none' when reviewed.source is null then 'legacy' else 'captured' end;
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,false);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'record',record,'currentSource',source,
    'reviewedSource',jsonb_build_object('revision',reviewed.revision,'coverage',coverage,'source',reviewed.source),
    'comparison',mealdeck_private.food_review_comparison(source,record->>'basis',reviewed));
end $$;

create or replace function public.mealdeck_ops_food_review_history(p_tenant uuid,p_location uuid,p_item uuid,p_before_revision bigint default null,p_limit integer default 20)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare rows jsonb; total bigint; has_more boolean;
begin
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,false);
  if p_limit is null or p_limit<1 or p_limit>50
    or (p_before_revision is not null and (p_before_revision<1 or p_before_revision>9007199254740991))
  then raise exception 'mealdeck_food_review_invalid' using errcode='22023'; end if;
  select count(*) into total from mealdeck_private.food_review_revisions where tenant_id=p_tenant and item_id=p_item;
  with page as (select * from mealdeck_private.food_review_revisions where tenant_id=p_tenant and item_id=p_item
    and (p_before_revision is null or revision<p_before_revision) order by revision desc limit p_limit+1),
  numbered as (select *,row_number() over(order by revision desc) n from page)
  select coalesce(jsonb_agg(jsonb_build_object('revision',revision,'origin',origin,'basis',basis,'document',document,
      'reviewed',reviewed,'attested',attested,'reviewedAt',reviewed_at,'recordedAt',recorded_at,'source',source)
      order by revision desc) filter(where n<=p_limit),'[]'::jsonb),coalesce(bool_or(n>p_limit),false) into rows,has_more from numbered;
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,false);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'itemId',p_item,'entries',rows,
    'historyCount',total,'historyLimit',p_limit,'historyTruncated',has_more,
    'nextBeforeRevision',case when has_more then (rows->(jsonb_array_length(rows)-1)->>'revision')::bigint else null end);
end $$;

create or replace function public.mealdeck_ops_save_food_information_checked(
  p_tenant uuid,p_location uuid,p_item uuid,p_expected_revision bigint,p_expected_basis text,
  p_document jsonb,p_reviewed boolean,p_attested boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare recipe uuid; ingredient uuid; source jsonb; saved jsonb;
begin
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,true);
  -- Matches the checked recipe writer's lock order. Ingredient edits never
  -- lock products/recipes, so SHARE source locks cannot introduce a reverse cycle.
  perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,true);
  select id into recipe from public.mealdeck_ops_recipes where tenant_id=p_tenant and menu_item_id=p_item for share;
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,true);
  for ingredient in select g.id from public.mealdeck_ops_ingredients g join public.mealdeck_ops_recipe_lines l
      on l.ingredient_id=g.id and l.tenant_id=g.tenant_id where l.tenant_id=p_tenant and l.recipe_id=recipe order by g.id loop
    perform 1 from public.mealdeck_ops_ingredients where tenant_id=p_tenant and id=ingredient for share;
  end loop;
  perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,true);
  source:=mealdeck_private.food_review_source(p_tenant,p_item);
  saved:=public.mealdeck_ops_save_food_information(p_tenant,p_location,p_item,p_expected_revision,p_expected_basis,p_document,p_reviewed,p_attested);
  insert into mealdeck_private.food_review_revisions
    (tenant_id,item_id,revision,origin,basis,document,reviewed,attested,reviewed_by,reviewed_at,recorded_by,recorded_at,location_id,source)
    select tenant_id,item_id,revision,'captured',basis,document,reviewed,p_attested,reviewed_by,reviewed_at,updated_by,clock_timestamp(),p_location,source
    from mealdeck_private.product_food_information where tenant_id=p_tenant and item_id=p_item;
  return saved;
end $$;

revoke all on function mealdeck_private.food_review_history_immutable() from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_review_assert_scope(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_review_source(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_review_comparison(jsonb,text,mealdeck_private.food_review_revisions) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_review_summary(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_food_review_context(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_food_review_history(uuid,uuid,uuid,bigint,integer) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_save_food_information_checked(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_food_review_context(uuid,uuid,uuid) to authenticated;
grant execute on function public.mealdeck_ops_food_review_history(uuid,uuid,uuid,bigint,integer) to authenticated;
grant execute on function public.mealdeck_ops_save_food_information_checked(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean) to authenticated;
-- Preserve the original validator, definition and audit contract. API clients
-- must reload after deployment and use the source-locking checked wrapper.
revoke all on function public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;

-- Reviewed additive operation, independent MealDeck only. Install before the
-- matching staff UI. Existing source catalogue and purchased snapshots remain.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.food_review_revisions') is null
    or to_regprocedure('mealdeck_private.menu_master_assert_write(uuid)') is null
    or to_regprocedure('mealdeck_private.food_review_assert_scope(uuid,uuid,uuid,boolean)') is null
    or to_regprocedure('public.mealdeck_public_menu_with_food_information()') is null
    or to_regprocedure('mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)') is null
    or to_regprocedure('mealdeck_private.included_drink_stock_available(uuid,uuid,uuid)') is null
    or to_regprocedure('mealdeck_private.price_checkout_lines_before_included_stock(uuid,uuid,jsonb)') is null
    or to_regprocedure('public.mealdeck_ops_set_station_route(uuid,uuid,uuid,uuid,boolean)') is null
    or to_regprocedure('public.mealdeck_ops_save_recipe_checked(uuid,uuid,uuid,integer,jsonb,numeric,integer,text,jsonb)') is null
  then raise exception 'mealdeck_publication_wrong_installation'; end if;
  if not exists(select 1 from pg_class c where c.oid='mealdeck_private.installation'::regclass and pg_has_role(current_user,c.relowner,'USAGE'))
    or not exists(select 1 from mealdeck_private.installation i join public.tenants t on t.id=i.business_id
      where i.singleton and i.profile='mealdeck-independent-v1' and t.slug='mealdeck' and t.legal_name='313 Brands Ltd' and t.currency='GBP')
  then raise exception 'mealdeck_publication_database_owner_required'; end if;
  if (select provolatile from pg_proc where oid='mealdeck_private.menu_master_assert_write(uuid)'::regprocedure)<>'v'
    or (select provolatile from pg_proc where oid='mealdeck_private.food_information_assert_scope(uuid,uuid,uuid,boolean)'::regprocedure)<>'v'
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_canonical_guard' and tgenabled in ('O','A') and tgfoid='mealdeck_private.ingredient_canonical_guard()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_ingredients'::regclass
      and tgname='mealdeck_ingredient_record_change' and tgenabled in ('O','A') and tgfoid='mealdeck_private.ingredient_record_change()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.mealdeck_ops_recipe_lines'::regclass
      and tgname='mealdeck_ingredient_reference_guard' and tgenabled in ('O','A') and tgfoid='mealdeck_private.ingredient_reference_guard()'::regprocedure)
    or not exists(select 1 from pg_trigger where tgrelid='public.menu_items'::regclass
      and tgname='mealdeck_food_information_product_changed' and tgenabled in ('O','A') and tgfoid='mealdeck_private.food_information_product_changed()'::regprocedure)
    or exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(name)
      where has_function_privilege(r.name,'public.mealdeck_ops_save_recipe(uuid,uuid,numeric,integer,text,jsonb)','EXECUTE')
        or has_function_privilege(r.name,'public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean)','EXECUTE')
        or has_function_privilege(r.name,'mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)','EXECUTE'))
  then raise exception 'mealdeck_publication_source_guards_required'; end if;
  if not exists(select 1 from pg_proc where oid='mealdeck_private.included_drink_stock_available(uuid,uuid,uuid)'::regprocedure
      and md5(prosrc)='07147a0bfd0e85e7b3e219dcd60127cc' and prosecdef and proconfig @> array['search_path=""'])
    or not exists(select 1 from pg_proc where oid='mealdeck_private.included_drink_stock_bindings(uuid)'::regprocedure
      and md5(prosrc)='24f016f9c04e02c1db294147e2af6a79' and prosecdef and proconfig @> array['search_path=""'])
  then raise exception 'mealdeck_publication_stock_guards_required'; end if;
end $guard$;

create table if not exists mealdeck_private.menu_simple_identities (
  tenant_id uuid not null, item_id uuid primary key, sku text not null unique,
  brand_id uuid not null, category_id uuid not null, brand_slug text not null, section_slug text not null,
  created_by uuid not null, created_at timestamptz not null default clock_timestamp(),
  unique(tenant_id,item_id), unique(tenant_id,sku),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  check(sku~'^md-simple-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
);
create table if not exists mealdeck_private.menu_publications (
  tenant_id uuid not null, location_id uuid not null, item_id uuid not null,
  revision bigint not null check(revision between 1 and 9007199254740991), member boolean not null,
  updated_by uuid not null, updated_at timestamptz not null,
  primary key(tenant_id,location_id,item_id),
  foreign key(tenant_id,item_id) references mealdeck_private.menu_simple_identities(tenant_id,item_id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id)
);
create table if not exists mealdeck_private.menu_publication_history (
  tenant_id uuid not null, location_id uuid not null, item_id uuid not null,
  revision bigint not null check(revision between 1 and 9007199254740991),
  action text not null check(action in ('publish','withdraw')), sku text not null,
  expected_basis text not null check(expected_basis~'^[a-f0-9]{32}$'),
  actor_id uuid not null, recorded_at timestamptz not null, preview jsonb, snapshot jsonb not null,
  primary key(tenant_id,location_id,item_id,revision),
  foreign key(tenant_id,location_id,item_id) references mealdeck_private.menu_publications(tenant_id,location_id,item_id),
  check(action<>'publish' or preview is not null)
);
create table if not exists mealdeck_private.menu_create_requests (
  tenant_id uuid not null, location_id uuid not null, actor_id uuid not null, request_id uuid not null,
  state text not null check(state in ('recorded','closed')), document jsonb, item_id uuid, recorded_at timestamptz not null,
  primary key(tenant_id,location_id,actor_id,request_id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  check((state='recorded' and document is not null and item_id is not null) or (state='closed' and document is null and item_id is null))
);
create table if not exists mealdeck_private.menu_publication_closed_attempts (
  tenant_id uuid not null, location_id uuid not null, item_id uuid not null, actor_id uuid not null,
  expected_revision bigint not null check(expected_revision between 0 and 9007199254740990),
  expected_basis text not null check(expected_basis~'^[a-f0-9]{32}$'),
  action text not null check(action in ('publish','withdraw')), closed_at timestamptz not null,
  primary key(tenant_id,location_id,item_id,actor_id,expected_revision,expected_basis,action),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id)
);
create table if not exists mealdeck_private.menu_publication_installation (
  singleton boolean primary key default true check(singleton), pricing_hash text not null, wrapper_hash text not null
);
alter table mealdeck_private.menu_simple_identities enable row level security;
alter table mealdeck_private.menu_publications enable row level security;
alter table mealdeck_private.menu_publication_history enable row level security;
alter table mealdeck_private.menu_create_requests enable row level security;
alter table mealdeck_private.menu_publication_closed_attempts enable row level security;
alter table mealdeck_private.menu_publication_installation enable row level security;
revoke all on mealdeck_private.menu_simple_identities,mealdeck_private.menu_publications,mealdeck_private.menu_publication_history,
  mealdeck_private.menu_create_requests,mealdeck_private.menu_publication_installation,mealdeck_private.menu_publication_closed_attempts from public,anon,authenticated,service_role;
create index if not exists mealdeck_active_publications on mealdeck_private.menu_publications(tenant_id,location_id,item_id) where member;

create or replace function mealdeck_private.menu_publication_immutable()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'mealdeck_publication_history_immutable' using errcode='55000'; end $$;
drop trigger if exists mealdeck_publication_immutable on mealdeck_private.menu_simple_identities;
create trigger mealdeck_publication_immutable before update or delete or truncate on mealdeck_private.menu_simple_identities for each statement execute function mealdeck_private.menu_publication_immutable();
drop trigger if exists mealdeck_publication_immutable on mealdeck_private.menu_publication_history;
create trigger mealdeck_publication_immutable before update or delete or truncate on mealdeck_private.menu_publication_history for each statement execute function mealdeck_private.menu_publication_immutable();
drop trigger if exists mealdeck_publication_immutable on mealdeck_private.menu_create_requests;
create trigger mealdeck_publication_immutable before update or delete or truncate on mealdeck_private.menu_create_requests for each statement execute function mealdeck_private.menu_publication_immutable();
drop trigger if exists mealdeck_publication_immutable on mealdeck_private.menu_publication_closed_attempts;
create trigger mealdeck_publication_immutable before update or delete or truncate on mealdeck_private.menu_publication_closed_attempts for each statement execute function mealdeck_private.menu_publication_immutable();

create or replace function mealdeck_private.simple_menu_section(p_brand text,p_section text)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(case p_brand
    when 'tavo-chicken' then p_section=any(array['burgers','fried-chicken-wings','fried-chicken-tenders','grilled-chicken-wings','kids-meals','sides','cans-drinks','desserts'])
    when 'moktl' then p_section=any(array['mocktail-lounge','desserts'])
    when 'loadd' then p_section=any(array['loaded-fries','loaded-mac-cheese','full-house','sides','cans-drinks','desserts'])
    when 'skorch-burgers' then p_section=any(array['beef-smash-deck','kids-meal','sides','cans-drinks','desserts'])
    when 'souvano' then p_section=any(array['stir-fry-donner','heatwave','lamb-chops','desserts'])
    else false end,false)
$$;

create or replace function mealdeck_private.menu_publication_assert_scope(p_tenant uuid,p_location uuid,p_item uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
begin
  if p_write then perform mealdeck_private.menu_master_assert_write(p_tenant); end if;
  if p_item is not null then
    perform mealdeck_private.food_review_assert_scope(p_tenant,p_location,p_item,p_write);
  elsif not p_write then raise exception 'mealdeck_publication_forbidden' using errcode='42501'; end if;
  if not exists(select 1 from public.tenant_locations l where l.id=p_location and l.tenant_id=p_tenant and l.active)
    or not mealdeck_ops_private.can(p_tenant,p_location,'menu.read')
  then raise exception 'mealdeck_publication_forbidden' using errcode='42501'; end if;
end $$;

-- Availability and kitchen routes retain their existing local permission.
-- Global product creation/publication continues to require global menu.write.
create or replace function mealdeck_private.menu_publication_assert_kitchen_write(p_tenant uuid,p_location uuid,p_item uuid)
returns void language plpgsql volatile security definer set search_path='' as $$
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,false);
  if not mealdeck_ops_private.can(p_tenant,p_location,'menu.write')
  then raise exception 'mealdeck_publication_forbidden' using errcode='42501'; end if;
end $$;

-- Private source snapshot for preview hashing. It contains no supplier notes or
-- food evidence. All independently editable public fields are bound exactly.
create or replace function mealdeck_private.menu_publication_snapshot(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('tenantId',p_tenant,'locationId',p_location,
    'closedGeneration',(select count(*) from mealdeck_private.menu_publication_closed_attempts a where a.tenant_id=p_tenant and a.location_id=p_location and a.item_id=p_item),
    'product',jsonb_build_object('itemId',i.id,'brandId',i.brand_id,'categoryId',i.category_id,'sku',i.sku,
      'name',i.name,'description',i.description,'pricePence',i.price_pence,'active',i.active),
    'brand',jsonb_build_object('id',b.id,'slug',b.slug,'name',b.name,'active',b.active),
    'category',jsonb_build_object('id',c.id,'brandId',c.brand_id,'slug',c.slug,'name',c.name,'active',c.active),
    'rule',(select jsonb_build_object('visible',r.visible,'override',r.price_override_pence,'updatedAt',r.updated_at)
      from public.menu_item_channel_rules r where r.tenant_id=p_tenant and r.location_id=p_location and r.menu_item_id=p_item and r.channel_key='mealdeck'),
    'stations',coalesce((select jsonb_agg(jsonb_build_object('stationId',s.id,'name',s.name,'active',s.active,
      'routed',exists(select 1 from public.menu_item_station_routes r where r.tenant_id=p_tenant and r.location_id=p_location and r.item_id=p_item and r.station_id=s.id)) order by s.id)
      from public.kitchen_stations s where s.tenant_id=p_tenant and s.location_id=p_location),'[]'::jsonb),
    'modifiers',coalesce((select jsonb_agg(g.group_id order by g.group_id) from public.menu_item_modifier_groups g where g.tenant_id=p_tenant and g.item_id=p_item),'[]'::jsonb),
    'food',jsonb_build_object('revision',coalesce(f.revision,0),'basis',mealdeck_private.food_information_basis(p_tenant,p_item),
      'savedBasis',f.basis,'reviewed',coalesce(f.reviewed,false),'reviewedAt',f.reviewed_at),
    'identity',(select to_jsonb(s)-array['created_by','created_at'] from mealdeck_private.menu_simple_identities s where s.tenant_id=p_tenant and s.item_id=p_item),
    'publication',(select jsonb_build_object('revision',p.revision,'member',p.member) from mealdeck_private.menu_publications p where p.tenant_id=p_tenant and p.location_id=p_location and p.item_id=p_item))
  from public.menu_items i left join public.tenant_brands b on b.tenant_id=i.tenant_id and b.id=i.brand_id
    left join public.menu_categories c on c.tenant_id=i.tenant_id and c.id=i.category_id
    left join mealdeck_private.product_food_information f on f.tenant_id=i.tenant_id and f.item_id=i.id
  where i.tenant_id=p_tenant and i.id=p_item
$$;

create or replace function mealdeck_private.menu_publication_context(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare s jsonb; blockers text[]:='{}'; identity jsonb; pub jsonb; food jsonb; preview jsonb; public_food jsonb;
  classification text; brand text; section text; selected_sku text; member boolean; rev bigint; active_count integer; food_status text;
begin
  s:=mealdeck_private.menu_publication_snapshot(p_tenant,p_location,p_item);
  if s is null then raise exception 'mealdeck_publication_not_found' using errcode='22023'; end if;
  identity:=s->'identity'; pub:=s->'publication'; food:=s->'food';
  classification:=case when identity<>'null'::jsonb and nullif(s#>>'{product,sku}','') is not null then 'simple' when nullif(s#>>'{product,sku}','') is null then 'internal' else 'legacy' end;
  brand:=s#>>'{brand,slug}'; section:=s#>>'{category,slug}';
  rev:=coalesce((pub->>'revision')::bigint,0); member:=coalesce((pub->>'member')::boolean,false);
  selected_sku:=case when classification in ('simple','internal') then identity->>'sku' end;
  food_status:=case when food->'reviewed'='true'::jsonb then case when food->>'basis'=food->>'savedBasis' then 'reviewed' else 'needs_review' end else 'unreviewed' end;
  select count(*)::integer into active_count from mealdeck_private.menu_publications p where p.tenant_id=p_tenant and p.location_id=p_location and p.member;
  if active_count>100 then raise exception 'mealdeck_publication_capacity_invalid'; end if;
  if classification='legacy' then blockers:=array_append(blockers,'source_catalogue'); end if;
  if classification='internal' and identity='null'::jsonb then blockers:=array_append(blockers,'identity_not_prepared'); end if;
  if (selected_sku is null and classification<>'internal') or (selected_sku is not null and selected_sku!~'^md-simple-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
    or (classification='simple' and (selected_sku is distinct from s#>>'{product,sku}' or (select count(*) from public.menu_items i where i.tenant_id=p_tenant and i.sku=selected_sku)<>1))
  then blockers:=array_append(blockers,'unsupported_identity'); end if;
  if not mealdeck_private.simple_menu_section(brand,section) or s#>>'{category,brandId}' is distinct from s#>>'{product,brandId}'
  then blockers:=array_append(blockers,'unsupported_section'); end if;
  if identity<>'null'::jsonb and (identity->>'brand_id' is distinct from s#>>'{product,brandId}' or identity->>'category_id' is distinct from s#>>'{product,categoryId}'
    or identity->>'brand_slug' is distinct from brand or identity->>'section_slug' is distinct from section)
  then blockers:=array_append(blockers,'structural_change'); end if;
  if jsonb_array_length(s->'modifiers')>0 then blockers:=array_append(blockers,'modifier_links'); end if;
  if s#>'{product,active}' is distinct from 'true'::jsonb then blockers:=array_append(blockers,'inactive_product'); end if;
  if s#>'{brand,active}' is distinct from 'true'::jsonb then blockers:=array_append(blockers,'inactive_brand'); end if;
  if s#>'{category,active}' is distinct from 'true'::jsonb then blockers:=array_append(blockers,'inactive_category'); end if;
  if s#>'{rule,visible}' is distinct from 'true'::jsonb then blockers:=array_append(blockers,'hidden'); end if;
  if not exists(select 1 from jsonb_array_elements(s->'stations') v where v->'routed'='true'::jsonb and v->'active'='true'::jsonb)
  then blockers:=array_append(blockers,'no_active_route'); end if;
  if food_status='unreviewed' then blockers:=array_append(blockers,'food_unreviewed'); elsif food_status='needs_review' then blockers:=array_append(blockers,'food_stale'); end if;
  if not member and active_count>=100 then blockers:=array_append(blockers,'publication_limit'); end if;
  if classification<>'legacy' and not(blockers && array['identity_not_prepared','unsupported_identity','unsupported_section','structural_change','modifier_links','food_unreviewed','food_stale']) then
    select jsonb_build_object('status','reviewed','serving',f.document->'serving','ingredients',f.document->'ingredients',
      'contains',f.document->'contains','mayContain',f.document->'mayContain','crossContact',f.document->'crossContact','reviewedAt',f.reviewed_at)
      into public_food from mealdeck_private.product_food_information f where f.tenant_id=p_tenant and f.item_id=p_item;
    preview:=jsonb_build_object('sku',selected_sku,'categoryName',s#>>'{category,name}','name',s#>>'{product,name}',
      'description',s#>'{product,description}','pricePence',coalesce(s#>'{rule,override}',s#>'{product,pricePence}'),
      'options','{}'::jsonb,'replacementPricePence',null,'foodInformation',public_food,
      'publication',jsonb_build_object('version',1,'kind','simple','brandId',brand,'sectionId',section,'revision',case when member then rev else rev+1 end));
    -- JSON null is not SQL NULL for an unset kitchen override.
    if preview->'pricePence'='null'::jsonb then preview:=jsonb_set(preview,'{pricePence}',s#>'{product,pricePence}'); end if;
  end if;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'item',jsonb_build_object('item_id',p_item,'brand_id',s#>'{product,brandId}','brand_name',s#>'{brand,name}',
      'category_name',coalesce(s#>>'{category,name}',''),'item_name',s#>>'{product,name}','description',s#>'{product,description}',
      'price_pence',s#>'{product,pricePence}','active',s#>'{product,active}','visible',coalesce((s#>>'{rule,visible}')::boolean,false),
      'location_price_pence',coalesce((s#>>'{rule,override}')::integer,(s#>>'{product,pricePence}')::integer),
      'allergens',(select to_jsonb(i.allergens) from public.menu_items i where i.id=p_item and i.tenant_id=p_tenant)),
    'classification',classification,'basis',md5(s::text),
    'publication',jsonb_build_object('sku',case when classification='simple' then selected_sku end,'revision',rev,'member',member,
      'eligible',member and cardinality(blockers)=0,'brandId',case when mealdeck_private.simple_menu_section(brand,section) then brand end,
      'sectionId',case when mealdeck_private.simple_menu_section(brand,section) then section end),
    'food',jsonb_build_object('status',food_status,'revision',food->'revision','basis',food->'basis'),
    'stations',s->'stations','blockers',to_jsonb(blockers),'preview',preview,'activePublicationCount',active_count,'publicationLimit',100);
end $$;

create or replace function public.mealdeck_ops_menu_publication_context(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result jsonb;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,false);
  result:=mealdeck_private.menu_publication_context(p_tenant,p_location,p_item);
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,false);
  return result;
end $$;

create or replace function public.mealdeck_ops_menu_publication_targets(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare targets jsonb;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  select coalesce(jsonb_agg(jsonb_build_object('brandId',b.id,'brandSlug',b.slug,'brandName',b.name,
    'categoryId',c.id,'sectionId',c.slug,'categoryName',c.name) order by b.slug,c.sort_order,c.id),'[]'::jsonb) into targets
    from public.tenant_brands b join public.menu_categories c on c.tenant_id=b.tenant_id and c.brand_id=b.id
    where b.tenant_id=p_tenant and b.active and c.active and mealdeck_private.simple_menu_section(b.slug,c.slug);
  if jsonb_array_length(targets)>100 then raise exception 'mealdeck_publication_targets_invalid'; end if;
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'targets',targets);
end $$;

-- Every writer uses the canonical product first. Recipe writers already take
-- that row before recipe/ingredient locks; ingredient writers never lock back.
create or replace function mealdeck_private.menu_publication_lock_sources(p_tenant uuid,p_location uuid,p_item uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
declare source_recipe uuid; source_ingredient uuid;
begin
  if p_write then
    perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
    perform 1 from mealdeck_private.menu_publications where tenant_id=p_tenant and location_id=p_location and item_id=p_item for update;
  else
    perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for share;
    perform 1 from mealdeck_private.menu_publications where tenant_id=p_tenant and location_id=p_location and item_id=p_item for share;
  end if;
  select id into source_recipe from public.mealdeck_ops_recipes where tenant_id=p_tenant and menu_item_id=p_item for share;
  for source_ingredient in select ingredient_id from public.mealdeck_ops_recipe_lines where tenant_id=p_tenant and recipe_id=source_recipe order by ingredient_id loop
    perform 1 from public.mealdeck_ops_ingredients where tenant_id=p_tenant and id=source_ingredient for share;
  end loop;
  perform 1 from public.menu_items i join public.tenant_brands b on b.tenant_id=i.tenant_id and b.id=i.brand_id
    join public.menu_categories c on c.tenant_id=i.tenant_id and c.id=i.category_id where i.tenant_id=p_tenant and i.id=p_item for share of b,c;
  perform 1 from public.menu_item_channel_rules where tenant_id=p_tenant and location_id=p_location and menu_item_id=p_item and channel_key='mealdeck' for share;
  perform 1 from public.kitchen_stations where tenant_id=p_tenant and location_id=p_location order by id for share;
  perform 1 from public.menu_item_station_routes where tenant_id=p_tenant and location_id=p_location and item_id=p_item order by station_id for share;
end $$;

-- A reserved SKU can only be assigned to its immutable registered identity.
create or replace function mealdeck_private.menu_simple_sku_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare identity mealdeck_private.menu_simple_identities%rowtype;
begin
  select * into identity from mealdeck_private.menu_simple_identities where item_id=new.id;
  if identity.item_id is not null and ((new.sku is distinct from identity.sku and
      (new.sku is not null or exists(select 1 from mealdeck_private.menu_publications where item_id=new.id))) or new.tenant_id is distinct from identity.tenant_id)
    or (lower(coalesce(new.sku,'')) like 'md-simple-%' and (identity.item_id is null or new.sku is distinct from identity.sku))
  then raise exception 'mealdeck_publication_identity_immutable' using errcode='22023'; end if;
  return new;
end $$;
drop trigger if exists mealdeck_simple_sku_guard on public.menu_items;
create trigger mealdeck_simple_sku_guard before insert or update of sku,tenant_id on public.menu_items for each row execute function mealdeck_private.menu_simple_sku_guard();

-- Child-link inserts must serialize with the parent's source check too. This
-- protects owner/import structural changes; no new API mutation is granted.
create or replace function mealdeck_private.menu_simple_modifier_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare selected_item uuid;
begin
  for selected_item in select distinct x from unnest(array[case when tg_op<>'INSERT' then old.item_id end,case when tg_op<>'DELETE' then new.item_id end]) x where x is not null order by x loop
    perform 1 from public.menu_items where id=selected_item for update;
  end loop;
  if tg_op='DELETE' then return old; else return new; end if;
end $$;
drop trigger if exists mealdeck_simple_modifier_guard on public.menu_item_modifier_groups;
create trigger mealdeck_simple_modifier_guard before insert or update or delete on public.menu_item_modifier_groups for each row execute function mealdeck_private.menu_simple_modifier_guard();

create or replace function mealdeck_private.menu_publication_receipt(p_saved mealdeck_private.menu_publication_history)
returns jsonb language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('version',1,'tenantId',p_saved.tenant_id,'locationId',p_saved.location_id,'itemId',p_saved.item_id,
    'action',p_saved.action,'revision',p_saved.revision,'sku',p_saved.sku,'expectedBasis',p_saved.expected_basis,'recordedAt',p_saved.recorded_at)
$$;

create or replace function public.mealdeck_ops_menu_publication_change(p_tenant uuid,p_location uuid,p_item uuid,p_expected_revision bigint,p_expected_basis text,p_action text)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare context jsonb; snapshot jsonb; saved mealdeck_private.menu_publication_history%rowtype; identity mealdeck_private.menu_simple_identities%rowtype; at_time timestamptz;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  if p_expected_revision is null or p_expected_revision not between 0 and 9007199254740990 or p_expected_basis is null or p_expected_basis!~'^[a-f0-9]{32}$' or p_action is null or p_action not in ('publish','withdraw')
  then raise exception 'mealdeck_publication_invalid_input' using errcode='22023'; end if;
  -- The location membership budget is serialized after the canonical parent;
  -- nobody obtains this budget lock and then another product's write lock.
  perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-publication:'||p_tenant::text||':'||p_location::text,0));
  perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,p_item,true);
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  select * into saved from mealdeck_private.menu_publication_history where tenant_id=p_tenant and location_id=p_location and item_id=p_item and revision=p_expected_revision+1;
  if found and saved.expected_basis=p_expected_basis and saved.action=p_action and saved.actor_id=auth.uid()
  then return mealdeck_private.menu_publication_receipt(saved); end if;
  if exists(select 1 from mealdeck_private.menu_publication_closed_attempts a where a.tenant_id=p_tenant and a.location_id=p_location and a.item_id=p_item
    and a.actor_id=auth.uid() and a.expected_revision=p_expected_revision and a.expected_basis=p_expected_basis and a.action=p_action)
  then raise exception 'mealdeck_publication_request_closed' using errcode='22023'; end if;
  context:=mealdeck_private.menu_publication_context(p_tenant,p_location,p_item);
  if context->>'basis'<>p_expected_basis or (context#>>'{publication,revision}')::bigint<>p_expected_revision
  then raise exception 'mealdeck_publication_conflict' using errcode='40001'; end if;
  if p_action='publish' then
    if context#>'{publication,member}'='true'::jsonb or jsonb_array_length(context->'blockers')<>0 or context->'preview'='null'::jsonb
    then raise exception 'mealdeck_publication_not_ready' using errcode='22023'; end if;
  elsif context#>'{publication,member}' is distinct from 'true'::jsonb then
    raise exception 'mealdeck_publication_not_member' using errcode='22023';
  end if;
  snapshot:=mealdeck_private.menu_publication_snapshot(p_tenant,p_location,p_item);
  select * into identity from mealdeck_private.menu_simple_identities where tenant_id=p_tenant and item_id=p_item;
  if identity.item_id is null then raise exception 'mealdeck_publication_identity_invalid'; end if;
  if context->>'classification'='internal' then
    update public.menu_items set sku=identity.sku where tenant_id=p_tenant and id=p_item;
  end if;
  at_time:=clock_timestamp();
  insert into mealdeck_private.menu_publications(tenant_id,location_id,item_id,revision,member,updated_by,updated_at)
    values(p_tenant,p_location,p_item,p_expected_revision+1,p_action='publish',auth.uid(),at_time)
    on conflict(tenant_id,location_id,item_id) do update set revision=excluded.revision,member=excluded.member,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  insert into mealdeck_private.menu_publication_history(tenant_id,location_id,item_id,revision,action,sku,expected_basis,actor_id,recorded_at,preview,snapshot)
    values(p_tenant,p_location,p_item,p_expected_revision+1,p_action,identity.sku,p_expected_basis,auth.uid(),at_time,
      case when context->'preview'='null'::jsonb then null else context->'preview' end,snapshot) returning * into saved;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.publication.'||p_action,'menu_item',p_item,context->'publication',mealdeck_private.menu_publication_receipt(saved));
  return mealdeck_private.menu_publication_receipt(saved);
end $$;

-- Close an original uncertain action under the same parent lock. A committed
-- receipt always wins; otherwise a delayed copy cannot resurrect even if all
-- visible source values are later restored. The monotonic private close count
-- changes the next preview token without altering membership or its revision.
create or replace function public.mealdeck_ops_menu_publication_close(p_tenant uuid,p_location uuid,p_item uuid,p_expected_revision bigint,p_expected_basis text,p_action text)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' set timezone='UTC' as $$
declare saved mealdeck_private.menu_publication_history%rowtype; closed_at timestamptz; inserted_count integer;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  if p_expected_revision is null or p_expected_revision not between 0 and 9007199254740990 or p_expected_basis is null or p_expected_basis!~'^[a-f0-9]{32}$'
    or p_action is null or p_action not in ('publish','withdraw')
  then raise exception 'mealdeck_publication_invalid_input' using errcode='22023'; end if;
  perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  select * into saved from mealdeck_private.menu_publication_history where tenant_id=p_tenant and location_id=p_location and item_id=p_item and revision=p_expected_revision+1;
  if found and saved.expected_basis=p_expected_basis and saved.action=p_action and saved.actor_id=auth.uid() then
    return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'itemId',p_item,'actorId',auth.uid(),'action',p_action,
      'expectedRevision',p_expected_revision,'expectedBasis',p_expected_basis,'status','recorded','receipt',mealdeck_private.menu_publication_receipt(saved),'closedAt',null);
  end if;
  insert into mealdeck_private.menu_publication_closed_attempts(tenant_id,location_id,item_id,actor_id,expected_revision,expected_basis,action,closed_at)
    values(p_tenant,p_location,p_item,auth.uid(),p_expected_revision,p_expected_basis,p_action,clock_timestamp()) on conflict do nothing;
  get diagnostics inserted_count=row_count;
  select a.closed_at into closed_at from mealdeck_private.menu_publication_closed_attempts a where a.tenant_id=p_tenant and a.location_id=p_location and a.item_id=p_item
    and a.actor_id=auth.uid() and a.expected_revision=p_expected_revision and a.expected_basis=p_expected_basis and a.action=p_action;
  if inserted_count=1 then
    insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
      values(p_tenant,p_location,auth.uid(),'menu.publication.close','menu_item',p_item,
        jsonb_build_object('action',p_action,'expectedRevision',p_expected_revision,'expectedBasis',p_expected_basis,'closedAt',closed_at));
  end if;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'itemId',p_item,'actorId',auth.uid(),'action',p_action,
    'expectedRevision',p_expected_revision,'expectedBasis',p_expected_basis,'status','closed','receipt',null,'closedAt',closed_at);
end $$;

create or replace function public.mealdeck_ops_menu_publication_history(p_tenant uuid,p_location uuid,p_item uuid,p_before_revision bigint default null,p_limit integer default 20)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare entries jsonb; total bigint; remaining bigint; last_revision bigint;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,false);
  if p_limit is null or p_limit not between 1 and 50 or (p_before_revision is not null and p_before_revision not between 1 and 9007199254740991)
    or (p_before_revision is not null and not exists(select 1 from mealdeck_private.menu_publication_history where tenant_id=p_tenant and location_id=p_location and item_id=p_item and revision=p_before_revision))
  then raise exception 'mealdeck_publication_history_invalid' using errcode='22023'; end if;
  with history as materialized (select * from mealdeck_private.menu_publication_history where tenant_id=p_tenant and location_id=p_location and item_id=p_item),
    page as (select * from history where p_before_revision is null or revision<p_before_revision order by revision desc limit p_limit)
  select (select count(*) from history),(select count(*) from history where p_before_revision is null or revision<p_before_revision),
    coalesce(jsonb_agg(jsonb_build_object('revision',h.revision,'action',h.action,'sku',h.sku,'recordedAt',h.recorded_at,
      'actorId',h.actor_id,'expectedBasis',h.expected_basis,'preview',h.preview) order by h.revision desc),'[]'::jsonb),min(h.revision)
    into total,remaining,entries,last_revision from page h;
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,false);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'itemId',p_item,'entries',entries,
    'historyCount',total,'historyLimit',p_limit,'historyTruncated',remaining>p_limit,'nextBeforeRevision',case when remaining>p_limit then last_revision end);
end $$;

create or replace function mealdeck_private.menu_create_receipt(p_tenant uuid,p_location uuid,p_actor uuid,p_request uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'actorId',p_actor,'requestId',p_request,
    'status',coalesce(r.state,'unrecorded'),'receipt',case when r.state='recorded' then jsonb_build_object('itemId',r.item_id,'document',r.document,'recordedAt',r.recorded_at) end)
  from (select 1) base left join mealdeck_private.menu_create_requests r on r.tenant_id=p_tenant and r.location_id=p_location and r.actor_id=p_actor and r.request_id=p_request
$$;

create or replace function public.mealdeck_ops_menu_create_request(p_tenant uuid,p_location uuid,p_request uuid,p_close boolean default false)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare inserted_count integer;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  if p_request is null or p_close is null then raise exception 'mealdeck_publication_invalid_input' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-create:'||p_tenant::text||':'||p_location::text||':'||auth.uid()::text||':'||p_request::text,0));
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  if p_close then
    insert into mealdeck_private.menu_create_requests(tenant_id,location_id,actor_id,request_id,state,recorded_at)
      values(p_tenant,p_location,auth.uid(),p_request,'closed',clock_timestamp()) on conflict do nothing;
    get diagnostics inserted_count=row_count;
    if inserted_count=1 then
      insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
        values(p_tenant,p_location,auth.uid(),'menu.create.close','menu_create_request',p_request,jsonb_build_object('requestId',p_request,'status','closed'));
    end if;
  end if;
  return mealdeck_private.menu_create_receipt(p_tenant,p_location,auth.uid(),p_request);
end $$;

create or replace function public.mealdeck_ops_menu_create_checked(p_tenant uuid,p_location uuid,p_request uuid,p_document jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare previous mealdeck_private.menu_create_requests%rowtype; created_item uuid; selected_brand uuid; selected_category uuid;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  if p_request is null or jsonb_typeof(p_document) is distinct from 'object' or not(p_document ?& array['brandId','categoryId','name','description','pricePence'])
    or p_document-array['brandId','categoryId','name','description','pricePence']<>'{}'::jsonb
    or jsonb_typeof(p_document->'brandId') is distinct from 'string' or jsonb_typeof(p_document->'categoryId') is distinct from 'string'
    or coalesce(p_document->>'brandId','')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or coalesce(p_document->>'categoryId','')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(p_document->'name') is distinct from 'string' or length(p_document->>'name') not between 1 and 140
    or trim(p_document->>'name') is distinct from p_document->>'name' or length(trim(p_document->>'name'))=0
    or jsonb_typeof(p_document->'description') not in ('string','null') or length(p_document->>'description')>2000
    or jsonb_typeof(p_document->'pricePence') is distinct from 'number'
  then raise exception 'mealdeck_publication_invalid_create' using errcode='22023'; end if;
  if (p_document->>'pricePence')::numeric not between 0 and 1000000 or trunc((p_document->>'pricePence')::numeric)<>(p_document->>'pricePence')::numeric
  then raise exception 'mealdeck_publication_invalid_create' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-create:'||p_tenant::text||':'||p_location::text||':'||auth.uid()::text||':'||p_request::text,0));
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  select * into previous from mealdeck_private.menu_create_requests where tenant_id=p_tenant and location_id=p_location and actor_id=auth.uid() and request_id=p_request;
  if found then
    if previous.state='closed' then raise exception 'mealdeck_publication_create_closed' using errcode='22023'; end if;
    if previous.document is distinct from p_document then raise exception 'mealdeck_publication_create_conflict' using errcode='40001'; end if;
    return mealdeck_private.menu_create_receipt(p_tenant,p_location,auth.uid(),p_request);
  end if;
  selected_brand:=(p_document->>'brandId')::uuid; selected_category:=(p_document->>'categoryId')::uuid;
  perform 1 from public.tenant_brands b join public.menu_categories c on c.tenant_id=b.tenant_id and c.brand_id=b.id
    where b.tenant_id=p_tenant and b.id=selected_brand and c.id=selected_category and b.active and c.active and mealdeck_private.simple_menu_section(b.slug,c.slug) for share of b,c;
  if not found then raise exception 'mealdeck_publication_invalid_target' using errcode='22023'; end if;
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,null,true);
  insert into public.menu_items(tenant_id,brand_id,category_id,name,description,price_pence,active)
    values(p_tenant,selected_brand,selected_category,p_document->>'name',p_document->>'description',(p_document->>'pricePence')::integer,false) returning id into created_item;
  insert into mealdeck_private.menu_simple_identities(tenant_id,item_id,sku,brand_id,category_id,brand_slug,section_slug,created_by)
    select p_tenant,created_item,'md-simple-'||gen_random_uuid()::text,selected_brand,selected_category,b.slug,c.slug,auth.uid()
      from public.tenant_brands b join public.menu_categories c on c.tenant_id=b.tenant_id and c.brand_id=b.id
      where b.id=selected_brand and c.id=selected_category;
  insert into mealdeck_private.menu_create_requests(tenant_id,location_id,actor_id,request_id,state,document,item_id,recorded_at)
    values(p_tenant,p_location,auth.uid(),p_request,'recorded',p_document,created_item,clock_timestamp());
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.create.checked','menu_item',created_item,jsonb_build_object('requestId',p_request,'document',p_document));
  return mealdeck_private.menu_create_receipt(p_tenant,p_location,auth.uid(),p_request);
end $$;

create or replace function public.mealdeck_ops_menu_prepare_publication(p_tenant uuid,p_location uuid,p_item uuid,p_expected_basis text)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare context jsonb; snapshot jsonb;
begin
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,p_item,true);
  perform mealdeck_private.menu_publication_assert_scope(p_tenant,p_location,p_item,true);
  context:=mealdeck_private.menu_publication_context(p_tenant,p_location,p_item);
  if p_expected_basis is null or p_expected_basis is distinct from context->>'basis' then raise exception 'mealdeck_publication_conflict' using errcode='40001'; end if;
  if context->>'classification'<>'internal' or context#>>'{publication,brandId}' is null
    or not(context->'blockers' ? 'identity_not_prepared') then raise exception 'mealdeck_publication_invalid_target' using errcode='22023'; end if;
  snapshot:=mealdeck_private.menu_publication_snapshot(p_tenant,p_location,p_item);
  insert into mealdeck_private.menu_simple_identities(tenant_id,item_id,sku,brand_id,category_id,brand_slug,section_slug,created_by)
    values(p_tenant,p_item,'md-simple-'||gen_random_uuid()::text,(snapshot#>>'{product,brandId}')::uuid,(snapshot#>>'{product,categoryId}')::uuid,
      context#>>'{publication,brandId}',context#>>'{publication,sectionId}',auth.uid());
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.publication.prepare','menu_item',p_item,jsonb_build_object('expectedBasis',p_expected_basis));
  return public.mealdeck_ops_menu_publication_context(p_tenant,p_location,p_item);
end $$;

create or replace function public.mealdeck_ops_menu_visibility_checked(p_tenant uuid,p_location uuid,p_item uuid,p_expected_basis text,p_visible boolean)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare context jsonb;
begin
  perform mealdeck_private.menu_publication_assert_kitchen_write(p_tenant,p_location,p_item);
  perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,p_item,true);
  perform mealdeck_private.menu_publication_assert_kitchen_write(p_tenant,p_location,p_item);
  context:=mealdeck_private.menu_publication_context(p_tenant,p_location,p_item);
  if p_expected_basis is null or p_expected_basis is distinct from context->>'basis' then raise exception 'mealdeck_publication_conflict' using errcode='40001'; end if;
  perform public.mealdeck_ops_set_menu_visibility(p_tenant,p_location,p_item,p_visible);
  return public.mealdeck_ops_menu_publication_context(p_tenant,p_location,p_item);
end $$;
create or replace function public.mealdeck_ops_menu_route_checked(p_tenant uuid,p_location uuid,p_item uuid,p_expected_basis text,p_station uuid,p_enabled boolean)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare context jsonb;
begin
  perform mealdeck_private.menu_publication_assert_kitchen_write(p_tenant,p_location,p_item);
  perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,p_item,true);
  perform mealdeck_private.menu_publication_assert_kitchen_write(p_tenant,p_location,p_item);
  context:=mealdeck_private.menu_publication_context(p_tenant,p_location,p_item);
  if p_expected_basis is null or p_expected_basis is distinct from context->>'basis' then raise exception 'mealdeck_publication_conflict' using errcode='40001'; end if;
  perform public.mealdeck_ops_set_station_route(p_tenant,p_location,p_item,p_station,p_enabled);
  return public.mealdeck_ops_menu_publication_context(p_tenant,p_location,p_item);
end $$;

create or replace function public.mealdeck_public_menu_with_publications()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare base jsonb; tenant uuid; location uuid; extras jsonb; membership_count integer;
begin
  base:=public.mealdeck_public_menu_with_food_information();
  select i.business_id,l.id into tenant,location from mealdeck_private.installation i
    join public.tenants t on t.id=i.business_id join public.tenant_locations l on l.tenant_id=i.business_id
    where i.singleton and i.profile='mealdeck-independent-v1' and t.slug='mealdeck' and t.legal_name='313 Brands Ltd' and t.currency='GBP'
      and t.active and l.active and l.slug='shared-kitchen';
  if tenant is null or location is null or to_regnamespace('dishbee_private') is not null or base->'available' is distinct from 'true'::jsonb
  then raise exception 'mealdeck_publication_public_unavailable'; end if;
  select count(*)::integer into membership_count from mealdeck_private.menu_publications where tenant_id=tenant and location_id=location and member;
  if membership_count>100 then raise exception 'mealdeck_publication_capacity_invalid'; end if;
  select coalesce(jsonb_agg(row.context->'preview' order by row.item_id),'[]'::jsonb) into extras from (
    select p.item_id,mealdeck_private.menu_publication_context(tenant,location,p.item_id) context
      from mealdeck_private.menu_publications p where p.tenant_id=tenant and p.location_id=location and p.member
  ) row where row.context#>'{publication,eligible}'='true'::jsonb;
  if jsonb_array_length(base->'items')+jsonb_array_length(extras)>256 then raise exception 'mealdeck_publication_capacity_invalid'; end if;
  return jsonb_set(base,'{items}',(base->'items')||extras);
end $$;

create or replace function public.mealdeck_checkout_simple_products(p_tenant uuid,p_location uuid,p_skus text[])
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare selected_sku text; product uuid; context jsonb; products jsonb:='[]'::jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation i join public.tenant_locations l on l.tenant_id=i.business_id
      where i.singleton and i.profile='mealdeck-independent-v1' and i.business_id=p_tenant and l.id=p_location and l.active and l.slug='shared-kitchen')
  then raise exception 'mealdeck_publication_registry_forbidden' using errcode='42501'; end if;
  if p_skus is null or cardinality(p_skus) not between 1 and 100 or (select count(distinct x) from unnest(p_skus) x)<>cardinality(p_skus)
    or exists(select 1 from unnest(p_skus) x where x is null or x!~'^md-simple-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
  then raise exception 'mealdeck_publication_registry_invalid' using errcode='22023'; end if;
  for selected_sku in select x from unnest(p_skus) x order by x loop
    select item_id into product from mealdeck_private.menu_simple_identities where tenant_id=p_tenant and sku=selected_sku;
    if product is null then raise exception 'mealdeck_checkout_item_unavailable'; end if;
    perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,product,false);
    context:=mealdeck_private.menu_publication_context(p_tenant,p_location,product);
    if context#>'{publication,eligible}' is distinct from 'true'::jsonb then raise exception 'mealdeck_checkout_item_unavailable'; end if;
    products:=products||jsonb_build_array(jsonb_build_object('sku',selected_sku,'brandId',context#>>'{publication,brandId}',
      'sectionId',context#>>'{publication,sectionId}','revision',context#>'{publication,revision}'));
  end loop;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'products',products);
end $$;

-- Copy the exact installed chain, retaining the public validator's OID. On a
-- rerun both the preserved implementation and our wrapper must be unchanged.
do $preserve$ declare definition text; installed mealdeck_private.menu_publication_installation%rowtype; source_hash text;
begin
  select * into installed from mealdeck_private.menu_publication_installation where singleton;
  select md5(prosrc) into source_hash from pg_proc where oid='mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)'::regprocedure
    and prosecdef and not proretset and prorettype='jsonb'::regtype and proconfig=array['search_path=""']::text[];
  if source_hash is null then raise exception 'mealdeck_publication_pricing_guard_required'; end if;
  if installed.singleton then
    if source_hash<>installed.wrapper_hash or not exists(select 1 from pg_proc where oid=to_regprocedure('mealdeck_private.price_checkout_lines_before_simple_publication(uuid,uuid,jsonb)') and md5(prosrc)=installed.pricing_hash)
    then raise exception 'mealdeck_publication_unreviewed_pricing'; end if;
  else
    if to_regprocedure('mealdeck_private.price_checkout_lines_before_simple_publication(uuid,uuid,jsonb)') is not null
    then raise exception 'mealdeck_publication_incomplete_installation'; end if;
    if source_hash not in ('c867416a25499f372e6bce2c93468831','0b9d405201e774c3ff371334b38dc02e')
    then raise exception 'mealdeck_publication_unreviewed_pricing'; end if;
    definition:=pg_get_functiondef('mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)'::regprocedure);
    execute replace(definition,'FUNCTION mealdeck_private.price_checkout_lines(','FUNCTION mealdeck_private.price_checkout_lines_before_simple_publication(');
    insert into mealdeck_private.menu_publication_installation(singleton,pricing_hash,wrapper_hash) values(true,source_hash,source_hash);
  end if;
end $preserve$;
revoke all on function mealdeck_private.price_checkout_lines_before_simple_publication(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create or replace function mealdeck_private.price_checkout_lines(p_tenant uuid,p_location uuid,p_selection jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare row jsonb; selected_sku text; product uuid; context jsonb;
begin
  if jsonb_typeof(p_selection) is distinct from 'array' or jsonb_array_length(p_selection) not between 1 and 180 then raise exception 'mealdeck_checkout_invalid_selection'; end if;
  for row in select value from jsonb_array_elements(p_selection) loop
    if jsonb_typeof(row) is distinct from 'object' or jsonb_typeof(row->'modifiers') is distinct from 'array' then raise exception 'mealdeck_checkout_invalid_selection'; end if;
    if lower(coalesce(row->>'sku','')) like 'md-simple-%' and
      (row->>'sku'!~'^md-simple-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or jsonb_array_length(row->'modifiers')<>0
        or row->>'parentLineId' is not null or row->>'attachment' is not null)
    then raise exception 'mealdeck_checkout_invalid_selection'; end if;
    if exists(select 1 from jsonb_array_elements(row->'modifiers') m where lower(coalesce(m->>'targetSku','')) like 'md-simple-%')
    then raise exception 'mealdeck_checkout_invalid_modifier'; end if;
  end loop;
  for selected_sku in select distinct x->>'sku' from jsonb_array_elements(p_selection) x where lower(coalesce(x->>'sku','')) like 'md-simple-%' order by 1 loop
    select item_id into product from mealdeck_private.menu_simple_identities where tenant_id=p_tenant and sku=selected_sku;
    if product is null then raise exception 'mealdeck_checkout_item_unavailable'; end if;
    perform mealdeck_private.menu_publication_lock_sources(p_tenant,p_location,product,false);
    context:=mealdeck_private.menu_publication_context(p_tenant,p_location,product);
    if context#>'{publication,eligible}' is distinct from 'true'::jsonb then raise exception 'mealdeck_checkout_item_unavailable'; end if;
  end loop;
  return mealdeck_private.price_checkout_lines_before_simple_publication(p_tenant,p_location,p_selection);
end $$;
revoke all on function mealdeck_private.price_checkout_lines(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
update mealdeck_private.menu_publication_installation set wrapper_hash=(select md5(prosrc) from pg_proc where oid='mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)'::regprocedure) where singleton;

-- Migrate all current staff callers atomically. Preserve old implementations
-- for the checked definers, but stale clients must reload rather than bypass.
revoke all on function public.mealdeck_ops_create_menu_item(uuid,uuid,uuid,text,text,integer),
  public.mealdeck_ops_set_menu_visibility(uuid,uuid,uuid,boolean),
  public.mealdeck_ops_set_station_route(uuid,uuid,uuid,uuid,boolean),
  public.mealdeck_ops_update_menu_item(uuid,uuid,text,text,integer,boolean) from public,anon,authenticated,service_role;
do $acl$ declare routine record;
begin
  for routine in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='mealdeck_private' and p.proname in ('simple_menu_section','menu_publication_immutable','menu_publication_assert_scope','menu_publication_assert_kitchen_write','menu_publication_snapshot','menu_publication_context','menu_publication_lock_sources','menu_simple_sku_guard','menu_simple_modifier_guard','menu_publication_receipt','menu_create_receipt'))
      or (n.nspname='public' and p.proname in ('mealdeck_ops_menu_publication_context','mealdeck_ops_menu_publication_targets','mealdeck_ops_menu_publication_change','mealdeck_ops_menu_publication_close','mealdeck_ops_menu_publication_history','mealdeck_ops_menu_create_request','mealdeck_ops_menu_create_checked','mealdeck_ops_menu_prepare_publication','mealdeck_ops_menu_visibility_checked','mealdeck_ops_menu_route_checked','mealdeck_public_menu_with_publications','mealdeck_checkout_simple_products'))
  loop execute format('revoke all on function %s from public,anon,authenticated,service_role',routine.signature); end loop;
end $acl$;
grant execute on function public.mealdeck_ops_menu_publication_context(uuid,uuid,uuid),public.mealdeck_ops_menu_publication_targets(uuid,uuid),
  public.mealdeck_ops_menu_publication_change(uuid,uuid,uuid,bigint,text,text),public.mealdeck_ops_menu_publication_history(uuid,uuid,uuid,bigint,integer),
  public.mealdeck_ops_menu_publication_close(uuid,uuid,uuid,bigint,text,text),
  public.mealdeck_ops_menu_create_request(uuid,uuid,uuid,boolean),public.mealdeck_ops_menu_create_checked(uuid,uuid,uuid,jsonb),
  public.mealdeck_ops_menu_prepare_publication(uuid,uuid,uuid,text),
  public.mealdeck_ops_menu_visibility_checked(uuid,uuid,uuid,text,boolean),public.mealdeck_ops_menu_route_checked(uuid,uuid,uuid,text,uuid,boolean) to authenticated;
grant execute on function public.mealdeck_public_menu_with_publications() to anon,authenticated;
grant execute on function public.mealdeck_checkout_simple_products(uuid,uuid,text[]) to service_role;
notify pgrst,'reload schema';
commit;

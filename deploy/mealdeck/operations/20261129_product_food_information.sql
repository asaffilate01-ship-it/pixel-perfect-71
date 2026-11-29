-- Reviewed manual operation for the independent MealDeck database only.
-- Adds explicit staff-reviewed BASE-DISH information. No declaration is seeded,
-- inferred from a recipe, or substituted for modifier/meal/allergy assessment.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.mealdeck_ops_recipes') is null
    or to_regprocedure('public.mealdeck_public_menu()') is null
    or to_regprocedure('mealdeck_ops_private.can(uuid,uuid,text)') is null
  then raise exception 'mealdeck_food_information_wrong_installation'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_food_information_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.product_food_information (
  tenant_id uuid not null,
  item_id uuid primary key,
  revision bigint not null check(revision>0),
  product_version bigint not null default 0 check(product_version>=0),
  basis text not null check(basis~'^[a-f0-9]{32}$'),
  document jsonb not null check(jsonb_typeof(document)='object'),
  reviewed boolean not null default false,
  reviewed_by uuid,
  reviewed_at timestamptz,
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  foreign key(tenant_id,item_id) references public.menu_items(tenant_id,id),
  check(reviewed=(reviewed_by is not null and reviewed_at is not null))
);
alter table mealdeck_private.product_food_information enable row level security;
revoke all on mealdeck_private.product_food_information from public,anon,authenticated,service_role;

-- The fingerprint observes the canonical recipe and its CURRENT ingredients.
-- Changing a recipe, ingredient, dish name or description invalidates publication
-- until a person reviews it again. Costs/stock/prices are not food declarations.
create or replace function mealdeck_private.food_information_basis(p_tenant uuid,p_item uuid)
returns text language sql stable security definer set search_path='' as $$
  select md5(jsonb_build_object('name',i.name,'description',i.description,
    'productVersion',coalesce((select f.product_version from mealdeck_private.product_food_information f
      where f.tenant_id=p_tenant and f.item_id=p_item),0),'recipe',(
    select jsonb_build_object('version',r.version,'updatedAt',r.updated_at,'yield',r.yield_units,'prep',r.prep_minutes,
      'instructions',r.instructions,'ingredients',coalesce((
        select jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'unit',g.base_unit,
          'allergens',g.allergens,'active',g.active,'updatedAt',g.updated_at,'quantity',l.quantity,'waste',l.waste_pct)
          order by g.id)
        from public.mealdeck_ops_recipe_lines l
        join public.mealdeck_ops_ingredients g on g.id=l.ingredient_id and g.tenant_id=l.tenant_id
        where l.recipe_id=r.id and l.tenant_id=p_tenant),'[]'::jsonb))
    from public.mealdeck_ops_recipes r where r.tenant_id=p_tenant and r.menu_item_id=p_item
  ))::text) from public.menu_items i where i.tenant_id=p_tenant and i.id=p_item
$$;

-- Once a declaration exists, editing then restoring the original menu text
-- must not silently revive its approval. Price/stock-only edits are excluded.
create or replace function mealdeck_private.food_information_product_changed()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update mealdeck_private.product_food_information set product_version=product_version+1
    where tenant_id=new.tenant_id and item_id=new.id;
  return new;
end $$;
drop trigger if exists mealdeck_food_information_product_changed on public.menu_items;
create trigger mealdeck_food_information_product_changed
after update of name,description,allergens,dietary on public.menu_items for each row
when(old.name is distinct from new.name or old.description is distinct from new.description
  or old.allergens is distinct from new.allergens or old.dietary is distinct from new.dietary)
execute function mealdeck_private.food_information_product_changed();

create or replace function mealdeck_private.food_information_assert_scope(p_tenant uuid,p_location uuid,p_item uuid,p_write boolean)
-- Each invocation must see authority committed while a save waited for its
-- product lock, rather than retaining the calling statement's first snapshot.
returns void language plpgsql volatile security definer set search_path='' as $$
declare enrolled boolean; aal text;
begin
  if auth.uid() is null or not exists(select 1 from auth.users u where u.id=auth.uid()
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not mealdeck_ops_private.can(p_tenant,p_location,'menu.read')
    or not exists(select 1 from public.tenant_locations where id=p_location and tenant_id=p_tenant and active)
    or not exists(select 1 from public.menu_items i where i.tenant_id=p_tenant and i.id=p_item
      and (mealdeck_ops_private.can(p_tenant,null,'menu.read')
        or exists(select 1 from public.menu_item_station_routes r
          where r.tenant_id=p_tenant and r.location_id=p_location and r.item_id=i.id)
        or exists(select 1 from public.menu_item_channel_rules r
          where r.tenant_id=p_tenant and r.location_id=p_location and r.menu_item_id=i.id and r.channel_key='mealdeck')))
    or (p_write and not mealdeck_ops_private.can(p_tenant,null,'menu.write'))
  then raise exception 'mealdeck_food_information_forbidden' using errcode='42501'; end if;
  select exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified') into enrolled;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if enrolled and aal<>'aal2'
  then raise exception 'mealdeck_food_information_mfa_required' using errcode='42501'; end if;
end $$;

create or replace function public.mealdeck_ops_food_information(p_tenant uuid,p_location uuid,p_item uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare saved mealdeck_private.product_food_information%rowtype; basis text; name text;
begin
  perform mealdeck_private.food_information_assert_scope(p_tenant,p_location,p_item,false);
  select * into saved from mealdeck_private.product_food_information where tenant_id=p_tenant and item_id=p_item;
  select i.name into name from public.menu_items i where i.tenant_id=p_tenant and i.id=p_item;
  basis:=mealdeck_private.food_information_basis(p_tenant,p_item);
  return jsonb_build_object('itemId',p_item,'itemName',name,'revision',coalesce(saved.revision,0),
    'basis',basis,'status',case when saved.reviewed and saved.basis=basis then 'reviewed'
      when saved.reviewed then 'needs_review' else 'unreviewed' end,
    'document',coalesce(saved.document,jsonb_build_object('serving','','ingredients','',
      'contains','[]'::jsonb,'mayContain','[]'::jsonb,'crossContact','','evidence','')),
    'reviewedAt',saved.reviewed_at,'updatedAt',saved.updated_at);
end $$;

create or replace function public.mealdeck_ops_save_food_information(
  p_tenant uuid,p_location uuid,p_item uuid,p_expected_revision bigint,p_expected_basis text,
  p_document jsonb,p_reviewed boolean,p_attested boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare before_record mealdeck_private.product_food_information%rowtype; basis text; value text; field text;
  allowed constant text[]:=array['celery','gluten_cereals','crustaceans','eggs','fish','lupin','milk',
    'molluscs','mustard','peanuts','sesame','soya','sulphites','tree_nuts'];
begin
  perform mealdeck_private.food_information_assert_scope(p_tenant,p_location,p_item,true);
  if p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=9007199254740991
    or p_expected_basis is null or p_expected_basis!~'^[a-f0-9]{32}$'
    or p_reviewed is null or p_attested is null or (p_reviewed and not p_attested)
    or jsonb_typeof(p_document) is distinct from 'object'
    or not(p_document ?& array['serving','ingredients','contains','mayContain','crossContact','evidence'])
    or p_document-array['serving','ingredients','contains','mayContain','crossContact','evidence']<>'{}'::jsonb
  then raise exception 'mealdeck_food_information_invalid' using errcode='22023'; end if;
  foreach field in array array['serving','ingredients','crossContact','evidence'] loop
    value:=p_document->>field;
    if jsonb_typeof(p_document->field) is distinct from 'string'
      or length(value)>(case field when 'serving' then 160 when 'ingredients' then 3000 when 'crossContact' then 1200 else 1500 end)
      or exists(select 1 from generate_series(1,length(value)) n
        cross join (values(0,8),(11,12),(14,31),(127,159),(173,173),(1536,1541),(1564,1564),(1757,1757),
          (1807,1807),(2192,2193),(2274,2274),(6158,6158),(8203,8207),(8232,8238),(8288,8292),
          (8294,8303),(65279,65279),(65529,65531),(69821,69821),(69837,69837),(78896,78911),
          (113824,113827),(119155,119162),(917505,917505),(917536,917631)) banned(lo,hi)
        where ascii(substr(value,n,1)) between banned.lo and banned.hi)
    then raise exception 'mealdeck_food_information_invalid' using errcode='22023'; end if;
  end loop;
  foreach field in array array['contains','mayContain'] loop
    if jsonb_typeof(p_document->field) is distinct from 'array'
    then raise exception 'mealdeck_food_information_invalid' using errcode='22023'; end if;
    if jsonb_array_length(p_document->field)>14
      or exists(select 1 from jsonb_array_elements(p_document->field) a
        where jsonb_typeof(a) is distinct from 'string' or not((a#>>'{}')=any(allowed)))
      or (select count(distinct a) from jsonb_array_elements_text(p_document->field) a)<>jsonb_array_length(p_document->field)
    then raise exception 'mealdeck_food_information_invalid' using errcode='22023'; end if;
  end loop;
  if exists(select 1 from jsonb_array_elements_text(p_document->'contains') a
      join jsonb_array_elements_text(p_document->'mayContain') b on a=b)
    or (p_reviewed and (length(btrim(p_document->>'ingredients'))=0
      or length(btrim(p_document->>'crossContact'))=0 or length(btrim(p_document->>'evidence'))<10))
  then raise exception 'mealdeck_food_information_invalid' using errcode='22023'; end if;

  -- Lock the canonical parent even for the first draft, so concurrent first
  -- saves cannot both claim revision zero. Never overwrite a newer review.
  perform 1 from public.menu_items where tenant_id=p_tenant and id=p_item for update;
  perform mealdeck_private.food_information_assert_scope(p_tenant,p_location,p_item,true);
  select * into before_record from mealdeck_private.product_food_information where tenant_id=p_tenant and item_id=p_item for update;
  basis:=mealdeck_private.food_information_basis(p_tenant,p_item);
  if coalesce(before_record.revision,0)<>p_expected_revision or basis is distinct from p_expected_basis
  then raise exception 'mealdeck_food_information_conflict' using errcode='40001'; end if;
  insert into mealdeck_private.product_food_information as current
    (tenant_id,item_id,revision,basis,document,reviewed,reviewed_by,reviewed_at,updated_by,updated_at)
    values(p_tenant,p_item,p_expected_revision+1,basis,p_document,p_reviewed,
      case when p_reviewed then auth.uid() end,case when p_reviewed then now() end,auth.uid(),now())
    on conflict(item_id) do update set revision=excluded.revision,basis=excluded.basis,
      document=excluded.document,reviewed=excluded.reviewed,reviewed_by=excluded.reviewed_by,
      reviewed_at=excluded.reviewed_at,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  insert into public.mealdeck_ops_audit_log
    (tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.food_information.save','menu_item',p_item,
      case when before_record.item_id is null then null else to_jsonb(before_record) end,
      jsonb_build_object('revision',p_expected_revision+1,'basis',basis,'document',p_document,
        'reviewed',p_reviewed,'attested',p_attested,'reviewedBy',case when p_reviewed then auth.uid() end));
  return public.mealdeck_ops_food_information(p_tenant,p_location,p_item);
end $$;

-- Keep the existing public catalogue function and its full authority intact.
-- Only current, publicly listed SKUs gain reviewed BASE-DISH information.
create or replace function public.mealdeck_public_menu_with_food_information()
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare menu jsonb; tenant uuid; items jsonb;
begin
  menu:=public.mealdeck_public_menu();
  select business_id into tenant from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1';
  if tenant is null or to_regnamespace('dishbee_private') is not null
    or jsonb_typeof(menu->'items') is distinct from 'array' or menu->'available' is distinct from 'true'::jsonb
  then raise exception 'mealdeck_food_information_public_unavailable'; end if;
  select coalesce(jsonb_agg(entry.value || jsonb_build_object('foodInformation',
    case when saved.reviewed and saved.basis=mealdeck_private.food_information_basis(tenant,item.id)
      then jsonb_build_object('status','reviewed','serving',saved.document->'serving',
        'ingredients',saved.document->'ingredients','contains',saved.document->'contains',
        'mayContain',saved.document->'mayContain','crossContact',saved.document->'crossContact','reviewedAt',saved.reviewed_at)
      else jsonb_build_object('status','unreviewed') end) order by entry.ordinality),'[]'::jsonb)
    into items from jsonb_array_elements(menu->'items') with ordinality entry(value,ordinality)
    left join public.menu_items item on item.tenant_id=tenant and item.sku=entry.value->>'sku'
      and (select count(*) from public.menu_items duplicate where duplicate.tenant_id=tenant and duplicate.sku=item.sku)=1
    left join mealdeck_private.product_food_information saved on saved.item_id=item.id and saved.tenant_id=tenant;
  return jsonb_set(menu,'{items}',items);
end $$;

revoke all on function mealdeck_private.food_information_basis(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_information_product_changed() from public,anon,authenticated,service_role;
revoke all on function mealdeck_private.food_information_assert_scope(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_food_information(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean) from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_public_menu_with_food_information() from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_food_information(uuid,uuid,uuid) to authenticated;
grant execute on function public.mealdeck_ops_save_food_information(uuid,uuid,uuid,bigint,text,jsonb,boolean,boolean) to authenticated;
grant execute on function public.mealdeck_public_menu_with_food_information() to anon,authenticated;
notify pgrst,'reload schema';
commit;

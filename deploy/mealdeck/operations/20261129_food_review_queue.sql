-- Reviewed additive read operation for the independently verified MealDeck DB.
-- Requires the food review history/source operation. No product, declaration,
-- public catalogue, order, payment or supplier evidence is changed or published.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
  then raise exception 'mealdeck_food_queue_database_owner_required'; end if;
  if to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.menu_items') is null
    or to_regclass('public.menu_item_station_routes') is null
    or to_regclass('public.menu_item_channel_rules') is null
    or to_regprocedure('mealdeck_ops_private.can(uuid,uuid,text)') is null
  then raise exception 'mealdeck_food_queue_wrong_installation'; end if;
  if not exists(select 1 from pg_class c where c.oid='mealdeck_private.installation'::regclass
      and pg_has_role(current_user,c.relowner,'USAGE'))
  then raise exception 'mealdeck_food_queue_database_owner_required'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_food_queue_wrong_installation'; end if;
  if to_regprocedure('mealdeck_private.food_review_summary(uuid,uuid)') is null
  then raise exception 'mealdeck_food_queue_history_required'; end if;
end $guard$;

-- Volatile so the second check sees a permission/Auth/MFA change committed
-- while a read waited on a relation lock. No per-product authority RPC loop.
create or replace function mealdeck_private.food_review_queue_assert_scope(p_tenant uuid,p_location uuid)
returns void language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or actor is null
    or not exists(select 1 from auth.users u where u.id=actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=clock_timestamp()))
    or not mealdeck_ops_private.can(p_tenant,p_location,'menu.read')
    or not exists(select 1 from public.tenant_locations l where l.tenant_id=p_tenant and l.id=p_location and l.active)
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
  then raise exception 'mealdeck_food_queue_forbidden' using errcode='42501'; end if;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=actor and status='verified') and aal<>'aal2'
  then raise exception 'mealdeck_food_queue_mfa_required' using errcode='42501'; end if;
end $$;
revoke all on function mealdeck_private.food_review_queue_assert_scope(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.mealdeck_ops_food_review_queue(
  p_tenant uuid,p_location uuid,p_state text default 'all',p_search text default '',
  p_brand uuid default null,p_cursor jsonb default null,p_limit integer default 25
) returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare result jsonb; key text; after_id uuid; global_read boolean; current_global_read boolean;
  visible_key text; current_visible_key text;
begin
  perform mealdeck_private.food_review_queue_assert_scope(p_tenant,p_location);
  if p_state is null or p_state not in ('all','empty','draft','stale','reviewed')
    or p_search is null or length(p_search)>100 or p_limit is null or p_limit<1 or p_limit>50
    or exists(select 1 from generate_series(1,length(p_search)) n
      cross join (values(0,31),(127,159),(173,173),(1536,1541),(1564,1564),(1757,1757),
        (1807,1807),(2192,2193),(2274,2274),(6158,6158),(8203,8207),(8232,8238),(8288,8292),
        (8294,8303),(65279,65279),(65529,65531),(69821,69821),(69837,69837),(78896,78911),
        (113824,113827),(119155,119162),(917505,917505),(917536,917631)) banned(lo,hi)
      where ascii(substr(p_search,n,1)) between banned.lo and banned.hi)
  then raise exception 'mealdeck_food_queue_invalid' using errcode='22023'; end if;
  -- A query key is scope/filter binding, not a secret capability or a data
  -- snapshot. Every page rechecks authority and recomputes current counts.
  key:=md5(jsonb_build_object('tenant',p_tenant,'location',p_location,'actor',auth.uid(),
    'state',p_state,'search',p_search,'brand',p_brand,'limit',p_limit)::text);
  if p_cursor is not null then
    if jsonb_typeof(p_cursor) is distinct from 'object'
      or not(p_cursor ?& array['afterId','queryKey'])
      or p_cursor-array['afterId','queryKey']<>'{}'::jsonb
      or jsonb_typeof(p_cursor->'afterId') is distinct from 'string'
      or jsonb_typeof(p_cursor->'queryKey') is distinct from 'string'
      or p_cursor->>'afterId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or p_cursor->>'queryKey' is distinct from key
    then raise exception 'mealdeck_food_queue_cursor_mismatch' using errcode='22023'; end if;
    after_id:=(p_cursor->>'afterId')::uuid;
  end if;
  global_read:=mealdeck_ops_private.can(p_tenant,null,'menu.read');

  -- Materialize only authorized products before calculating their source
  -- comparison. Counts include the complete current scope, not a capped menu
  -- list. Existing tenant/product and routing keys support the scoped joins.
  with visible as materialized (
    select i.id,i.name,i.brand_id,b.name::text as brand_name,c.name::text as category_name,
      i.active,coalesce(rule.visible,true) as kitchen_visible,
      exists(select 1 from public.menu_item_station_routes route
        where route.tenant_id=p_tenant and route.location_id=p_location and route.item_id=i.id) as kitchen_route
    from public.menu_items i
    left join public.tenant_brands b on b.tenant_id=i.tenant_id and b.id=i.brand_id
    left join public.menu_categories c on c.tenant_id=i.tenant_id and c.id=i.category_id
    left join public.menu_item_channel_rules rule on rule.tenant_id=p_tenant and rule.location_id=p_location
      and rule.menu_item_id=i.id and rule.channel_key='mealdeck'
    where i.tenant_id=p_tenant and (global_read
      or exists(select 1 from public.menu_item_station_routes route
        where route.tenant_id=p_tenant and route.location_id=p_location and route.item_id=i.id)
      or rule.menu_item_id is not null)
  ), summaries as materialized (
    select v.*,mealdeck_private.food_review_summary(p_tenant,v.id) as review from visible v
  ), classified as materialized (
    select s.*,case when (review->>'revision')::bigint=0 then 'empty'
      when review->>'status'='unreviewed' then 'draft'
      when review->>'status'='needs_review' then 'stale'
      when review->>'status'='reviewed' then 'reviewed' else null end as state
    from summaries s
  ), matching as materialized (
    select * from classified v where (p_state='all' or v.state=p_state)
      and (p_brand is null or v.brand_id=p_brand)
      and (p_search='' or strpos(lower(v.name),lower(p_search))>0
        or strpos(lower(coalesce(v.brand_name,'')),lower(p_search))>0
        or strpos(lower(coalesce(v.category_name,'')),lower(p_search))>0)
  ), candidates as materialized (
    select * from matching where after_id is null or id>after_id order by id limit p_limit+1
  ), page as materialized (
    select * from candidates order by id limit p_limit
  ), brands as materialized (
    select distinct brand_id,brand_name from visible where brand_id is not null and brand_name is not null
  ), brand_page as (
    select * from brands order by brand_name collate "C",brand_id limit 100
  ) select jsonb_build_object(
    'version',1,'tenantId',p_tenant,'locationId',p_location,'actorId',auth.uid(),
    'checkedAt',clock_timestamp(),'filters',jsonb_build_object('state',p_state,'search',p_search,'brandId',p_brand),
    'cursor',p_cursor,'limit',p_limit,'queryKey',key,
    'counts',jsonb_build_object('total',(select count(*) from classified),
      'empty',(select count(*) from classified where state='empty'),
      'draft',(select count(*) from classified where state='draft'),
      'stale',(select count(*) from classified where state='stale'),
      'reviewed',(select count(*) from classified where state='reviewed')),
    'matchingCount',(select count(*) from matching),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'itemId',id,'itemName',name,'brandId',brand_id,'brandName',brand_name,'categoryName',category_name,
      'state',state,'revision',review->'revision','basis',review->'basis',
      'reviewedAt',review->'reviewedAt','updatedAt',review->'updatedAt',
      'productActive',active,'kitchenVisible',kitchen_visible,'hasKitchenRoute',kitchen_route,
      'comparison',jsonb_build_object('coverage',review->'comparison'->'coverage',
        'changed',review->'comparison'->'changed','reasons',review->'comparison'->'reasons')) order by id) from page),'[]'::jsonb),
    'nextCursor',case when (select count(*) from candidates)>p_limit
      then jsonb_build_object('afterId',(select id from page order by id desc limit 1),'queryKey',key) else null end,
    'brandOptions',coalesce((select jsonb_agg(jsonb_build_object('brandId',brand_id,'brandName',brand_name)
      order by brand_name collate "C",brand_id) from brand_page),'[]'::jsonb),
    'brandCount',(select count(*) from brands),'brandsTruncated',(select count(*)>100 from brands)
  ),(select md5(coalesce(string_agg(id::text,',' order by id),'')) from visible)
  into result,visible_key;
  if (result->'counts'->>'total')::bigint is distinct from
    (result->'counts'->>'empty')::bigint+(result->'counts'->>'draft')::bigint+
    (result->'counts'->>'stale')::bigint+(result->'counts'->>'reviewed')::bigint
  then raise exception 'mealdeck_food_queue_source_unavailable' using errcode='22023'; end if;
  perform mealdeck_private.food_review_queue_assert_scope(p_tenant,p_location);
  -- Counts and brand options also disclose visibility. A downgrade from global
  -- to local read, or a removed route/rule while this query waited, must not
  -- return data from the earlier wider scope. This fingerprint is private and
  -- checks access only; source values and totals remain current per-read data.
  with authority as materialized (
    select mealdeck_ops_private.can(p_tenant,null,'menu.read') as global_allowed
  ), current_visible as materialized (
    select i.id from public.menu_items i cross join authority a where i.tenant_id=p_tenant
      and (a.global_allowed
        or exists(select 1 from public.menu_item_station_routes route
          where route.tenant_id=p_tenant and route.location_id=p_location and route.item_id=i.id)
        or exists(select 1 from public.menu_item_channel_rules rule
          where rule.tenant_id=p_tenant and rule.location_id=p_location and rule.menu_item_id=i.id and rule.channel_key='mealdeck'))
  ) select (select global_allowed from authority),
    (select md5(coalesce(string_agg(id::text,',' order by id),'')) from current_visible)
    into current_global_read,current_visible_key;
  if global_read is distinct from current_global_read or visible_key is distinct from current_visible_key
  then raise exception 'mealdeck_food_queue_scope_changed' using errcode='42501'; end if;
  return result;
end $$;

revoke all on function public.mealdeck_ops_food_review_queue(uuid,uuid,text,text,uuid,jsonb,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_food_review_queue(uuid,uuid,text,text,uuid,jsonb,integer) to authenticated;
notify pgrst,'reload schema';
commit;

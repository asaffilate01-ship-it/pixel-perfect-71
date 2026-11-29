-- Atomic reviewed menu master edits for the independent MealDeck database.
-- This additive operation publishes no item, changes no existing function,
-- and never installs against Dishbee or another application's database.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regprocedure('mealdeck_ops_private.can(uuid,uuid,text)') is null
    or to_regprocedure('public.mealdeck_ops_update_menu_item(uuid,uuid,text,text,integer,boolean)') is null
  then raise exception 'mealdeck_menu_master_wrong_installation'; end if;
  if current_user in ('anon','authenticated','service_role','authenticator')
    or not exists(select 1 from pg_class c
      where c.oid='mealdeck_private.installation'::regclass
        and pg_has_role(current_user,c.relowner,'USAGE'))
  then raise exception 'mealdeck_menu_master_database_owner_required'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_menu_master_wrong_installation'; end if;
end $guard$;

-- The helper is deliberately VOLATILE: the second check must read current
-- authorization after a concurrent editor's row lock has been released.
create or replace function mealdeck_private.menu_master_assert_write(p_tenant uuid)
returns void language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or actor is null
    or not exists(select 1 from auth.users u where u.id=actor
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp()))
    or not mealdeck_ops_private.can(p_tenant,null,'menu.write')
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or to_regnamespace('dishbee_private') is not null
  then raise exception 'mealdeck_ops_menu_master_forbidden' using errcode='42501'; end if;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=actor and status='verified')
    and aal<>'aal2'
  then raise exception 'mealdeck_ops_menu_master_mfa_required' using errcode='42501'; end if;
end $$;
revoke all on function mealdeck_private.menu_master_assert_write(uuid)
  from public,anon,authenticated,service_role;

create or replace function public.mealdeck_ops_update_menu_item_checked(
  p_tenant uuid,p_item uuid,p_name text,p_description text,
  p_price_pence integer,p_active boolean,p_expected jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare previous public.menu_items%rowtype; saved public.menu_items%rowtype;
  expected_actual jsonb;
begin
  perform mealdeck_private.menu_master_assert_write(p_tenant);
  if jsonb_typeof(p_expected) is distinct from 'object'
  then raise exception 'mealdeck_ops_menu_item_expected_invalid' using errcode='22023'; end if;
  if not(p_expected ?& array['name','description','price_pence','active'])
    or p_expected-array['name','description','price_pence','active']<>'{}'::jsonb
    or jsonb_typeof(p_expected->'name') is distinct from 'string'
    or jsonb_typeof(p_expected->'description') not in ('string','null')
    or jsonb_typeof(p_expected->'price_pence') is distinct from 'number'
    or jsonb_typeof(p_expected->'active') is distinct from 'boolean'
  then raise exception 'mealdeck_ops_menu_item_expected_invalid' using errcode='22023'; end if;
  -- Keep numeric conversion after type validation so malformed JSON never leaks
  -- a cast error in place of the reviewed-input contract.
  if length(p_expected->>'name') not between 1 and 200
    or length(p_expected->>'description')>2000
    or (p_expected->>'price_pence')::numeric not between 0 and 1000000
    or trunc((p_expected->>'price_pence')::numeric)<>(p_expected->>'price_pence')::numeric
  then raise exception 'mealdeck_ops_menu_item_expected_invalid' using errcode='22023'; end if;

  select * into previous from public.menu_items
    where id=p_item and tenant_id=p_tenant for update;
  if not found then raise exception 'mealdeck_ops_menu_item_not_found'; end if;
  perform mealdeck_private.menu_master_assert_write(p_tenant);
  expected_actual:=jsonb_build_object('name',previous.name,'description',previous.description,
    'price_pence',previous.price_pence,'active',previous.active);
  if expected_actual is distinct from p_expected
  then raise exception 'mealdeck_ops_menu_item_conflict' using errcode='40001'; end if;

  -- The locked row cannot change between comparison and the original validated
  -- write. Preserve activation/routing checks and the existing menu.update audit.
  if public.mealdeck_ops_update_menu_item(p_tenant,p_item,p_name,p_description,p_price_pence,p_active)
      is distinct from true
  then raise exception 'mealdeck_ops_menu_item_not_found'; end if;
  select * into saved from public.menu_items where id=p_item and tenant_id=p_tenant;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'itemId',saved.id,
    'saved',jsonb_build_object('name',saved.name,'description',saved.description,
      'price_pence',saved.price_pence,'active',saved.active));
end $$;

revoke all on function public.mealdeck_ops_update_menu_item_checked(uuid,uuid,text,text,integer,boolean,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_update_menu_item_checked(uuid,uuid,text,text,integer,boolean,jsonb)
  to authenticated;
notify pgrst, 'reload schema';
commit;

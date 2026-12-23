-- Apply before the web release. Preserve the installed binder and its grants.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
set local check_function_bodies=on;
do $guard$
begin
  if to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.local_driver_quotes') is null
    or to_regprocedure('public.mealdeck_bind_local_delivery_quote(uuid,uuid,uuid,uuid,text,text,jsonb,integer)') is null
  then raise exception 'mealdeck_delivery_dedicated_backend_required'; end if;
  if current_user in ('anon','authenticated','service_role') or not exists(
    select 1 from pg_class c
    where c.oid='mealdeck_private.installation'::regclass
      and pg_has_role(current_user,c.relowner,'USAGE')
  ) or not exists(
    select 1 from mealdeck_private.installation i
    where i.singleton and i.profile='mealdeck-independent-v1' and i.business_id is not null
  ) then raise exception 'mealdeck_delivery_database_owner_required'; end if;
end $guard$;

alter table mealdeck_private.local_driver_quotes
  drop constraint if exists local_driver_quotes_distance_metres_check;
alter table mealdeck_private.local_driver_quotes
  add constraint local_driver_quotes_distance_metres_check
  check (distance_metres between 0 and 4828);


do $upgrade$
declare
 definition text := pg_get_functiondef('public.mealdeck_bind_local_delivery_quote(uuid,uuid,uuid,uuid,text,text,jsonb,integer)'::regprocedure);
begin
 if position('p_distance_metres not between 0 and 4000' in definition)=0
 or position('q.total_pence<1500' in definition)=0 then
   raise exception 'Check current MealDeck delivery binder before upgrade';
 end if;
 execute replace(replace(definition,'p_distance_metres not between 0 and 4000','p_distance_metres not between 0 and 4828'),'q.total_pence<1500','q.total_pence<3000');
end $upgrade$;
do $guards$
declare f regprocedure; definition text;
begin
 foreach f in array array[
  'public.mealdeck_local_delivery_quote_for_actor(uuid,uuid,text)'::regprocedure,
  'mealdeck_private.register_local_driver_order()'::regprocedure
 ] loop
  definition := pg_get_functiondef(f);
  if position('q.total_pence<1500' in definition)=0 then raise exception 'Unexpected delivery gate %',f; end if;
  execute replace(definition,'q.total_pence<1500','q.total_pence<3000');
 end loop;
end $guards$;
commit;

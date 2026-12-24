-- Check-only: verifies 0016_counter_sessions and 0017_service_brief. No schema or data changes.
-- Any failure rolls back the whole run, including 0016 and 0017 when applied together.
do $verify$
declare t text; who text; r record; f regprocedure; n bigint;
begin
 foreach t in array array['counter_devices','counter_links','counter_shifts','counter_entries','counter_allocations'] loop
  if not exists(select 1 from pg_catalog.pg_class where oid=to_regclass('mealdeck_private.'||t) and relrowsecurity) then
   raise exception 'missing table or row security: %',t;
  end if;
  foreach who in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(who,'mealdeck_private.'||t,'select,insert,update,delete,truncate,references,trigger') then
    raise exception 'unexpected table grant: % on %',who,t;
   end if;
  end loop;
  execute format('select count(*) from mealdeck_private.%I',t) into n;
  if n<>0 then raise exception 'unexpected rows in %',t; end if;
 end loop;
 for r in select * from (values
  ('public.md_counter_manage(uuid,uuid,jsonb)',false,true,false),
  ('public.md_counter_link(uuid,uuid,uuid,text,jsonb)',false,false,true),
  ('public.md_service_brief(uuid,uuid)',false,true,false)
 ) x(sig,anon_ok,auth_ok,service_ok) loop
  f:=to_regprocedure(r.sig);
  if f is null then raise exception 'missing function %',r.sig; end if;
  if not (select prosecdef and proconfig is not null from pg_catalog.pg_proc where oid=f) then
   raise exception 'function is not locked down: %',r.sig;
  end if;
  if exists(select 1 from pg_catalog.pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid=f and a.grantee=0)
   or has_function_privilege('anon',f,'execute') is distinct from r.anon_ok
   or has_function_privilege('authenticated',f,'execute') is distinct from r.auth_ok
   or has_function_privilege('service_role',f,'execute') is distinct from r.service_ok then
   raise exception 'unexpected function grants: %',r.sig;
  end if;
 end loop;
end $verify$;
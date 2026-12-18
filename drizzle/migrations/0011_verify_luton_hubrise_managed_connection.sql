-- Check-only: verifies 0010_luton_hubrise_managed_connection objects exist. No schema or data changes.
do $verify$
begin
 if to_regclass('mealdeck_private.luton_hubrise_grant') is null then
   raise exception 'missing mealdeck_private.luton_hubrise_grant';
 end if;
 if to_regclass('mealdeck_private.luton_hubrise_customers') is null then
   raise exception 'missing mealdeck_private.luton_hubrise_customers';
 end if;
 if to_regprocedure('public.mealdeck_luton_hubrise_grant(uuid,uuid,text,uuid,jsonb)') is null then
   raise exception 'missing public.mealdeck_luton_hubrise_grant';
 end if;
 if to_regprocedure('mealdeck_private.luton_hubrise_attach_customer()') is null then
   raise exception 'missing mealdeck_private.luton_hubrise_attach_customer';
 end if;
 if not exists(select 1 from pg_catalog.pg_trigger where tgname='luton_hubrise_customer_link'
     and tgrelid='mealdeck_private.luton_market_queue'::regclass and not tgisinternal) then
   raise exception 'missing trigger luton_hubrise_customer_link';
 end if;
end $verify$;
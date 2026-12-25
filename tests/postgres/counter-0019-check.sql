-- Repeatable, read-only. Run as installation owner inside the migration transaction and after use.
do $verify$
declare r record; role_name text; obj regprocedure; owner_id oid;
begin
 select relowner into strict owner_id from pg_class where oid='mealdeck_private.installation'::regclass;
 if to_regnamespace('dishbee_private') is not null or not exists(select from mealdeck_private.installation where singleton and business_id is not null and profile='mealdeck-independent-v1')
    or owner_id<>current_user::regrole then raise exception 'review independent installation and owner'; end if;
 foreach role_name in array array['anon','authenticated','service_role'] loop
  for r in select unnest(array['counter_sales','counter_quotes']) as tbl loop
   if not exists(select from pg_class where oid=to_regclass('mealdeck_private.'||r.tbl) and relowner=owner_id and relrowsecurity)
      or has_table_privilege(role_name,'mealdeck_private.'||r.tbl,'select,insert,update,delete,truncate,references,trigger')
      or has_any_column_privilege(role_name,'mealdeck_private.'||r.tbl,'select,insert,update,references')
    then raise exception 'table protection mismatch %',r.tbl; end if;
  end loop;
  for r in select * from (values
    ('public.md_counter_link(uuid,uuid,uuid,text,jsonb)',false),
    ('public.md_counter_transfer(uuid,uuid,uuid,text,jsonb)',true),
    ('public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb)',true),
    ('mealdeck_private.counter_tender_guard()',false)
  ) x(sig,svc) loop
   obj:=to_regprocedure(r.sig);
   if obj is null or not exists(select from pg_proc where oid=obj and proowner=owner_id and prosecdef and proconfig @> array['search_path=pg_catalog'])
      or has_function_privilege(role_name,obj,'execute') is distinct from (role_name='service_role' and r.svc)
    then raise exception 'permission or owner mismatch %',r.sig; end if;
  end loop;
 end loop;
 for r in select * from (values ('counter_cash','cash_orders'),('counter_close','cash_closed_quotes'),
   ('counter_stripe','stripe_orders'),('counter_shared','payment_orders')) x(trig,tbl) loop
  if not exists(select from pg_trigger where tgname=r.trig and tgrelid=to_regclass('mealdeck_private.'||r.tbl)
   and tgfoid='mealdeck_private.counter_tender_guard()'::regprocedure and tgenabled in ('O','A')
   and tgtype=7 and tgqual is null and not tgisinternal)
   then raise exception 'trigger mismatch %',r.trig; end if;
 end loop;
end $verify$;

-- Fail if any retained current quote or recorded order has lost its binding.
-- A count reconciliation against a prior trusted export is also required.
do $history$
begin
 if exists (
  select from mealdeck_private.counter_sales s
  left join mealdeck_private.counter_quotes q on q.sale=s.id and q.quote_id=s.current_quote
  left join mealdeck_private.cash_orders c on c.order_id=s.order_id and c.quote_id=q.quote_id and c.attempt_id=q.attempt
  left join mealdeck_private.stripe_orders p on p.order_id=s.order_id and p.quote_id=q.quote_id and p.attempt_id=q.attempt
  where (s.current_quote is not null and q.sale is null)
     or (s.reserved is not null and s.current_quote is null)
     or (s.order_id is not null and (case when s.destination='cash' then c.order_id is null else p.order_id is null end))
 ) then raise exception 'counter payment binding mismatch'; end if;
 if exists (
  select from mealdeck_private.counter_quotes q join mealdeck_private.counter_sales s on s.id=q.sale
   join mealdeck_private.checkout_quotes x on x.id=q.quote_id
   left join mealdeck_private.cash_orders c on c.quote_id=q.quote_id
   left join mealdeck_private.stripe_orders p on p.quote_id=q.quote_id
   left join mealdeck_private.payment_orders g on g.quote_id=q.quote_id
  where x.tenant_id<>s.tenant or x.location_id<>s.location or g.order_id is not null
   or (c.order_id is not null and (s.destination<>'cash' or s.order_id is distinct from c.order_id or q.attempt<>c.attempt_id))
   or (p.order_id is not null and (s.destination<>'phone' or s.order_id is distinct from p.order_id or q.attempt<>p.attempt_id))
 ) then raise exception 'counter quote scope or tender mismatch'; end if;
end $history$;

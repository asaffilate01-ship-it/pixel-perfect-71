begin;
set local lock_timeout='3s';
-- Server compares the exact OS/remote distance to 4828.032m before rounding for storage.
alter table mealdeck_private.local_driver_quotes drop constraint local_driver_quotes_distance_metres_check,
  add constraint local_driver_quotes_distance_metres_check check(distance_metres between 0 and 4828);
do $patch$
declare target regprocedure := 'public.mealdeck_bind_local_delivery_quote(uuid,uuid,uuid,uuid,text,text,jsonb,integer)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '77f5e20d91a11ff0ecd8fefb986f1b51' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(replace(pg_get_functiondef(target),$old$0 and 4000$old$,$new$0 and 4828$new$),$old$q.total_pence<1500$old$,$new$q.total_pence<3000$new$);
end $patch$;
do $patch$
declare target regprocedure := 'public.mealdeck_local_delivery_quote_for_actor(uuid,uuid,text)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '89625b35841469e4bd88957f6fce6da4' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$q.total_pence<1500$old$,$new$q.total_pence<3000$new$);
end $patch$;
do $patch$
declare target regprocedure := 'mealdeck_private.register_local_driver_order()'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '58fc2f922446976e18e900bb18a8ce91' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$q.total_pence<1500$old$,$new$q.total_pence<3000$new$);
end $patch$;
commit;

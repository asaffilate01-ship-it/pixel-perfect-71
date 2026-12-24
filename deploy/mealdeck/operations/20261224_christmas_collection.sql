begin;
set local lock_timeout='4s';
do $guard$
declare f regprocedure:='public.md_reserve(uuid,uuid,uuid,timestamptz,int)'::regprocedure;
 original text; updated text;
begin
 if to_regnamespace('dishbee_private') is not null or not exists(select from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id='94f97f02-70ec-445a-87a4-b51c0956d193')
 then raise exception 'Independent MealDeck Luton only'; end if;
 if (select md5(prosrc) from pg_proc where oid='mealdeck_private.collection_day(timestamptz)'::regprocedure) is distinct from '2020e122d1715e8fde3f24ccc4a09448'
 or (select md5(prosrc) from pg_proc where oid=f) is distinct from '027738e797c794bdcd4a9bfde042eaf2' then raise exception 'Review live slot policy'; end if;
 perform pg_advisory_xact_lock(hashtextextended('a0ba64ac-e268-44d3-8345-fce8d24999b6',1));
 if exists(select from public.md_trade_slots where (due at time zone 'Europe/London')::date=date '2026-12-25') then raise exception 'Check existing Christmas orders'; end if;
 original:=pg_get_functiondef(f);
 updated:=replace(original,' if p_due is null then', $code$ if (coalesce(p_due,now()) at time zone 'Europe/London')::date=date '2026-12-25' then raise exception 'Christmas Day closed'; end if;
 if p_due is null then$code$);
 if updated=original then raise exception 'Slot policy mismatch'; end if;
 execute updated;
end $guard$;
CREATE OR REPLACE FUNCTION mealdeck_private.collection_day(at_time timestamp with time zone)
 RETURNS date
 LANGUAGE plpgsql
 STABLE STRICT
 SET search_path TO ''
AS $function$
declare uk timestamp:=at_time at time zone 'Europe/London'; d date:=uk::date;
begin
 if uk::date=date '2026-12-25' then return date '2026-12-26'; end if;
 if uk::time>=time '23:00' then d:=d+1;
 elsif (extract(isodow from d)<>1 or d in (date '2026-12-21',date '2026-12-28'))
    and uk::time>=(case when extract(isodow from d)>=5 then time '16:00' else time '17:00' end)
 then return null; end if;
 if extract(isodow from d)=1 and d not in (date '2026-12-21',date '2026-12-28') then d:=d+1; end if;
 if d=date '2026-12-25' then return date '2026-12-26'; end if;
 return d;
end $function$
;
commit;

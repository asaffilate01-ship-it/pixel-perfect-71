begin;
set local lock_timeout = '3s';
-- Hold acceptance, including automated printer acceptance. Receipt creation follows acceptance.
do $patch$
declare target regprocedure := 'mealdeck_ops_private.kitchen_accept_locked_order(uuid,uuid,uuid,text)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '22ec25cd7e403be3ba906984063433ce' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$  if mealdeck_ops_private.kds_order_version$old$,$new$  if exists(select 1 from public.md_trade_slots s where s.order_id=p_order and s.prep>clock_timestamp()) then
    raise exception 'mealdeck_scheduled_prep_pending'; end if;
  if mealdeck_ops_private.kds_order_version$new$);
end $patch$;
do $patch$
declare target regprocedure := 'public.mealdeck_printer_acceptance_board(uuid,uuid)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from 'e5c0e735d50cb709ba34bf22e932efba' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$      and x.paid_at is not null$old$,$new$      and not exists(select 1 from public.md_trade_slots s where s.order_id=x.id
        and (s.prep>now() or x.paid_at>s.deadline))
      and x.paid_at is not null$new$);
end $patch$;
do $patch$
declare target regprocedure := 'public.mealdeck_printer_accept_order(uuid,uuid,uuid,text)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '2074443927fc2cd367af6a96648d149f' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$  result:=mealdeck_ops_private.kitchen_accept_locked_order$old$,$new$  if exists(select 1 from public.md_trade_slots s join public.orders o on o.id=s.order_id
      where s.order_id=p_order and o.accepted_at is null and (o.paid_at is null or o.paid_at>s.deadline))
    then raise exception 'mealdeck_schedule_requires_kds_review'; end if;
  result:=mealdeck_ops_private.kitchen_accept_locked_order$new$);
end $patch$;
do $patch$
declare target regprocedure := 'public.md_trade_gate(uuid,uuid)'::regprocedure;
begin
 if (select md5(prosrc) from pg_proc where oid=target) is distinct from '6856c83730084b8ebb62674490065ce4' then raise exception 'Unexpected definition of %',target; end if;
 execute replace(pg_get_functiondef(target),$old$'capacity',$old$,$new$'scheduledBusy',case when p_location='a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid
       and p_tenant='94f97f02-70ec-445a-87a4-b51c0956d193'::uuid then
   coalesce((select jsonb_agg(jsonb_build_object('prep',b.prep,'due',b.due))
     from public.md_trade_slots b join public.orders o on o.id=b.order_id
     where b.tenant=p_tenant and b.location=p_location and b.due>now()
     and o.status::text not in ('cancelled','refunded','fulfilled')
     and (o.payment_status='paid' or b.deadline>now())), '[]'::jsonb) end,
 'scheduleDriver',true,
 'capacity',$new$);
end $patch$;
commit;

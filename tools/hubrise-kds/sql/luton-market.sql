-- Manual review only. Install with the backend owner. No public table or browser grants.
begin;
create schema if not exists mealdeck_private;
create table mealdeck_private.luton_market_queue (
 tenant uuid not null, site text not null, ticket_id text not null,
 reported_at timestamptz not null, ticket jsonb not null, pending text, actor uuid,
 primary key(tenant,site,ticket_id)
);
create table mealdeck_private.luton_market_events (
 tenant uuid not null, site text not null, event_id text not null, ticket_id text not null,
 reported_at timestamptz not null, stage text not null, primary key(tenant,site,event_id)
);
alter table mealdeck_private.luton_market_queue enable row level security;
alter table mealdeck_private.luton_market_events enable row level security;
revoke all on mealdeck_private.luton_market_queue,mealdeck_private.luton_market_events from public,anon,authenticated;
create function public.mealdeck_luton_market(p_tenant uuid,p_location uuid,p_site text,p_op text,p_arg jsonb,p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t jsonb:=p_arg->'ticket';
 incoming timestamptz;
 prev mealdeck_private.luton_market_queue%rowtype;
 problem boolean:=false;
 stages text[]:=array['new','received','accepted','in_preparation','awaiting_shipment','awaiting_collection','in_delivery'];
begin
 if p_location is distinct from 'a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid or
    p_site is distinct from '175yq-0' or p_tenant is distinct from '94f97f02-70ec-445a-87a4-b51c0956d193'::uuid then raise exception 'scope';end if;
 if p_op='list' and p_actor is not null then
   return (select coalesce(jsonb_agg(ticket||jsonb_build_object('pending',pending is not null)
      order by reported_at desc),'[]'::jsonb) from mealdeck_private.luton_market_queue
      where tenant=p_tenant and site=p_site and (reported_at>now()-interval '24 hours' or
        ticket->>'status' not in ('cancelled','rejected','completed','delivery_failed')));
 elsif p_op='settle' then
   -- Only the exact reservation may settle. Preserve all newer ticket data.
   update mealdeck_private.luton_market_queue set pending=null,
     ticket=ticket || jsonb_build_object('status',p_arg->>'to') ||
       case when p_arg->>'to'='accepted' and nullif(p_arg->>'confirmed','') is not null then
         jsonb_build_object('confirmed',p_arg->>'confirmed','due',p_arg->>'confirmed')
       else '{}'::jsonb end
     where tenant=p_tenant and site=p_site and ticket_id=p_arg->>'id'
       and actor is not distinct from p_actor and pending=p_arg->>'to'
       and ticket->>'status'=p_arg->>'from' and ticket->>'channel'=p_arg->>'channel'
       and not coalesce((ticket->>'conflict')::boolean,false);
   return to_jsonb(found);
 elsif (p_op='reserve' and p_actor is not null) or
       (p_op='claim' and p_actor is null and
          ((p_arg->>'from'='new' and p_arg->>'to'='received') or
           (p_arg->>'from'='received' and p_arg->>'to'='accepted' and p_arg->>'channel'='Just Eat'))) then
   update mealdeck_private.luton_market_queue set pending=p_arg->>'to',actor=p_actor
     where tenant=p_tenant and site=p_site and ticket_id=p_arg->>'id' and pending is null
       and ticket->>'status'=p_arg->>'from' and ticket->>'channel'=p_arg->>'channel'
       and not coalesce((ticket->>'conflict')::boolean,false);
   return to_jsonb(found);
 elsif p_op='record' and p_actor is null then
   incoming:=(p_arg->>'at')::timestamptz;
   if incoming>now()+interval '5 minutes' then raise exception 'future';end if;
   if incoming<now()-interval '7 days' then return 'false'::jsonb;end if;
   perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||p_site||(t->>'id'),0));
   insert into mealdeck_private.luton_market_events values
      (p_tenant,p_site,p_arg->>'event',t->>'id',incoming,t->>'status') on conflict do nothing;
   if not found then
     -- A retry can reconcile a lost response with a fresh authoritative GET.
     -- Never apply the original event snapshot or repeat an uncertain write.
     update mealdeck_private.luton_market_queue q set pending=null,
       ticket=t||jsonb_build_object('conflict',false)
       where q.tenant=p_tenant and q.site=p_site and q.ticket_id=t->>'id'
       and q.ticket->>'channel'=t->>'channel' and q.pending=t->>'status'
       and not coalesce((q.ticket->>'conflict')::boolean,false)
       and exists(select 1 from mealdeck_private.luton_market_events e
        where e.tenant=q.tenant and e.site=q.site and e.ticket_id=q.ticket_id and e.event_id=p_arg->>'event');
     return 'false'::jsonb;
   end if;
   select * into prev from mealdeck_private.luton_market_queue
     where tenant=p_tenant and site=p_site and ticket_id=t->>'id' for update;
   if found then
     if prev.reported_at>incoming and t->>'status'<>'cancelled' then return 'false'::jsonb;end if;
     -- A late non-terminal snapshot must never remove the stop warning.
     if prev.ticket->>'status' in ('cancelled','completed','rejected','delivery_failed')
        and t->>'status' not in ('cancelled','completed','rejected','delivery_failed') then
       update mealdeck_private.luton_market_queue set ticket=ticket||'{"conflict":true}'::jsonb
         where tenant=p_tenant and site=p_site and ticket_id=t->>'id';
       return 'false'::jsonb;
     end if;
     problem:=coalesce((prev.ticket->>'conflict')::boolean,false) or
       prev.ticket->>'channel'<>t->>'channel' or
       (prev.ticket->>'status'<>t->>'status' and ((prev.reported_at=incoming and t->>'status'<>'cancelled' and array_position(stages,prev.ticket->>'status') >= array_position(stages,t->>'status')) or
        coalesce(array_position(stages,prev.ticket->>'status')>array_position(stages,t->>'status'),false) or
        prev.ticket->>'status' in ('cancelled','rejected','completed','delivery_failed')));
   end if;
   insert into mealdeck_private.luton_market_queue(tenant,site,ticket_id,reported_at,ticket,pending)
    values (p_tenant,p_site,t->>'id',greatest(incoming,prev.reported_at),t||jsonb_build_object('conflict',problem),
      case when prev.ticket->>'status'=t->>'status' then prev.pending end)
    on conflict(tenant,site,ticket_id) do update set reported_at=excluded.reported_at,
       ticket=excluded.ticket,pending=excluded.pending;
   delete from mealdeck_private.luton_market_queue where tenant=p_tenant and site=p_site
     and reported_at<now()-interval '7 days' and ticket->>'status' in ('cancelled','rejected','completed','delivery_failed');
   delete from mealdeck_private.luton_market_events where tenant=p_tenant and site=p_site and reported_at<now()-interval '7 days';
   return 'true'::jsonb;
 end if;
 raise exception 'operation';
end $$;
revoke all on function public.mealdeck_luton_market(uuid,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.mealdeck_luton_market(uuid,uuid,text,text,jsonb,uuid) to service_role;
-- Retain the same seven-day audit window when the kitchen is idle.
do $schedule$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
   perform cron.schedule('mealdeck-luton-hubrise-expiry','17 3 * * *',$purge$
     delete from mealdeck_private.luton_market_queue where reported_at<now()-interval '7 days'
       and ticket->>'status' in ('cancelled','rejected','completed','delivery_failed');
     delete from mealdeck_private.luton_market_events where reported_at<now()-interval '7 days';
   $purge$);
 end if;
end $schedule$;
commit;

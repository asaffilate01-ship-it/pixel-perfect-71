-- Independent MealDeck database only. No new public table access.
begin;
set local lock_timeout='5s';
do $$ begin
 if to_regnamespace('dishbee_private') is not null or not exists(select from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1')
 then raise exception 'Independent MealDeck required'; end if;
end $$;
create table public.md_trade_log (
 id bigint generated always as identity primary key, tenant uuid not null, location uuid not null,
 channel text not null check(channel in ('collection','delivery','Just Eat','Deliveroo','Uber Eats','Uber Direct')),
 at timestamptz not null default clock_timestamp(), actor uuid, action text not null check(action in ('observe','pause','release','rate','capacity')),
 reason text, expires timestamptz, rate integer, actual boolean, menu text, connection text
);
create index md_trade_scope on public.md_trade_log(tenant,location,channel,action,at desc);
alter table public.md_trade_log enable row level security;
revoke all on public.md_trade_log from public,anon,authenticated,service_role;

create function public.md_trade_gate(p_tenant uuid,p_location uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('now',now(),
 'capacity',(select rate from public.md_trade_log where tenant=p_tenant and location=p_location and action='capacity' order by id desc limit 1),
 'active',(select count(*) from public.orders where tenant_id=p_tenant and location_id=p_location and payment_status='paid' and status::text in ('paid','accepted','preparing')),'holds',coalesce(jsonb_object_agg(channel,expires) filter(where expires>now()),'{}'::jsonb))
 from (select distinct on(channel) channel,expires from public.md_trade_log where tenant=p_tenant and location=p_location
 and action in ('pause','release') order by channel,id desc) s
$$;
revoke all on function public.md_trade_gate(uuid,uuid) from public,anon,authenticated;
grant execute on function public.md_trade_gate(uuid,uuid) to service_role;

create function public.md_trade(p_tenant uuid,p_location uuid,p_input jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 a text:=coalesce(p_input->>'action','read'); c text:=p_input->>'channel';
 why text:=trim(p_input->>'reason'); who uuid:=auth.uid(); duration integer; price integer;
 start_day timestamptz:=date_trunc('day',now(),'Europe/London');
 machine boolean:=coalesce(auth.role()='service_role',false);
begin
 if p_location is distinct from 'a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid or p_tenant is null then raise exception 'wrong location'; end if;
 if machine then
   if a<>'observe' then raise exception 'observation only'; end if;
 else
   if who is null or not coalesce(mealdeck_ops_private.can(p_tenant,p_location,'orders.status') and mealdeck_ops_private.can(p_tenant,p_location,'finance.manage'),false) or not coalesce((select bool_or(m.role::text in ('owner','admin')) and
     not bool_or(coalesce(to_jsonb(m.deny_permissions),'[]'::jsonb) ?| array['orders.read','orders.status','finance.manage'])
     from public.mealdeck_ops_my_access() m where m.tenant_id=p_tenant and (m.location_id is null or m.location_id=p_location)),false)
   then raise exception 'forbidden'; end if;
   perform public.mealdeck_ops_checkout_settings(p_tenant,p_location);
   if a<>'read' and (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'MFA required'; end if;
 end if;
 if a<>'read' then
   if not machine and coalesce(length(why),0) not between 3 and 180 then raise exception 'reason required'; end if;
   if a in ('pause','release') then
     if c not in ('collection','delivery') then raise exception 'direct orders only'; end if;
     perform pg_advisory_xact_lock(hashtextextended(p_location::text||c,0));
     if (public.md_trade_gate(p_tenant,p_location)->'holds'->>c)::timestamptz is distinct from (p_input->>'previous')::timestamptz then raise exception 'stale hold'; end if;
     if a='pause' then
       duration:=(p_input->>'minutes')::int;
       if duration is null or duration not in (5,10,15,30,60,120) then raise exception 'invalid duration'; end if;
     end if;
   elsif a='capacity' then
     price:=(p_input->>'maximum')::int;
     if price is null or price not between 0 and 200 or c<>'collection' then raise exception 'invalid capacity'; end if;
   elsif a='rate' then
     price:=(p_input->>'pence')::int;
     if price is null or price not between 0 and 1000000 or c='Uber Direct' then raise exception 'invalid hourly rate'; end if;
   elsif a='observe' then
     if not machine and (c in ('collection','delivery') or p_input->>'actual' is null) then raise exception 'provider check only'; end if;
   else raise exception 'invalid action'; end if;
   insert into public.md_trade_log(tenant,location,channel,actor,action,reason,expires,rate,actual,menu,connection)
   values(p_tenant,p_location,c,who,a,why,clock_timestamp()+duration*interval '1 minute',price,
    (p_input->>'actual')::boolean,left(p_input->>'menu',24),left(p_input->>'connection',32));
   if machine then return '{"ok":true}'; end if;
 end if;
 return public.md_trade_gate(p_tenant,p_location)||jsonb_build_object(
 'history',coalesce((select jsonb_agg(jsonb_build_object('at',at,'channel',channel,'actual',actual,'menu',menu,'connection',connection,
 'source',case when actor is null then 'monitor' else 'staff' end) order by id)
 from public.md_trade_log where tenant=p_tenant and location=p_location and action='observe' and at>=start_day),'[]'::jsonb),
 'rates',(select jsonb_object_agg(channel,rate) from (select distinct on(channel) channel,rate from public.md_trade_log
 where tenant=p_tenant and location=p_location and action='rate' order by channel,id desc) r),
 'events',(select jsonb_agg(to_jsonb(e) order by id desc) from (select id,at,actor,action,channel,reason,expires,actual from public.md_trade_log
 where tenant=p_tenant and location=p_location and actor is not null order by id desc limit 40) e));
end $$;
revoke all on function public.md_trade(uuid,uuid,jsonb) from public,anon;
grant execute on function public.md_trade(uuid,uuid,jsonb) to authenticated,service_role;
create table public.md_trade_slots(
 tenant uuid not null,location uuid not null,order_id uuid primary key,
 prep timestamptz not null,due timestamptz not null,deadline timestamptz not null,created timestamptz not null default now(),
 foreign key(tenant,location,order_id) references public.orders(tenant_id,location_id,id)
);
alter table public.md_trade_slots enable row level security;
revoke all on public.md_trade_slots from public,anon,authenticated,service_role;
create index md_trade_slot_scope on public.md_trade_slots(tenant,location,due);

-- Only the verified payment path can reserve. An ASAP retry cannot silently replace a lock.
create function public.md_reserve(p_tenant uuid,p_location uuid,p_order uuid,p_due timestamptz,p_limit int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 mode text; prep_at timestamptz; deadline_at timestamptz; held public.md_trade_slots; local_due timestamp;
begin
 if p_location is distinct from 'a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid or p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid kitchen'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_location::text,1));
 select fulfilment::text into strict mode from public.orders where tenant_id=p_tenant and location_id=p_location and id=p_order and payment_status='pending' for update;
 select * into held from public.md_trade_slots where order_id=p_order;
 if found then
   if held.due is distinct from p_due or held.deadline<=clock_timestamp() then raise exception 'slot conflict'; end if;
   return '{"ok":true}';
 end if;
 if p_due is null then return '{"ok":true}'; end if;
 local_due:=p_due at time zone 'Europe/London';
 prep_at:=p_due-case when mode='delivery' then interval '60 minutes' else interval '30 minutes' end;
 deadline_at:=prep_at-interval '15 minutes';
 if mode not in ('pickup','curbside','delivery') or deadline_at<=clock_timestamp() or
   local_due::date<>(now() at time zone 'Europe/London')::date or extract(minute from local_due)::int%15<>0
   or extract(second from local_due)<>0 or local_due::time>(case when mode='delivery' then time '22:15' else time '22:45' end)
 then raise exception 'invalid slot'; end if;
 if (select count(*) from public.md_trade_slots s join public.orders o on o.id=s.order_id
     where s.tenant=p_tenant and s.location=p_location and s.prep<p_due and s.due>prep_at
       and o.status::text not in ('cancelled','refunded','fulfilled')
       and (o.payment_status='paid' or s.deadline>clock_timestamp()))>=p_limit then raise exception 'slot full'; end if;
 insert into public.md_trade_slots(tenant,location,order_id,prep,due,deadline)
 values(p_tenant,p_location,p_order,prep_at,p_due,deadline_at);
 return '{"ok":true}';
end $$;
revoke all on function public.md_reserve(uuid,uuid,uuid,timestamptz,int) from public,anon,authenticated;
grant execute on function public.md_reserve(uuid,uuid,uuid,timestamptz,int) to service_role;

create function public.md_slots(p_tenant uuid,p_location uuid,p_order uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(auth.role(),'')<>'service_role' and (auth.uid() is null or not coalesce(mealdeck_ops_private.can(p_tenant,p_location,'orders.read'),false)) then raise exception 'forbidden'; end if;
 return coalesce((select jsonb_object_agg(s.order_id,jsonb_build_object('due',s.due,'prep',s.prep,'review',o.paid_at is null or o.paid_at>s.deadline))
 from public.md_trade_slots s join public.orders o on o.id=s.order_id where s.tenant=p_tenant and s.location=p_location and
 ((p_order is not null and s.order_id=p_order) or (p_order is null and o.payment_status='paid' and o.status::text not in ('fulfilled','cancelled','refunded')))),'{}'::jsonb);
end $$;
revoke all on function public.md_slots(uuid,uuid,uuid) from public,anon;
grant execute on function public.md_slots(uuid,uuid,uuid) to service_role,authenticated;

create function public.md_popular(p_tenant uuid,p_location uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(sku order by units desc,sku),'[]'::jsonb) from (
 select m.sku,sum(i.quantity) units from public.orders o join public.order_items i on i.order_id=o.id and i.tenant_id=o.tenant_id
 join public.menu_items m on m.id=i.menu_item_id and m.tenant_id=i.tenant_id
 where o.tenant_id=p_tenant and o.location_id=p_location and o.payment_status='paid' and o.status::text='fulfilled' and o.paid_at>=now()-interval '30 days' and m.active and m.sku is not null
 group by m.sku having count(distinct o.id)>=3 order by units desc,m.sku limit 12) ranked
$$;
revoke all on function public.md_popular(uuid,uuid) from public,anon,authenticated;
grant execute on function public.md_popular(uuid,uuid) to service_role;
commit;

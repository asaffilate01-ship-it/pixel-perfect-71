-- Staff only. No private payment references, participant fields or customer details leave SQL.
create function public.md_service_brief(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare report jsonb;
begin
 if auth.uid() is null or (auth.jwt()->>'aal') is distinct from 'aal2' or
   not coalesce(mealdeck_ops_private.can(p_tenant,p_location,'finance.read') and
                mealdeck_ops_private.can(p_tenant,p_location,'orders.read') and
                mealdeck_ops_private.can(p_tenant,p_location,'costs.read') and
                mealdeck_ops_private.can(p_tenant,p_location,'staff.manage'),false)
   or not exists(select 1 from public.tenant_locations l where l.id=p_location and l.tenant_id=p_tenant and l.active)
 then raise exception 'forbidden'; end if;

 with paid as materialized (
  select id,tenant_id,location_id,accepted_at from public.orders
  where tenant_id=p_tenant and location_id=p_location and status::text='fulfilled'
    and payment_status::text='paid' and paid_at>=now()-interval '60 days' and paid_at<=now()
 ), prep as (
  select extract(epoch from (p.ready_to_pack_at-o.accepted_at))/60 as mins,
    abs(extract(hour from o.accepted_at at time zone 'Europe/London')-extract(hour from now() at time zone 'Europe/London'))<=1 as nearby
  from paid o join public.mealdeck_pass_orders p on p.order_id=o.id and p.tenant_id=o.tenant_id and p.location_id=o.location_id
  where p.ready_to_pack_at between o.accepted_at+interval '30 seconds' and o.accepted_at+interval '90 minutes' and p.ready_to_pack_at<=now()
 ), sample as (
  select * from prep where nearby or (select count(*) from prep where nearby)<12
 ), timing as (
  select count(*) n, coalesce(bool_and(nearby),false) as matched,
    case when count(*)>=12 then ceil(percentile_cont(.5) within group(order by mins)) end as mid,
    case when count(*)>=12 then ceil(percentile_cont(.8) within group(order by mins)) end as upper_estimate from sample
 ), products as (
  select m.id,m.name,count(distinct o.id) n,sum(i.quantity) units,m.price_pence
  from paid o join public.order_items i on i.tenant_id=o.tenant_id and i.order_id=o.id
  join public.menu_items m on m.tenant_id=o.tenant_id and m.id=i.menu_item_id
  where m.active and i.parent_checkout_line_id is null and i.quantity>0 and m.price_pence>0
  group by m.id,m.name,m.price_pence
 ), margin as (
  select m.*,case when c.missing_ingredient_costs=0 and c.estimated_cost_pence>0 then m.price_pence-c.estimated_cost_pence end as contribution
  from products m left join public.mealdeck_ops_recipe_costs(p_tenant,p_location) c on c.menu_item_id=m.id
 ), receipts as (
  select count(*) filter(where j.status::text='queued' and o.status::text='fulfilled') past,
    count(*) filter(where j.status::text in ('failed','held','sent_unconfirmed')) held
  from mealdeck_private.receipt_jobs j join public.orders o on o.id=j.order_id and o.location_id=j.location_id and o.tenant_id=j.tenant_id
  where j.tenant_id=p_tenant and j.location_id=p_location and j.archived_at is null
 ), partials as (
  select p.order_id from mealdeck_private.payment_orders p join mealdeck_private.payment_collections c on c.order_id=p.order_id
  where p.tenant_id=p_tenant and p.location_id=p_location and p.room_id is not null and p.verified_at is null
   and c.verified_at is not null and p.created_at>=now()-interval '7 days'
  group by p.order_id,p.total_pence having sum(c.captured_pence-coalesce(c.refunded_pence,0)) between 1 and p.total_pence-1
 )
 select jsonb_build_object('location',p_location,'at',now(),'sample',t.n,'matched',t.matched,'typical',t.mid,'delay',t.upper_estimate,
 'orders',(select count(*) from paid),'pending',(select count(*) from partials),'held',r.held,'past',r.past,
 'offline',(select count(*) from mealdeck_private.counter_devices where tenant=p_tenant and location=p_location and revoked is null and key_hash is not null and last_seen<now()-interval '75 seconds'),
 'open',exists(select 1 from mealdeck_private.counter_shifts where tenant=p_tenant and location=p_location and closed is null),
 'missing',(select count(*) from margin where contribution is null),
 'review',array(select name from margin where contribution is null order by units desc,id limit 5),
 'picks',coalesce((select jsonb_agg(jsonb_build_object('name',name,'orders',n,'pence',contribution) order by contribution*units desc,id)
  from (select * from margin where contribution>0 and n>=5 order by contribution*units desc,id limit 5) ranked),'[]'::jsonb))
 into report from timing t cross join receipts r;
 return report;
end $$;
--> statement-breakpoint
revoke all on function public.md_service_brief(uuid,uuid) from public,anon,service_role;
grant execute on function public.md_service_brief(uuid,uuid) to authenticated;

-- Install in one transaction. Keep all existing raffle references and payment evidence.
do $guard$
begin
 if to_regnamespace('dishbee_private') is not null or not exists(
   select from mealdeck_private.order_promos p join mealdeck_private.installation i on i.business_id=p.tenant_id
   where i.singleton and i.profile='mealdeck-independent-v1' and p.slug='munchbox-cinema-20261203'
   and p.opens_at='2026-12-03 00:00Z' and p.winning_order is null for update of p
 ) then raise exception 'Independent active MealDeck December campaign required'; end if;
end $guard$;

alter table mealdeck_private.order_promos add column if not exists minimum_paid_pence integer check(minimum_paid_pence>0);
update mealdeck_private.order_promos set minimum_paid_pence=1000, closes_at='2026-12-12 00:00Z', draws_at='2026-12-12 19:00Z'
where slug='munchbox-cinema-20261203';

create or replace view mealdeck_private.promo_orders as
 select p.slug,p.tenant_id,p.location_id,o.id order_id,o.customer_id,o.paid_at,o.handoff_code,
 mealdeck_private.paid_order_number(o.id) order_number,c.name,c.phone,u.email,
 mealdeck_private.paid_order_number(o.id)||'-'||o.handoff_code reference
 from mealdeck_private.order_promos p join public.orders o on (p.tenant_id,p.location_id)=(o.tenant_id,o.location_id)
 join mealdeck_private.customer_profiles c on c.user_id=o.customer_id and c.created_at<=o.paid_at
 join auth.users u on u.id=o.customer_id and u.email_confirmed_at<=o.paid_at and not coalesce(u.is_anonymous,false)
 where o.paid_at>=p.opens_at and o.paid_at<p.closes_at and o.source='mealdeck' and not o.guest_checkout
 and o.payment_status='paid' and o.total_pence>0 and o.status not in ('cancelled','refunded') and o.handoff_code is not null
 and mealdeck_private.paid_order_number(o.id) is not null
 and (case when p.minimum_paid_pence is not null then o.total_pence >= p.minimum_paid_pence
 else exists(select 1 from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id
 and i.menu_item_id in (p.item_a,p.item_b) and i.quantity>0) end)
 and (exists(select 1 from mealdeck_private.stripe_orders s where s.order_id=o.id and s.livemode
 and s.verified_at is not null and s.void_reason is null and s.refunded_pence=0 and s.captured_pence=o.total_pence)
 or exists(select 1 from mealdeck_private.payment_orders f where f.order_id=o.id and f.channel='group' and f.livemode and f.customer_id=o.customer_id and mealdeck_private.payment_order_financial_ready(o.id)));

create or replace function public.mealdeck_cinema_public() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('minimumPaidPence',p.minimum_paid_pence,'closesAt',p.closes_at,'drawsAt',p.draws_at,
   'winner',p.winning_reference,'claimBy',p.drawn_at+interval '48 hours')
 from mealdeck_private.order_promos p where p.slug='munchbox-cinema-20261203'
$$;

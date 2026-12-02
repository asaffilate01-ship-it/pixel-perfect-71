begin;
do $$ begin
 if to_regnamespace('dishbee_private') is not null or not exists(
 select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1'
 ) then raise exception 'MealDeck installation required'; end if;
end $$;
create table mealdeck_private.order_promos (
 slug text primary key, tenant_id uuid not null, location_id uuid not null,
 item_a uuid not null references public.menu_items, item_b uuid not null references public.menu_items,
 opens_at timestamptz not null, closes_at timestamptz not null, draws_at timestamptz not null,
 winning_order uuid references public.orders, winning_reference text, drawn_by uuid, drawn_at timestamptz,
 check(item_a<>item_b and opens_at<closes_at and closes_at<=draws_at)
);
revoke all on mealdeck_private.order_promos from public,anon,authenticated,service_role;

-- A purchased order contributes one row even when both products or several units were bought.
create view mealdeck_private.promo_orders as
 select p.slug,p.tenant_id,p.location_id,o.id order_id,o.customer_id,o.paid_at,o.handoff_code,
 mealdeck_private.paid_order_number(o.id) order_number,c.name,c.phone,u.email,
 mealdeck_private.paid_order_number(o.id)||'-'||o.handoff_code reference
 from mealdeck_private.order_promos p join public.orders o on (p.tenant_id,p.location_id)=(o.tenant_id,o.location_id)
 join mealdeck_private.customer_profiles c on c.user_id=o.customer_id and c.created_at<=o.paid_at
 join auth.users u on u.id=o.customer_id and u.email_confirmed_at<=o.paid_at and not coalesce(u.is_anonymous,false)
 where o.paid_at>=p.opens_at and o.paid_at<p.closes_at and o.source='mealdeck' and not o.guest_checkout
 and o.payment_status='paid' and o.total_pence>0 and o.status not in ('cancelled','refunded') and o.handoff_code is not null
 and mealdeck_private.paid_order_number(o.id) is not null
 and exists(select 1 from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id
 and i.menu_item_id in (p.item_a,p.item_b) and i.quantity>0)
 and (exists(select 1 from mealdeck_private.stripe_orders s where s.order_id=o.id and s.livemode
 and s.verified_at is not null and s.void_reason is null and s.refunded_pence=0 and s.captured_pence=o.total_pence)
 or exists(select 1 from mealdeck_private.payment_orders f where f.order_id=o.id and f.channel='group' and f.livemode and f.customer_id=o.customer_id and mealdeck_private.payment_order_financial_ready(o.id)));
revoke all on mealdeck_private.promo_orders from public,anon,authenticated,service_role;

create function public.mealdeck_my_cinema_entry(p_order uuid) returns text
language sql stable security definer set search_path='' as $$
 select reference from mealdeck_private.promo_orders where order_id=p_order and customer_id=auth.uid() and slug='munchbox-cinema-20261203'
$$;

create function public.mealdeck_cinema_public() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('products',jsonb_build_array(a.name,b.name),'winner',p.winning_reference,'claimBy',p.drawn_at+interval '48 hours')
 from mealdeck_private.order_promos p join public.menu_items a on a.id=p.item_a and a.tenant_id=p.tenant_id
 join public.menu_items b on b.id=p.item_b and b.tenant_id=p.tenant_id where slug='munchbox-cinema-20261203'
$$;

create function mealdeck_private.promo_manager(p_tenant uuid,p_location uuid) returns void
language plpgsql stable security definer set search_path='' as $$ begin
 if exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified') and coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal','aal1')<>'aal2' then raise exception 'MFA required'; end if;
 if not exists(select 1 from public.mealdeck_ops_staff_access a where a.user_id=auth.uid() and a.enabled
 and a.role in ('owner','admin') and a.tenant_id=p_tenant and (a.location_id is null or a.location_id=p_location))
 or not coalesce(mealdeck_ops_private.can(p_tenant,p_location,'finance.manage'),false)
 then raise exception 'Promotion access denied'; end if;
end $$;

create function public.mealdeck_ops_cinema_entries(p_tenant uuid,p_location uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$ begin
 perform mealdeck_private.promo_manager(p_tenant,p_location);
 return (select jsonb_build_object('winner',p.winning_reference,'drawReady',now()>=p.draws_at,
 'entries',coalesce((select jsonb_agg(jsonb_build_object('reference',e.reference,'code',e.handoff_code,
 'number',e.order_number,'paid',e.paid_at,'name',e.name,'email',e.email,'phone',e.phone) order by e.paid_at)
 from mealdeck_private.promo_orders e where e.slug=p.slug),'[]'::jsonb))
 from mealdeck_private.order_promos p where p.slug='munchbox-cinema-20261203' and p.tenant_id=p_tenant and p.location_id=p_location);
end $$;

create function public.mealdeck_ops_draw_cinema(p_tenant uuid,p_location uuid) returns text
language plpgsql security definer set search_path='' as $$
declare campaign mealdeck_private.order_promos; chosen mealdeck_private.promo_orders;
begin
 perform mealdeck_private.promo_manager(p_tenant,p_location);
 select * into strict campaign from mealdeck_private.order_promos where slug='munchbox-cinema-20261203'
 and tenant_id=p_tenant and location_id=p_location for update;
 if campaign.winning_reference is not null then return campaign.winning_reference; end if;
 if now()<campaign.draws_at then raise exception 'Draw has not opened'; end if;
 select * into strict chosen from mealdeck_private.promo_orders where slug=campaign.slug order by gen_random_uuid() limit 1;
 update mealdeck_private.order_promos set winning_order=chosen.order_id,winning_reference=chosen.reference,
 drawn_at=now(),drawn_by=auth.uid() where slug=campaign.slug;
 return chosen.reference;
end $$;
revoke all on function mealdeck_private.promo_manager(uuid,uuid),public.mealdeck_my_cinema_entry(uuid),
 public.mealdeck_cinema_public(),public.mealdeck_ops_cinema_entries(uuid,uuid),public.mealdeck_ops_draw_cinema(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_cinema_public() to anon,authenticated;
grant execute on function public.mealdeck_my_cinema_entry(uuid),public.mealdeck_ops_cinema_entries(uuid,uuid),
 public.mealdeck_ops_draw_cinema(uuid,uuid) to authenticated;
commit;

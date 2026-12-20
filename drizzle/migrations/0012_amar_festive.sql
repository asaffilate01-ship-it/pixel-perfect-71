-- Independent Luton installation only. No writes on checkout or payment paths.
do $$ begin
 if to_regnamespace('dishbee_private') is not null or not exists (
 select from mealdeck_private.installation i join mealdeck_private.order_promos p on p.tenant_id=i.business_id
 where i.singleton and i.profile='mealdeck-independent-v1' and p.slug='munchbox-cinema-20261203'
 ) then raise exception 'Expected independent MealDeck promotion scope'; end if;
end $$;

create table mealdeck_private.amar_campaign (
 singleton boolean primary key default true check(singleton),
 tenant_id uuid not null, location_id uuid not null,
 opens_at timestamptz not null default '2026-12-21 00:00Z',
 closes_at timestamptz not null default '2027-01-04 00:00Z',
 draws_at timestamptz not null default '2027-01-07 00:00Z',
 minimum_paid_pence integer not null default 1000 check(minimum_paid_pence=1000)
);
insert into mealdeck_private.amar_campaign(tenant_id,location_id)
 select tenant_id,location_id from mealdeck_private.order_promos where slug='munchbox-cinema-20261203';

create table mealdeck_private.amar_draws (
 attempt integer primary key, order_id uuid unique not null references public.orders,
 reference text unique not null, drawn_at timestamptz not null, drawn_by uuid not null,
 claimed_at timestamptz, claimed_by uuid
);
-- Keep handover credentials out of the public draw. One row per master order.
create view mealdeck_private.amar_entries as
 select o.id order_id,o.customer_id,o.paid_at,o.total_pence-o.delivery_pence spend,
 mealdeck_private.paid_order_number(o.id) order_number,c.name,c.phone,u.email,
 'AA-'||mealdeck_private.paid_order_number(o.id)||'-'||upper(left(o.id::text,8)) reference
 from mealdeck_private.amar_campaign p join public.orders o on (p.tenant_id,p.location_id)=(o.tenant_id,o.location_id)
 join mealdeck_private.customer_profiles c on c.user_id=o.customer_id and c.created_at<=o.paid_at
 join auth.users u on u.id=o.customer_id and u.email_confirmed_at<=o.paid_at and not coalesce(u.is_anonymous,false)
 where o.paid_at>=p.opens_at and o.paid_at<p.closes_at and o.source='mealdeck' and not o.guest_checkout
 and o.payment_status='paid' and o.status not in ('cancelled','refunded') and o.handoff_code is not null
 and mealdeck_private.paid_order_number(o.id) is not null
 and o.total_pence-o.delivery_pence>=p.minimum_paid_pence
 and (exists(select 1 from mealdeck_private.stripe_orders s where s.order_id=o.id and s.livemode
 and s.verified_at is not null and s.void_reason is null and s.refunded_pence=0 and s.captured_pence=o.total_pence)
 or exists(select 1 from mealdeck_private.payment_orders f where f.order_id=o.id and f.channel='group' and f.livemode and f.customer_id=o.customer_id and mealdeck_private.payment_order_financial_ready(o.id)));
revoke all on mealdeck_private.amar_campaign,mealdeck_private.amar_draws,mealdeck_private.amar_entries from public,anon,authenticated,service_role;

create function public.mealdeck_my_amar_entry(p_order uuid) returns text
language sql stable security definer set search_path='' as $$
 select reference from mealdeck_private.amar_entries where order_id=p_order and customer_id=auth.uid()
$$;

create function public.mealdeck_amar_public() returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('minimumPaidPence',p.minimum_paid_pence,'opensAt',p.opens_at,'closesAt',p.closes_at,
 'drawsAt',p.draws_at,'serverNow',now(),'winner',d.reference,'claimBy',d.drawn_at+interval '48 hours','claimed',d.claimed_at is not null)
 from mealdeck_private.amar_campaign p left join mealdeck_private.amar_draws d on true order by d.attempt desc limit 1
$$;

create function public.mealdeck_ops_amar_entries(p_tenant uuid,p_location uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$ begin
 perform mealdeck_private.promo_manager(p_tenant,p_location);
 return (select public.mealdeck_amar_public() || jsonb_build_object('drawReady',now()>=p.draws_at,
 'entries',coalesce((select jsonb_agg(jsonb_build_object('reference',e.reference,'spend',e.spend,
 'number',e.order_number,'paid',e.paid_at,'name',e.name,'email',e.email,'phone',e.phone) order by e.paid_at)
 from mealdeck_private.amar_entries e),'[]'::jsonb))
 from mealdeck_private.amar_campaign p where p.tenant_id=p_tenant and p.location_id=p_location);
end $$;

create function public.mealdeck_ops_draw_amar(p_tenant uuid,p_location uuid,p_previous text,p_action text) returns text
language plpgsql security definer set search_path='' as $$
declare campaign mealdeck_private.amar_campaign; chosen mealdeck_private.amar_entries; prior mealdeck_private.amar_draws;
begin
 perform mealdeck_private.promo_manager(p_tenant,p_location);
 select * into strict campaign from mealdeck_private.amar_campaign
 where tenant_id=p_tenant and location_id=p_location for update;
 if now()<campaign.draws_at then raise exception 'Draw has not opened'; end if;
 select * into prior from mealdeck_private.amar_draws order by attempt desc limit 1;
 if prior.reference is distinct from p_previous or prior.claimed_at is not null then raise exception 'Refresh result'; end if;
 if p_action='claim' and prior.attempt is not null and now()<prior.drawn_at+interval '48 hours' then
  update mealdeck_private.amar_draws set claimed_at=now(),claimed_by=auth.uid() where attempt=prior.attempt;
  return prior.reference;
 end if;
 if p_action is distinct from 'draw' or now()<prior.drawn_at+interval '48 hours' then raise exception 'Action unavailable'; end if;
 select * into strict chosen from mealdeck_private.amar_entries e
 where not exists(select from mealdeck_private.amar_draws d where d.order_id=e.order_id)
 order by gen_random_uuid() limit 1;
 insert into mealdeck_private.amar_draws(attempt,order_id,reference,drawn_at,drawn_by)
 values(coalesce(prior.attempt,0)+1,chosen.order_id,chosen.reference,now(),auth.uid());
 return chosen.reference;
end $$;
revoke all on function public.mealdeck_my_amar_entry(uuid),public.mealdeck_amar_public(),
 public.mealdeck_ops_amar_entries(uuid,uuid),public.mealdeck_ops_draw_amar(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_amar_public() to anon,authenticated;
grant execute on function public.mealdeck_my_amar_entry(uuid),public.mealdeck_ops_amar_entries(uuid,uuid),
 public.mealdeck_ops_draw_amar(uuid,uuid,text,text) to authenticated;

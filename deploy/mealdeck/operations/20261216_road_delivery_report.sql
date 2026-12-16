-- Optional after road pricing, external bookings and recovery. Preserve the
-- existing board and its staff/MFA/scope checks before reading financials.
begin;
set local lock_timeout='5s';
do $guard$
begin
  if to_regnamespace('dishbee_private') is not null or not exists(
    select 1 from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1'
    and business_id is not null) or to_regclass('mealdeck_private.courier_booking_intents') is null
    then raise exception 'independent MealDeck booking register required'; end if;
end $guard$;
alter function public.mealdeck_ops_courier_booking_board(uuid,uuid)
  rename to mealdeck_ops_courier_booking_board_before_road;
revoke all on function public.mealdeck_ops_courier_booking_board_before_road(uuid,uuid)
  from public,anon,authenticated,service_role;

create function public.mealdeck_ops_courier_booking_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare board jsonb; summary jsonb;
begin
  board:=public.mealdeck_ops_courier_booking_board_before_road(p_tenant,p_location);
  select jsonb_build_object('orders',count(*),'free',count(*) filter(where o.delivery_pence=0),
    'fees',coalesce(sum(o.delivery_pence),0),
    'cost',coalesce(sum((b.quote->>'amountPence')::integer),0))
  into summary from mealdeck_private.courier_booking_intents b
  join public.orders o on o.id=b.order_id and o.tenant_id=b.tenant_id and o.location_id=b.location_id
  join mealdeck_private.local_driver_orders d on d.order_id=o.id
  join mealdeck_private.checkout_quotes q on q.id=d.quote_id
  where b.tenant_id=p_tenant and b.location_id=p_location and b.state='delivered'
    and b.provider='uber_direct' and q.road_snapshot is not null
    and o.paid_at>=now()-interval '7 days' and o.status<>'cancelled';
  return board||jsonb_build_object('roadSummary',summary);
end $$;
revoke all on function public.mealdeck_ops_courier_booking_board(uuid,uuid) from public,anon,service_role;
grant execute on function public.mealdeck_ops_courier_booking_board(uuid,uuid) to authenticated;
commit;

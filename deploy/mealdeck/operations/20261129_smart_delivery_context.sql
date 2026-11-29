-- Read-only courier comparison context for the independent MealDeck kitchen.
-- Run as its database owner after the owned-driver and courier-switchboard
-- extensions. This operation does not enable a provider or book a delivery.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.local_driver_orders') is null
    or to_regclass('mealdeck_private.driver_assignments') is null
    or to_regprocedure('mealdeck_ops_private.can_actor(uuid,uuid,uuid,text)') is null
    or to_regprocedure('mealdeck_private.courier_provider_enabled(uuid,uuid,text)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_smart_delivery_wrong_installation'; end if;
end $guard$;

-- Service transport verifies Auth and enrolled MFA before supplying p_actor.
-- The database independently verifies the current scoped staff permission.
-- Private addresses are returned only to the trusted server, never to the UI.
create or replace function public.mealdeck_smart_delivery_context(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.orders%rowtype; d mealdeck_private.local_driver_orders%rowtype;
  q mealdeck_private.local_driver_quotes%rowtype; p public.mealdeck_pass_orders%rowtype;
  packing jsonb; assignment text; drivers jsonb; providers jsonb; bags integer;
begin
  if p_actor is null or not exists(select 1 from auth.users u
    where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()))
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,'orders.status')
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_smart_delivery_forbidden' using errcode='42501'; end if;

  select * into o from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location;
  if not found or o.source<>'mealdeck' or o.fulfilment<>'delivery'
    or o.payment_status<>'paid' or o.status<>'ready' or o.currency<>'GBP'
    or o.paid_at is null or o.paid_at + interval '60 minutes'<=now()
    or mealdeck_ops_private.kds_release_evidence(o.id) is null
  then raise exception 'mealdeck_smart_delivery_order_not_ready'; end if;
  select * into d from mealdeck_private.local_driver_orders
    where order_id=o.id and tenant_id=p_tenant and location_id=p_location;
  if not found or d.driver_status<>'awaiting_driver'
  then raise exception 'mealdeck_smart_delivery_order_not_ready'; end if;
  select * into q from mealdeck_private.local_driver_quotes
    where quote_id=d.quote_id and tenant_id=p_tenant and location_id=p_location;
  if not found then raise exception 'mealdeck_smart_delivery_order_not_ready'; end if;
  select * into p from public.mealdeck_pass_orders where order_id=o.id;
  if not found or p.status not in ('sealed','ready_for_handoff')
  then raise exception 'mealdeck_smart_delivery_order_not_ready'; end if;
  select state into assignment from mealdeck_private.driver_assignments
    where order_id=o.id and tenant_id=p_tenant and location_id=p_location;
  -- A declined/expired offer still needs explicit existing workflow recovery.
  -- Comparison must not silently create a new courier after an earlier attempt.
  if assignment is not null then raise exception 'mealdeck_smart_delivery_booking_exists'; end if;
  select packing_plan into packing from mealdeck_private.checkout_quotes where id=d.quote_id;
  bags:=case when jsonb_typeof(packing->'bags')='array'
    then greatest(1,jsonb_array_length(packing->'bags')) else 1 end;

  select coalesce(jsonb_agg(jsonb_build_object(
    'driverId',r.user_id,'approved',r.enabled,'onShift',r.on_shift,
    'activeJobs',(select count(*)::integer from mealdeck_private.driver_assignments a
      join mealdeck_private.local_driver_orders l on l.order_id=a.order_id
      where a.driver_id=r.user_id
        and a.state in ('offered','assigned','at_kitchen','collected','at_customer','dropoff_reported')
        and (a.state<>'offered' or a.offered_until>now())
        and l.driver_status<>'delivered'),
    'observedAt',now()) order by r.user_id),'[]'::jsonb) into drivers
  from mealdeck_private.driver_roster r where r.tenant_id=p_tenant and r.location_id=p_location;
  select jsonb_agg(jsonb_build_object('provider',v.provider,
    'enabled',mealdeck_private.courier_provider_enabled(p_tenant,p_location,v.provider)) order by v.n)
    into providers from (values (1,'own_fleet'),(2,'uber_direct'),(3,'just_eat_go'),
      (4,'deliveroo_express'),(5,'stuart')) v(n,provider);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'orderId',o.id,'serverTime',now(),'deadlineAt',o.paid_at + interval '60 minutes',
    'address',q.address,'distanceMetres',q.distance_metres,'requiredBagCapacity',bags,
    'customerName',o.customer_name,'customerPhone',o.customer_phone,'customerEmail',o.customer_email,
    'drivers',drivers,'providers',providers);
end $$;
revoke all on function public.mealdeck_smart_delivery_context(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_smart_delivery_context(uuid,uuid,uuid,uuid) to service_role;
commit;

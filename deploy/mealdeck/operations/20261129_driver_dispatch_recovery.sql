-- Own-driver dispatch review and explicit expired/declined offer recovery.
-- Independent MealDeck only. This operation creates no assignment or provider
-- request and preserves the existing atomic offer/reoffer mutation and audit.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.driver_assignments') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regprocedure('mealdeck_private.paid_order_number(uuid)') is null
    or to_regprocedure('mealdeck_private.courier_provider_enabled(uuid,uuid,text)') is null
    or to_regprocedure('public.mealdeck_ops_driver_offer(uuid,uuid,uuid,uuid)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_driver_dispatch_wrong_installation'; end if;
end $guard$;

create index if not exists mealdeck_driver_offer_history_idx
  on public.mealdeck_ops_audit_log(tenant_id,location_id,entity_id,created_at desc,id desc)
  where entity_type='order' and action in ('driver.offer','driver.decline');

-- Current Auth identity and kitchen permissions come from the existing KDS
-- guard. A verified enrolled factor also requires the signed session's AAL2.
create or replace function mealdeck_private.driver_dispatch_assert_scope(p_tenant uuid,p_location uuid)
returns void language plpgsql stable security definer set search_path='' as $$
declare enrolled boolean; aal text;
begin
  perform mealdeck_ops_private.kds_assert_scope(p_tenant,p_location,'orders.status');
  if not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where id=p_location and tenant_id=p_tenant and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_driver_dispatch_forbidden' using errcode='42501'; end if;
  select exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified') into enrolled;
  aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if enrolled and aal<>'aal2'
  then raise exception 'mealdeck_driver_dispatch_mfa_required' using errcode='42501'; end if;
end $$;
revoke all on function mealdeck_private.driver_dispatch_assert_scope(uuid,uuid)
  from public,anon,authenticated,service_role;

-- The old top-level drivers/orders fields remain. Version 2 adds only reviewed
-- state, server time and safe offer history; no contacts or street addresses.
create or replace function public.mealdeck_ops_driver_dispatch_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare orders jsonb; truncated boolean;
begin
  perform mealdeck_private.driver_dispatch_assert_scope(p_tenant,p_location);
  with eligible as (
    select o.id,o.created_at,d.address->>'postcode' postcode,a.state,a.driver_id,
      a.version,a.offered_until,l.driver_status
    from public.orders o
    join mealdeck_private.local_driver_orders l on l.order_id=o.id
    join mealdeck_private.local_driver_quotes d on d.quote_id=l.quote_id
    join public.mealdeck_pass_orders p on p.order_id=o.id
    left join mealdeck_private.driver_assignments a on a.order_id=o.id
    where o.tenant_id=p_tenant and o.location_id=p_location
      and l.tenant_id=p_tenant and l.location_id=p_location
      and d.tenant_id=p_tenant and d.location_id=p_location
      and o.source='mealdeck' and o.fulfilment='delivery'
      and o.payment_status='paid' and o.status='ready'
      and l.driver_status='awaiting_driver'
      and p.status in ('sealed','ready_for_handoff')
      and mealdeck_ops_private.kds_release_evidence(o.id) is not null
      and o.created_at>now()-interval '24 hours'
    order by o.created_at,o.id limit 26
  ), visible as (
    select * from eligible order by created_at,id limit 25
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
      'jobId',v.id,'orderNumber',mealdeck_private.paid_order_number(v.id),
      'postcode',v.postcode,'assignment',v.state,'assignedDriver',v.driver_id,
      'assignmentVersion',v.version,'offeredUntil',v.offered_until,
      'driverStatus',v.driver_status,'createdAt',v.created_at,
      'history',coalesce((select jsonb_agg(jsonb_build_object(
          'eventId',h.id::text,'action',case h.action when 'driver.offer' then 'offered' else 'declined' end,
          'occurredAt',h.created_at,'version',case when h.next_value->>'version' ~ '^[1-9][0-9]{0,8}$'
            then (h.next_value->>'version')::integer else null end) order by h.created_at desc,h.id desc)
        from (select a.id,a.action,a.created_at,a.next_value from public.mealdeck_ops_audit_log a
          where a.tenant_id=p_tenant and a.location_id=p_location and a.entity_type='order'
            and a.entity_id=v.id and a.action in ('driver.offer','driver.decline')
          order by a.created_at desc,a.id desc limit 10) h),'[]'::jsonb),
      'historyTruncated',(select count(*)>10 from (select 1 from public.mealdeck_ops_audit_log a
        where a.tenant_id=p_tenant and a.location_id=p_location and a.entity_type='order'
          and a.entity_id=v.id and a.action in ('driver.offer','driver.decline') limit 11) h)
    ) order by v.created_at,v.id) from visible v),'[]'::jsonb),
    (select count(*)>25 from eligible) into orders,truncated;
  return jsonb_build_object('version',2,'tenantId',p_tenant,'locationId',p_location,'serverTime',now(),
    'ownFleetEnabled',mealdeck_private.courier_provider_enabled(p_tenant,p_location,'own_fleet'),
    'ordersTruncated',truncated,'orders',orders,
    'drivers',coalesce((select jsonb_agg(jsonb_build_object(
      'driverId',r.user_id,'name',r.display_name,'onShift',r.on_shift,'enabled',r.enabled,
      'activeJobs',(select count(*)::integer from mealdeck_private.driver_assignments a
        join mealdeck_private.local_driver_orders l on l.order_id=a.order_id
        where a.driver_id=r.user_id
          and a.state in ('offered','assigned','at_kitchen','collected','at_customer','dropoff_reported')
          and (a.state<>'offered' or a.offered_until>now()) and l.driver_status<>'delivered')
    ) order by r.display_name,r.user_id) from mealdeck_private.driver_roster r
      where r.tenant_id=p_tenant and r.location_id=p_location),'[]'::jsonb));
end $$;

-- Identical order/roster locks, readiness, offer expiry, audit and upsert from
-- the original dispatch RPC. Only its entry authorization gains enrolled MFA.
create or replace function public.mealdeck_ops_driver_offer(
  p_tenant uuid,p_location uuid,p_order uuid,p_driver uuid
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare r mealdeck_private.driver_roster%rowtype;
  o public.orders%rowtype; d mealdeck_private.local_driver_orders%rowtype;
  p public.mealdeck_pass_orders%rowtype; a mealdeck_private.driver_assignments%rowtype;
  new_version integer;
begin
  perform mealdeck_private.driver_dispatch_assert_scope(p_tenant,p_location);
  select * into r from mealdeck_private.driver_roster where user_id=p_driver
    and tenant_id=p_tenant and location_id=p_location for update;
  if not found or not r.enabled or not r.on_shift
    then raise exception 'mealdeck_driver_unavailable'; end if;
  if exists(select 1 from mealdeck_private.driver_assignments a2
      join mealdeck_private.local_driver_orders d2 on d2.order_id=a2.order_id
      where a2.driver_id=p_driver
        and a2.state in ('offered','assigned','at_kitchen','collected','at_customer','dropoff_reported')
        and (a2.state<>'offered' or a2.offered_until>now())
        and d2.driver_status<>'delivered')
  then raise exception 'mealdeck_driver_busy'; end if;
  select * into o from public.orders where id=p_order and tenant_id=p_tenant
    and location_id=p_location and source='mealdeck' and fulfilment='delivery' for update;
  select * into d from mealdeck_private.local_driver_orders where order_id=p_order for update;
  select * into p from public.mealdeck_pass_orders where order_id=p_order for update;
  if o.id is null or d.order_id is null or p.order_id is null
    or d.tenant_id<>p_tenant or d.location_id<>p_location
    or d.driver_status<>'awaiting_driver' or o.payment_status<>'paid'
    or o.status<>'ready' or p.status not in ('sealed','ready_for_handoff')
    or mealdeck_ops_private.kds_release_evidence(p_order) is null
  then raise exception 'mealdeck_driver_kitchen_not_ready'; end if;
  select * into a from mealdeck_private.driver_assignments where order_id=p_order for update;
  if found and a.state not in ('declined','offered')
    then raise exception 'mealdeck_driver_busy'; end if;
  if found and a.state='offered' and a.offered_until>now()
    then raise exception 'mealdeck_driver_busy'; end if;
  new_version:=coalesce(a.version,0)+1;
  insert into mealdeck_private.driver_assignments
    (order_id,tenant_id,location_id,driver_id,state,version,offered_until)
    values(p_order,p_tenant,p_location,p_driver,'offered',new_version,now()+interval '2 minutes')
    on conflict(order_id) do update set driver_id=excluded.driver_id,
      state='offered',version=excluded.version,offered_until=excluded.offered_until,
      updated_at=now();
  insert into public.mealdeck_ops_audit_log
    (tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'driver.offer','order',p_order,
      jsonb_build_object('driverId',p_driver,'version',new_version));
  return jsonb_build_object('ok',true,'jobId',p_order,'version',new_version);
end $$;

revoke all on function public.mealdeck_ops_driver_dispatch_board(uuid,uuid),
  public.mealdeck_ops_driver_offer(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_driver_dispatch_board(uuid,uuid),
  public.mealdeck_ops_driver_offer(uuid,uuid,uuid,uuid) to authenticated;
commit;

-- Reviewed manual operation for the independent MealDeck database only.
-- Install after marketplace_kitchen_preparation. This adds saved reads only:
-- no existing board, provider command, source order or commissioning is changed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.marketplace_preparation_state') is null
    or to_regclass('mealdeck_private.marketplace_ready_commands') is null
    or to_regprocedure('mealdeck_ops_private.can_actor(uuid,uuid,uuid,text)') is null
    or to_regprocedure('mealdeck_private.marketplace_native_action_metadata(uuid,uuid)') is null
    or to_regprocedure('mealdeck_private.marketplace_preparation_metadata(uuid,uuid)') is null
    or to_regprocedure('mealdeck_private.marketplace_courier_safe(uuid)') is null
  then raise exception 'mealdeck_marketplace_history_wrong_installation'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_marketplace_history_wrong_installation'; end if;
end $guard$;

-- The active-board indexes deliberately omit some historical rows. These full
-- indexes retain a stable read boundary even after cancellation or withdrawal.
create index if not exists marketplace_orders_saved_history
  on mealdeck_private.marketplace_orders(tenant_id,location_id,received_at desc,id desc);
create index if not exists marketplace_orders_saved_reference
  on mealdeck_private.marketplace_orders(tenant_id,location_id,display_reference,received_at desc,id desc);

create or replace function public.mealdeck_marketplace_history(
  p_actor uuid,p_tenant uuid,p_location uuid,p_action text,p_platform text,p_view text,
  p_reference text,p_cursor jsonb,p_order uuid
) returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  v_now timestamptz:=now(); v_reference text; v_before timestamptz; v_before_id uuid;
  v_rows jsonb:='[]'::jsonb; v_next jsonb; v_more boolean:=false; v_count integer:=0;
  v_reasons jsonb; v_native jsonb; v_preparation jsonb; v_order jsonb; r record;
begin
  -- Only the same-origin server route may supply an actor after current Auth
  -- verification and enrolled MFA. Caller JSON/JWT claims never select authority.
  if current_setting('role',true) is distinct from 'service_role' or p_actor is null
    or not exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=v_now))
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,'orders.read')
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_marketplace_history_forbidden' using errcode='42501'; end if;

  if p_action is null or p_action not in ('list','detail')
    or (p_action='list' and (p_platform is null or p_platform not in ('all','deliveroo','uber_eats','just_eat')
      or p_view is null or p_view not in ('needs_checking','completed','all') or p_order is not null))
    or (p_action='detail' and (p_order is null or p_platform is not null or p_view is not null
      or p_reference is not null or p_cursor is not null))
  then raise exception 'mealdeck_marketplace_history_invalid_request' using errcode='22023'; end if;

  if p_reference is not null then
    v_reference:=btrim(p_reference);
    -- Match the public Unicode Cc/Cf/Zl/Zp rejection independently of database
    -- locale. At most 80 characters are examined; names remain literal text.
    if length(v_reference) not between 1 and 80 or exists(
      select 1 from generate_series(1,length(v_reference)) n
      cross join (values (0,31),(127,159),(173,173),(1536,1541),(1564,1564),(1757,1757),
        (1807,1807),(2192,2193),(2274,2274),(6158,6158),(8203,8207),(8232,8238),
        (8288,8292),(8294,8303),(65279,65279),(65529,65531),(69821,69821),(69837,69837),
        (78896,78911),(113824,113827),(119155,119162),(917505,917505),(917536,917631)) banned(lo,hi)
      where ascii(substr(v_reference,n,1)) between banned.lo and banned.hi)
    then raise exception 'mealdeck_marketplace_history_invalid_request' using errcode='22023'; end if;
  end if;
  if p_cursor is not null then
    if jsonb_typeof(p_cursor) is distinct from 'object'
      or not(p_cursor ?& array['receivedAt','orderId'])
      or p_cursor-array['receivedAt','orderId']<>'{}'::jsonb
      or jsonb_typeof(p_cursor->'receivedAt') is distinct from 'string'
      or jsonb_typeof(p_cursor->'orderId') is distinct from 'string'
      or length(p_cursor->>'receivedAt')>64
      or (p_cursor->>'receivedAt') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'
      or (p_cursor->>'orderId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then raise exception 'mealdeck_marketplace_history_invalid_request' using errcode='22023'; end if;
    begin
      v_before:=(p_cursor->>'receivedAt')::timestamptz;
      v_before_id:=(p_cursor->>'orderId')::uuid;
    exception when others then
      raise exception 'mealdeck_marketplace_history_invalid_request' using errcode='22023';
    end;
    if not isfinite(v_before) or v_before>v_now
    then raise exception 'mealdeck_marketplace_history_invalid_request' using errcode='22023'; end if;
  end if;

  if p_action='list' then
    -- Limit before JSON construction. No OFFSET, count-all, mutable priority
    -- ordering, active-board cap or terminal age cutoff applies to this read.
    for r in
      select o.id,o.received_at,o.placed_at,o.display_reference,o.platform_state,o.fulfilment,
        o.total_pence,o.revision,o.hold_reason,c.platform,s.name station_name,b.name brand_name,
        coalesce(p.revision,0) preparation_revision,
        case when a.status='sending' and a.dispatch_claimed_at<v_now-interval '30 seconds'
          then 'needs_checking' else a.status end acceptance_status,
        ready.status ready_status
      from mealdeck_private.marketplace_orders o
      join mealdeck_private.marketplace_connectors c on c.id=o.connector_id
        and c.tenant_id=p_tenant and c.location_id=p_location
      join public.kitchen_stations s on s.id=c.station_id
        and s.tenant_id=p_tenant and s.location_id=p_location
      left join public.tenant_brands b on b.id=c.brand_id and b.tenant_id=p_tenant
      left join mealdeck_private.marketplace_native_commands a on a.order_id=o.id and a.connector_id=c.id
      left join mealdeck_private.marketplace_preparation_state p on p.order_id=o.id and p.connector_id=c.id
      left join mealdeck_private.marketplace_ready_commands ready on ready.order_id=o.id and ready.connector_id=c.id
      where o.tenant_id=p_tenant and o.location_id=p_location
        and (p_platform='all' or c.platform=p_platform)
        and (v_reference is null or o.display_reference=v_reference)
        and (v_before is null or (o.received_at,o.id)<(v_before,v_before_id))
        and (p_view='all' or (p_view='completed' and o.platform_state in ('handed_over','cancelled'))
          or (p_view='needs_checking' and (o.hold_reason is not null
            or a.status<>'confirmed' or ready.status<>'acknowledged')))
      order by o.received_at desc,o.id desc limit 26
    loop
      v_count:=v_count+1;
      if v_count>25 then v_more:=true; exit; end if;
      v_reasons:=to_jsonb(array_remove(array[
        case when r.hold_reason is not null then 'source_held' end,
        case when r.acceptance_status<>'confirmed' then 'acceptance_unconfirmed' end,
        case when r.ready_status<>'acknowledged' then 'ready_unconfirmed' end
      ]::text[],null));
      v_rows:=v_rows||jsonb_build_array(jsonb_build_object(
        'orderId',r.id,'platform',r.platform,'displayReference',r.display_reference,
        'stationName',r.station_name,'brandName',r.brand_name,'platformState',r.platform_state,
        'fulfilment',r.fulfilment,'placedAt',r.placed_at,'receivedAt',r.received_at,
        'totalPence',r.total_pence,'revision',r.revision,'preparationRevision',r.preparation_revision,
        'acceptanceStatus',r.acceptance_status,'readySignalStatus',r.ready_status,'reviewReasons',v_reasons));
      v_next:=jsonb_build_object('receivedAt',r.received_at,'orderId',r.id);
    end loop;
    return jsonb_build_object('version',1,'action','list','readOnly',true,
      'tenantId',p_tenant,'locationId',p_location,'checkedAt',v_now,
      'platform',p_platform,'view',p_view,'reference',v_reference,'pageSize',25,
      'rows',v_rows,'hasMore',v_more,'nextCursor',case when v_more then v_next end);
  end if;

  select o.*,c.platform,c.station_id,c.brand_id,c.observe_enabled,
    s.name station_name,b.name brand_name into r
  from mealdeck_private.marketplace_orders o
  join mealdeck_private.marketplace_connectors c on c.id=o.connector_id
    and c.tenant_id=p_tenant and c.location_id=p_location
  join public.kitchen_stations s on s.id=c.station_id
    and s.tenant_id=p_tenant and s.location_id=p_location
  left join public.tenant_brands b on b.id=c.brand_id and b.tenant_id=p_tenant
  where o.id=p_order and o.tenant_id=p_tenant and o.location_id=p_location;
  if not found then raise exception 'mealdeck_marketplace_history_order_unavailable'; end if;

  -- Metadata is saved evidence only. Explicit overrides stay false even for
  -- an owner viewing a currently commissioned, otherwise actionable order.
  v_native:=mealdeck_private.marketplace_native_action_metadata(p_actor,r.id)
    ||jsonb_build_object('can_accept',false,'can_refresh',false,'refresh_mode','unsupported');
  v_preparation:=mealdeck_private.marketplace_preparation_metadata(p_actor,r.id)
    ||jsonb_build_object('can_update',false,'can_send_ready',false);
  v_reasons:=to_jsonb(array_remove(array[
    case when r.hold_reason is not null then 'source_held' end,
    case when v_native->'acceptance'->>'status'<>'confirmed' then 'acceptance_unconfirmed' end,
    case when v_preparation->'ready_signal'->>'status'<>'acknowledged' then 'ready_unconfirmed' end
  ]::text[],null));
  v_order:=jsonb_build_object('order_id',r.id,'connector_id',r.connector_id,
    'station_id',r.station_id,'station_name',r.station_name,'brand_id',r.brand_id,'brand_name',r.brand_name,
    'marketplace',jsonb_build_object('platform',r.platform,'display_reference',r.display_reference,
      'platform_state',r.platform_state,'confirmed_at',r.observed_at,
      'sync_state',case when r.hold_reason is not null then 'needs_checking'
        when not r.observe_enabled then 'unconfigured' else 'idle' end,
      'pending_action',null,'capabilities',jsonb_build_object('accept',false,'preparing',false,'ready',false,'handover',false)),
    'fulfilment',r.fulfilment,'payment_responsibility','platform','payment_status',r.payment_status,
    'currency',r.currency,'total_pence',r.total_pence,'not_before',r.not_before,'kitchen_eligible',false,
    'preparation_requires_confirmation',r.platform='deliveroo' and coalesce(r.preparation_requires_confirmation,true),
    'native_actions',v_native,'preparation',v_preparation,
    'courier_evidence',mealdeck_private.marketplace_courier_safe(r.id),
    'placed_at',r.placed_at,'received_at',r.received_at,'hold_reason',r.hold_reason,'revision',r.revision,
    'items',r.snapshot->'items','notes',r.notes);
  return jsonb_build_object('version',1,'action','detail','readOnly',true,
    'tenantId',p_tenant,'locationId',p_location,'checkedAt',v_now,'order',v_order,'reviewReasons',v_reasons);
end $$;

revoke all on function public.mealdeck_marketplace_history(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_marketplace_history(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)
  to service_role;
commit;

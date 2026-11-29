-- Durable, one-shot external courier requests for the independent MealDeck kitchen.
-- Source-only operation. Install as the verified database owner after the owned
-- driver, courier switchboard and smart-delivery context operations. No provider
-- is enabled and no provider request is sent by this operation.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.driver_assignments') is null
    or to_regprocedure('public.mealdeck_smart_delivery_context(uuid,uuid,uuid,uuid)') is null
    or to_regprocedure('public.mealdeck_ops_kds_transition_local_driver(uuid,uuid,uuid,text,text)') is null
    or to_regprocedure('mealdeck_private.paid_order_number(uuid)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_courier_booking_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.courier_booking_intents (
  attempt_id uuid primary key,
  order_id uuid not null unique references mealdeck_private.local_driver_orders(order_id),
  tenant_id uuid not null,
  location_id uuid not null,
  provider text not null check(provider in ('uber_direct','just_eat_go')),
  account text not null check(account ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$'),
  live boolean not null,
  reference text not null unique check(reference='md_'||replace(attempt_id::text,'-','')),
  context jsonb not null check(jsonb_typeof(context)='object'),
  quote jsonb not null check(jsonb_typeof(quote)='object'),
  request jsonb not null check(jsonb_typeof(request)='object' and octet_length(request::text)<=32768),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  state text not null default 'prepared' check(state in
    ('prepared','submitting','uncertain','booked','rejected','delivered','cancelled','returning','returned','failed')),
  provider_status text not null default 'unknown' check(provider_status in
    ('created','pickup','dropoff','delivered','cancelled','returning','returned','failed','unknown')),
  provider_booking_id text check(provider_booking_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  version integer not null default 1 check(version>0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  last_observed_at timestamptz,
  last_verified_at timestamptz,
  last_result jsonb,
  check((state='prepared')=(claimed_at is null)),
  check(state not in ('booked','delivered','cancelled','returning','returned','failed')
    or (provider_booking_id is not null and last_verified_at is not null))
);
create index if not exists courier_booking_scope_updated_idx
  on mealdeck_private.courier_booking_intents(tenant_id,location_id,updated_at desc,attempt_id);
create unique index if not exists courier_booking_provider_id_idx
  on mealdeck_private.courier_booking_intents(provider,account,live,provider_booking_id)
  where provider_booking_id is not null;
create unique index if not exists courier_booking_provider_quote_idx
  on mealdeck_private.courier_booking_intents(provider,account,live,(quote->>'quoteId'));
alter table mealdeck_private.courier_booking_intents enable row level security;
revoke all on mealdeck_private.courier_booking_intents from public,anon,authenticated,service_role;

create or replace function mealdeck_private.courier_booking_assert_scope(
  p_actor uuid,p_tenant uuid,p_location uuid,p_permission text default 'orders.status'
) returns void language plpgsql stable security definer set search_path='' as $$
begin
  if p_actor is null or p_permission not in ('orders.read','orders.status')
    or not exists(select 1 from auth.users u where u.id=p_actor
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
    or not mealdeck_ops_private.can_actor(p_actor,p_tenant,p_location,p_permission)
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_courier_booking_forbidden' using errcode='42501'; end if;
end $$;

-- No release/retry RPC exists. Even a rejected, cancelled or uncertain intent
-- keeps its original immutable identity until a separately reviewed recovery.
create or replace function mealdeck_private.courier_booking_immutable_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then raise exception 'mealdeck_courier_booking_immutable'; end if;
  if row(new.attempt_id,new.order_id,new.tenant_id,new.location_id,new.provider,new.account,
      new.live,new.reference,new.context,new.quote,new.request,new.request_sha256,new.created_by,new.created_at)
    is distinct from row(old.attempt_id,old.order_id,old.tenant_id,old.location_id,old.provider,old.account,
      old.live,old.reference,old.context,old.quote,old.request,old.request_sha256,old.created_by,old.created_at)
    or (old.claimed_at is not null and new.claimed_at is distinct from old.claimed_at)
    or (old.provider_booking_id is not null and new.provider_booking_id is distinct from old.provider_booking_id)
  then raise exception 'mealdeck_courier_booking_immutable'; end if;
  return new;
end $$;
drop trigger if exists courier_booking_immutable on mealdeck_private.courier_booking_intents;
create trigger courier_booking_immutable before update or delete on mealdeck_private.courier_booking_intents
  for each row execute function mealdeck_private.courier_booking_immutable_guard();

-- Both ownership paths serialize on the canonical order row. Existing own-driver
-- offers already lock this row; the trigger also protects all later write paths.
create or replace function mealdeck_private.courier_booking_own_driver_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.orders where id=new.order_id for update;
  if exists(select 1 from mealdeck_private.courier_booking_intents where order_id=new.order_id)
  then raise exception 'mealdeck_courier_booking_exists'; end if;
  return new;
end $$;
drop trigger if exists courier_booking_own_driver_exclusion on mealdeck_private.driver_assignments;
create trigger courier_booking_own_driver_exclusion before insert or update on mealdeck_private.driver_assignments
  for each row execute function mealdeck_private.courier_booking_own_driver_guard();

create or replace function mealdeck_private.courier_booking_external_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.orders where id=new.order_id and tenant_id=new.tenant_id
    and location_id=new.location_id and source='mealdeck' and fulfilment='delivery' for update;
  if not found or exists(select 1 from mealdeck_private.driver_assignments where order_id=new.order_id)
  then raise exception 'mealdeck_courier_booking_exists'; end if;
  return new;
end $$;
drop trigger if exists courier_booking_external_exclusion on mealdeck_private.courier_booking_intents;
create trigger courier_booking_external_exclusion before insert on mealdeck_private.courier_booking_intents
  for each row execute function mealdeck_private.courier_booking_external_guard();

create or replace function mealdeck_private.courier_booking_context(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_allowed_attempt uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.orders%rowtype; d mealdeck_private.local_driver_orders%rowtype;
  q mealdeck_private.local_driver_quotes%rowtype; p public.mealdeck_pass_orders%rowtype;
  packing jsonb; drivers jsonb; providers jsonb; bags integer;
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  if exists(select 1 from mealdeck_private.courier_booking_intents b where b.order_id=p_order
    and b.tenant_id=p_tenant and b.location_id=p_location
    and (p_allowed_attempt is null or b.attempt_id<>p_allowed_attempt))
  then raise exception 'mealdeck_smart_delivery_booking_exists'; end if;
  select * into o from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location;
  if not found or o.source<>'mealdeck' or o.fulfilment<>'delivery'
    or o.payment_status<>'paid' or o.status<>'ready' or o.currency<>'GBP'
    or o.paid_at is null or o.paid_at+interval '60 minutes'<=now()
    or mealdeck_ops_private.kds_release_evidence(o.id) is null
    or not mealdeck_ops_private.kds_routing_complete(o.id)
    or mealdeck_ops_private.kds_preparation_status(o.id)<>'ready'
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
  if exists(select 1 from mealdeck_private.driver_assignments where order_id=o.id)
  then raise exception 'mealdeck_smart_delivery_booking_exists'; end if;
  select packing_plan into packing from mealdeck_private.checkout_quotes where id=d.quote_id;
  bags:=case when jsonb_typeof(packing->'bags')='array'
    then greatest(1,jsonb_array_length(packing->'bags')) else 1 end;
  select coalesce(jsonb_agg(jsonb_build_object(
    'driverId',r.user_id,'approved',r.enabled,'onShift',r.on_shift,
    'activeJobs',(select count(*)::integer from mealdeck_private.driver_assignments a
      join mealdeck_private.local_driver_orders l on l.order_id=a.order_id
      where a.driver_id=r.user_id
        and a.state in ('offered','assigned','at_kitchen','collected','at_customer','dropoff_reported')
        and (a.state<>'offered' or a.offered_until>now()) and l.driver_status<>'delivered'),
    'observedAt',now()) order by r.user_id),'[]'::jsonb) into drivers
    from mealdeck_private.driver_roster r where r.tenant_id=p_tenant and r.location_id=p_location;
  select jsonb_agg(jsonb_build_object('provider',v.provider,
    'enabled',mealdeck_private.courier_provider_enabled(p_tenant,p_location,v.provider)) order by v.n)
    into providers from (values (1,'own_fleet'),(2,'uber_direct'),(3,'just_eat_go'),
      (4,'deliveroo_express'),(5,'stuart')) v(n,provider);
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'orderId',o.id,
    'serverTime',now(),'deadlineAt',o.paid_at+interval '60 minutes','address',q.address,
    'distanceMetres',q.distance_metres,'requiredBagCapacity',bags,
    'customerName',o.customer_name,'customerPhone',o.customer_phone,'customerEmail',o.customer_email,
    'drivers',drivers,'providers',providers);
end $$;

create or replace function public.mealdeck_smart_delivery_context(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid
) returns jsonb language sql stable security definer set search_path='' as $$
  select mealdeck_private.courier_booking_context(p_actor,p_tenant,p_location,p_order,null)
$$;

create or replace function mealdeck_private.courier_booking_snapshot(p_context jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('address',p_context->'address','distanceMetres',p_context->'distanceMetres',
    'requiredBagCapacity',p_context->'requiredBagCapacity','customerName',p_context->'customerName',
    'customerPhone',p_context->'customerPhone','customerEmail',p_context->'customerEmail',
    'deadlineAt',p_context->'deadlineAt')
$$;

create or replace function mealdeck_private.courier_booking_snapshot_matches(p_expected jsonb,p_actual jsonb)
returns boolean language plpgsql stable set search_path='' as $$
begin
  return coalesce(jsonb_typeof(p_expected)='object'
    and (p_expected-'deadlineAt')=(p_actual-'deadlineAt')
    and (p_expected->>'deadlineAt')::timestamptz=(p_actual->>'deadlineAt')::timestamptz,false);
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;

create or replace function mealdeck_private.courier_booking_safe(p_attempt uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('attemptId',b.attempt_id,'orderId',b.order_id,'provider',b.provider,
    'state',b.state,'providerStatus',b.provider_status,'version',b.version,
    'amountPence',(b.quote->>'amountPence')::integer,'currency','GBP',
    'createdAt',b.created_at,'updatedAt',b.updated_at,'lastVerifiedAt',b.last_verified_at,
    'reference',b.reference,'providerBookingId',b.provider_booking_id,
    'orderNumber',mealdeck_private.paid_order_number(b.order_id))
  from mealdeck_private.courier_booking_intents b where b.attempt_id=p_attempt
$$;

create or replace function mealdeck_private.courier_booking_internal(p_attempt uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('booking',mealdeck_private.courier_booking_safe(b.attempt_id),
    'context',b.context,'quote',b.quote,'request',b.request,'account',b.account,
    'live',b.live,'reference',b.reference,'providerBookingId',b.provider_booking_id)
  from mealdeck_private.courier_booking_intents b where b.attempt_id=p_attempt
$$;

create or replace function public.mealdeck_courier_booking_get(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare attempt uuid;
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  select attempt_id into attempt from mealdeck_private.courier_booking_intents
    where order_id=p_order and tenant_id=p_tenant and location_id=p_location;
  return mealdeck_private.courier_booking_internal(attempt);
end $$;

create or replace function public.mealdeck_courier_booking_prepare(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_attempt uuid,
  p_provider text,p_account text,p_live boolean,p_expected_context jsonb,p_quote jsonb,p_request jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype; current_context jsonb;
  quoted_at timestamptz; expires_at timestamptz; amount bigint; pickup integer; delivery integer;
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  if p_order is null or p_attempt is null then raise exception 'mealdeck_courier_booking_invalid'; end if;
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  if not found then raise exception 'mealdeck_smart_delivery_order_not_ready'; end if;
  select * into b from mealdeck_private.courier_booking_intents where order_id=p_order for update;
  if found then
    if b.attempt_id=p_attempt and (b.provider is distinct from p_provider
      or b.account is distinct from p_account or b.live is distinct from p_live
      or not mealdeck_private.courier_booking_snapshot_matches(p_expected_context,b.context)
      or b.quote is distinct from p_quote or b.request is distinct from p_request)
    then raise exception 'mealdeck_courier_booking_conflict'; end if;
    return mealdeck_private.courier_booking_internal(b.attempt_id)||jsonb_build_object('created',false);
  end if;
  if p_provider is null or p_provider not in ('uber_direct','just_eat_go')
    or p_account is null or p_account !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$' or p_live is null
    or jsonb_typeof(p_quote) is distinct from 'object'
    or jsonb_typeof(p_request) is distinct from 'object' or p_request='{}'::jsonb
    or octet_length(p_request::text)>32768 or octet_length(p_quote::text)>4096
    or p_quote->>'quoteId' is null or p_quote->>'quoteId' !~ '^[A-Za-z0-9_-]{1,80}$'
    or p_quote->>'currency' is distinct from 'GBP' or p_quote->>'priceBasis' is distinct from 'all_in'
    or p_quote->>'addressFingerprint' is null or p_quote->>'addressFingerprint' !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_quote->'amountPence') is distinct from 'number' or p_quote->>'amountPence' !~ '^[0-9]{1,10}$'
    or jsonb_typeof(p_quote->'pickupMinutes') is distinct from 'number' or p_quote->>'pickupMinutes' !~ '^[0-9]{1,3}$'
    or jsonb_typeof(p_quote->'estimatedMinutes') is distinct from 'number' or p_quote->>'estimatedMinutes' !~ '^[0-9]{1,3}$'
    or exists(select 1 from jsonb_object_keys(p_quote) k where k not in
      ('quoteId','quotedAt','expiresAt','amountPence','currency','priceBasis','pickupMinutes','estimatedMinutes','addressFingerprint'))
  then raise exception 'mealdeck_courier_booking_invalid'; end if;
  begin
    quoted_at:=(p_quote->>'quotedAt')::timestamptz; expires_at:=(p_quote->>'expiresAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow
    then raise exception 'mealdeck_courier_booking_invalid'; end;
  amount:=(p_quote->>'amountPence')::bigint;
  pickup:=(p_quote->>'pickupMinutes')::integer; delivery:=(p_quote->>'estimatedMinutes')::integer;
  if amount>100000 or delivery<1 or delivery>360 or pickup>delivery
    or quoted_at is null or expires_at is null or not isfinite(quoted_at) or not isfinite(expires_at)
    or quoted_at>now()+interval '5 seconds' or quoted_at<now()-interval '5 minutes'
    or expires_at<=now()+interval '10 seconds' or expires_at>quoted_at+interval '30 minutes'
  then raise exception 'mealdeck_courier_booking_quote_invalid'; end if;
  if not mealdeck_private.courier_provider_enabled(p_tenant,p_location,p_provider)
  then raise exception 'mealdeck_courier_booking_disabled'; end if;
  perform 1 from mealdeck_private.local_driver_orders where order_id=p_order for update;
  perform 1 from public.mealdeck_pass_orders where order_id=p_order for update;
  perform 1 from mealdeck_private.local_driver_quotes q join mealdeck_private.local_driver_orders d
    on d.quote_id=q.quote_id where d.order_id=p_order for update of q;
  perform 1 from mealdeck_private.checkout_quotes q join mealdeck_private.local_driver_orders d
    on d.quote_id=q.id where d.order_id=p_order for update of q;
  current_context:=mealdeck_private.courier_booking_snapshot(
    mealdeck_private.courier_booking_context(p_actor,p_tenant,p_location,p_order,null));
  if not mealdeck_private.courier_booking_snapshot_matches(p_expected_context,current_context)
    or now()+make_interval(mins=>delivery)>(current_context->>'deadlineAt')::timestamptz
  then raise exception 'mealdeck_courier_booking_context_changed'; end if;
  insert into mealdeck_private.courier_booking_intents
    (attempt_id,order_id,tenant_id,location_id,provider,account,live,reference,context,quote,request,request_sha256,created_by)
    values(p_attempt,p_order,p_tenant,p_location,p_provider,p_account,p_live,
      'md_'||replace(p_attempt::text,'-',''),current_context,p_quote,p_request,
      encode(sha256(convert_to(p_request::text,'UTF8')),'hex'),p_actor);
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,p_actor,'courier.booking.prepare','order',p_order,
      jsonb_build_object('attemptId',p_attempt,'provider',p_provider,'amountPence',amount));
  return mealdeck_private.courier_booking_internal(p_attempt)||jsonb_build_object('created',true);
end $$;

create or replace function public.mealdeck_courier_booking_claim(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_attempt uuid
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype; current_context jsonb;
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  select * into b from mealdeck_private.courier_booking_intents
    where order_id=p_order and tenant_id=p_tenant and location_id=p_location and attempt_id=p_attempt for update;
  if not found then raise exception 'mealdeck_courier_booking_conflict'; end if;
  if b.state<>'prepared' then
    return mealdeck_private.courier_booking_internal(p_attempt)||jsonb_build_object('submit',false);
  end if;
  if not mealdeck_private.courier_provider_enabled(p_tenant,p_location,b.provider)
  then raise exception 'mealdeck_courier_booking_disabled'; end if;
  if (b.quote->>'expiresAt')::timestamptz<=now()+interval '10 seconds'
    or (b.quote->>'quotedAt')::timestamptz<now()-interval '5 minutes'
  then raise exception 'mealdeck_courier_booking_quote_expired'; end if;
  perform 1 from mealdeck_private.local_driver_orders where order_id=p_order for update;
  perform 1 from public.mealdeck_pass_orders where order_id=p_order for update;
  perform 1 from mealdeck_private.local_driver_quotes q join mealdeck_private.local_driver_orders d
    on d.quote_id=q.quote_id where d.order_id=p_order for update of q;
  perform 1 from mealdeck_private.checkout_quotes q join mealdeck_private.local_driver_orders d
    on d.quote_id=q.id where d.order_id=p_order for update of q;
  current_context:=mealdeck_private.courier_booking_snapshot(
    mealdeck_private.courier_booking_context(p_actor,p_tenant,p_location,p_order,p_attempt));
  if not mealdeck_private.courier_booking_snapshot_matches(b.context,current_context)
    or now()+make_interval(mins=>(b.quote->>'estimatedMinutes')::integer)>(current_context->>'deadlineAt')::timestamptz
  then raise exception 'mealdeck_courier_booking_context_changed'; end if;
  update mealdeck_private.courier_booking_intents set state='submitting',claimed_at=now(),updated_at=now(),version=version+1
    where attempt_id=p_attempt;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,p_actor,'courier.booking.claim','order',p_order,
      jsonb_build_object('attemptId',p_attempt,'provider',b.provider));
  return mealdeck_private.courier_booking_internal(p_attempt)||jsonb_build_object('submit',true);
end $$;

create or replace function public.mealdeck_courier_booking_record(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_attempt uuid,
  p_expected_version integer,p_account text,p_live boolean,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype; observed timestamptz;
  outcome text; status text; booking_id text; next_state text;
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  perform 1 from public.orders where id=p_order and tenant_id=p_tenant and location_id=p_location for update;
  select * into b from mealdeck_private.courier_booking_intents
    where order_id=p_order and tenant_id=p_tenant and location_id=p_location and attempt_id=p_attempt for update;
  if not found or b.version is distinct from p_expected_version or b.account is distinct from p_account
    or b.live is distinct from p_live or b.state='prepared'
  then raise exception 'mealdeck_courier_booking_conflict'; end if;
  outcome:=p_result->>'outcome'; status:=p_result->>'providerStatus'; booking_id:=p_result->>'providerBookingId';
  if jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text)>4096
    or p_result->>'source' is null or p_result->>'source' not in ('create','status')
    or outcome is null or outcome not in ('verified','uncertain','rejected')
    or status is null or status not in ('created','pickup','dropoff','delivered','cancelled','returning','returned','failed','unknown')
    or p_result->>'reference' is distinct from b.reference or p_result->>'quoteId' is distinct from b.quote->>'quoteId'
    or (booking_id is not null and booking_id !~ '^[A-Za-z0-9_-]{1,128}$')
    or (p_result->>'reason' is not null and p_result->>'reason' !~ '^[a-z][a-z0-9_]{0,79}$')
    or exists(select 1 from jsonb_object_keys(p_result) k where k not in
      ('source','outcome','providerBookingId','providerStatus','observedAt','reference','quoteId','reason'))
    or (outcome='verified' and (booking_id is null or status='unknown'))
    or (outcome<>'verified' and status<>'unknown')
    or (outcome='rejected' and (p_result->>'source'<>'create' or b.state<>'submitting'
      or b.provider_booking_id is not null or booking_id is not null))
    or (b.provider_booking_id is not null and booking_id is not null and booking_id<>b.provider_booking_id)
    or (p_result->>'source'='create' and b.state<>'submitting')
    or (status='delivered' and p_result->>'source'<>'status')
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  begin observed:=(p_result->>'observedAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow
    then raise exception 'mealdeck_courier_booking_result_invalid'; end;
  if observed is null or not isfinite(observed) or observed>now()+interval '5 seconds'
    or observed<now()-interval '5 minutes' or observed<b.claimed_at-interval '5 seconds'
    or (b.last_observed_at is not null and observed<b.last_observed_at)
  then raise exception 'mealdeck_courier_booking_result_stale'; end if;
  next_state:=case when outcome='uncertain' then 'uncertain' when outcome='rejected' then 'rejected'
    when status in ('created','pickup','dropoff') then 'booked' else status end;
  if b.state in ('rejected','delivered','cancelled','returned','failed') and next_state<>b.state
  then raise exception 'mealdeck_courier_booking_terminal'; end if;
  -- A non-null ID is independently identity-verified by the server adapter,
  -- including held cost/status outcomes. Retain it for original-ID recovery.
  if b.provider='uber_direct' and booking_id is not null and booking_id !~ '^del_[A-Za-z0-9_-]{1,124}$'
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  -- JET create is only a 202 request acceptance. Its original quote/request ID
  -- remains the lookup key; only the verified status GET may bind its order ID.
  if b.provider='just_eat_go' and p_result->>'source'<>'status'
    and (outcome='verified' or booking_id is not null)
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  update mealdeck_private.courier_booking_intents set state=next_state,provider_status=status,
    provider_booking_id=coalesce(b.provider_booking_id,booking_id),version=version+1,updated_at=now(),
    last_observed_at=observed,last_verified_at=case when outcome='verified' then observed else null end,
    last_result=p_result where attempt_id=p_attempt;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,p_actor,'courier.booking.record','order',p_order,
      jsonb_build_object('state',b.state,'version',b.version),
      jsonb_build_object('attemptId',p_attempt,'state',next_state,'providerStatus',status,'version',b.version+1));
  return mealdeck_private.courier_booking_internal(p_attempt);
end $$;

-- A provider observation never performs a kitchen handover. The existing staff
-- flow remains authoritative, with additional proof for externally owned jobs.
create or replace function mealdeck_private.courier_booking_handover_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare b mealdeck_private.courier_booking_intents%rowtype;
begin
  if new.driver_status is not distinct from old.driver_status then return new; end if;
  perform 1 from public.orders where id=new.order_id for update;
  select * into b from mealdeck_private.courier_booking_intents where order_id=new.order_id;
  if not found then return new; end if;
  if new.driver_status='with_driver' and (b.state<>'booked'
    or b.provider_status not in ('pickup','dropoff') or b.provider_booking_id is null
    or b.last_verified_at is null or b.last_verified_at<now()-interval '5 minutes')
  then raise exception 'mealdeck_courier_booking_handover_unverified'; end if;
  if new.driver_status='delivered' and (old.driver_status<>'with_driver' or b.state<>'delivered'
    or b.provider_status<>'delivered' or b.provider_booking_id is null or b.last_verified_at is null)
  then raise exception 'mealdeck_courier_booking_delivery_unverified'; end if;
  return new;
end $$;
drop trigger if exists courier_booking_handover_verified on mealdeck_private.local_driver_orders;
create trigger courier_booking_handover_verified before update of driver_status on mealdeck_private.local_driver_orders
  for each row execute function mealdeck_private.courier_booking_handover_guard();

create or replace function public.mealdeck_ops_courier_booking_board(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare bookings jsonb; more boolean;
begin
  perform mealdeck_ops_private.kds_assert_scope(p_tenant,p_location,'orders.read');
  perform mealdeck_private.courier_booking_assert_scope(auth.uid(),p_tenant,p_location,'orders.read');
  select coalesce(jsonb_agg(mealdeck_private.courier_booking_safe(t.attempt_id)
    order by t.closed,t.updated_at desc,t.attempt_id),'[]'::jsonb) into bookings
    from (select b.attempt_id,b.updated_at,
      (o.status in ('fulfilled','cancelled')
        and b.state in ('rejected','delivered','cancelled','returned','failed')) as closed
      from mealdeck_private.courier_booking_intents b join public.orders o on o.id=b.order_id
      where b.tenant_id=p_tenant and b.location_id=p_location
      order by closed,b.updated_at desc,b.attempt_id limit 100) t;
  select exists(select 1 from mealdeck_private.courier_booking_intents
    where tenant_id=p_tenant and location_id=p_location offset 100) into more;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'serverTime',now(),'limit',100,'hasMore',more,'bookings',bookings);
end $$;

-- Private helpers are never Data API endpoints. Trusted server transport checks
-- current Auth identity and enrolled MFA before any service RPC supplies actor.
do $acl$ declare f record; begin
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='mealdeck_private' and p.proname like 'courier_booking_%'
  loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature); end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and (p.proname like 'mealdeck_courier_booking_%' or p.proname='mealdeck_smart_delivery_context')
  loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $acl$;
revoke all on function public.mealdeck_ops_courier_booking_board(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_courier_booking_board(uuid,uuid) to authenticated;
commit;

CREATE OR REPLACE FUNCTION public.mealdeck_bind_local_delivery_quote(p_tenant uuid, p_location uuid, p_quote uuid, p_customer uuid, p_token_hash text, p_request_hash text, p_address jsonb, p_distance_metres integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q mealdeck_private.checkout_quotes%rowtype; g uuid; prior mealdeck_private.local_driver_quotes%rowtype;
begin
  if not public.mealdeck_local_delivery_ready(p_tenant,p_location)
    or p_address is null or jsonb_typeof(p_address)<>'object'
    or p_address - array['postcode','doorNumber','roadName','addressLine2']::text[] <> '{}'::jsonb
    or coalesce(p_address->>'postcode','') !~ '^[A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2}$'
    or length(btrim(coalesce(p_address->>'doorNumber',''))) not between 1 and 40
    or length(btrim(coalesce(p_address->>'roadName',''))) not between 2 and 120
    or length(coalesce(p_address->>'addressLine2',''))>120
    or p_address::text ~ U&'[\0001-\001F\007F-\009F\202A-\202E\2066-\2069]'
    or p_distance_metres is null or p_distance_metres not between 0 and 4000
  then raise exception 'mealdeck_delivery_address_invalid'; end if;

  if p_customer is null then
    if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
      raise exception 'mealdeck_checkout_guest_session_invalid'; end if;
    select s.id into g from mealdeck_private.guest_sessions s
      where s.token_hash=p_token_hash and s.tenant_id=p_tenant and s.location_id=p_location
        and s.revoked_at is null and s.expires_at>now();
    if g is null then raise exception 'mealdeck_checkout_guest_session_invalid'; end if;
  elsif p_token_hash is not null then
    raise exception 'mealdeck_delivery_identity_invalid';
  end if;

  select * into q from mealdeck_private.checkout_quotes
    where id=p_quote and tenant_id=p_tenant and location_id=p_location
      and customer_id is not distinct from p_customer and guest_id is not distinct from g
    for update;
  if not found or q.staff_id is not null or q.expires_at<=now()
    or q.request_hash is distinct from p_request_hash or q.total_pence<1500
    or q.vehicle is not null or q.fulfilment not in ('pickup','delivery')
    or exists(select 1 from mealdeck_private.stripe_orders s where s.quote_id=q.id)
    or exists(select 1 from mealdeck_private.payment_orders s where s.quote_id=q.id)
  then raise exception 'mealdeck_delivery_quote_invalid'; end if;
  perform mealdeck_private.checkout_identity(p_tenant,p_location,p_customer,g);
  perform mealdeck_private.assert_payment_open(p_tenant,p_location,g is not null);
  if q.fulfilment='delivery' then
    select * into prior from mealdeck_private.local_driver_quotes where quote_id=q.id;
    if not found or prior.address is distinct from p_address
       or prior.request_hash is distinct from p_request_hash then
       raise exception 'mealdeck_delivery_quote_invalid'; end if;
    return jsonb_build_object('delivery',true,'totalPence',q.total_pence);
  end if;
  insert into mealdeck_private.local_driver_quotes
    (quote_id,tenant_id,location_id,address,distance_metres,request_hash)
    values(q.id,p_tenant,p_location,p_address,p_distance_metres,p_request_hash);
  update mealdeck_private.checkout_quotes set fulfilment='delivery' where id=q.id;
  return jsonb_build_object('delivery',true,'totalPence',q.total_pence);
end $function$
;
CREATE OR REPLACE FUNCTION mealdeck_private.consume_staff_voucher(p_quote uuid, p_customer uuid, p_guest uuid, p_staff uuid, p_room uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare link mealdeck_private.staff_voucher_quotes%rowtype;
 v mealdeck_private.staff_vouchers%rowtype; q mealdeck_private.checkout_quotes%rowtype;
begin
 select * into link from mealdeck_private.staff_voucher_quotes where quote_id=p_quote;
 if not found then return false; end if;
 select * into q from mealdeck_private.checkout_quotes where id=p_quote;
 select * into v from mealdeck_private.staff_vouchers where id=link.voucher_id for update;
 if not found or p_guest is not null or p_staff is not null or p_room is not null
   or p_customer is null or q.customer_id is distinct from p_customer
   or q.guest_id is not null or q.staff_id is not null
   or q.tenant_id is distinct from v.tenant_id or q.location_id is distinct from v.location_id
   or p_customer is distinct from v.staff_user_id or v.revoked_at is not null
   or v.consumed_at is not null or v.expires_at<=clock_timestamp()
   or not mealdeck_private.staff_voucher_enabled()
   or not mealdeck_private.staff_voucher_member(q.tenant_id,q.location_id,p_customer)
   or q.discount_pence<>q.gross_pence/2 or q.gross_pence<60
   or q.total_pence<>q.gross_pence-q.discount_pence or q.opening_start_date is not null
   or mealdeck_private.opening_offer(q.tenant_id,q.location_id)->>'status'='active'
 then raise exception 'mealdeck_staff_voucher_unavailable'; end if;
 update mealdeck_private.staff_vouchers set consumed_quote_id=p_quote,consumed_at=clock_timestamp() where id=v.id;
 return true;
end $function$
;
CREATE OR REPLACE FUNCTION mealdeck_private.materialize_payment_order(p_quote uuid, p_customer uuid, p_guest uuid, p_staff uuid, p_room uuid)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q mealdeck_private.checkout_quotes%rowtype;o public.orders%rowtype;
  member jsonb:='{}'::jsonb;priced jsonb;offer jsonb;handoff text;line jsonb;
begin
  select * into q from mealdeck_private.checkout_quotes where id=p_quote
    and customer_id is not distinct from p_customer and guest_id is not distinct from p_guest
    and staff_id is not distinct from p_staff for update;
  if not found then raise exception 'mealdeck_checkout_quote_unavailable'; end if;
  if p_staff is null then member:=mealdeck_private.checkout_identity(q.tenant_id,q.location_id,p_customer,p_guest);
  else perform public.mealdeck_terminal_authorize(p_staff,q.tenant_id,q.location_id); end if;
  perform mealdeck_private.assert_payment_open(q.tenant_id,q.location_id,p_guest is not null);
  perform mealdeck_private.validate_checkout_packing(q.selection,q.packing_plan);
    if q.expires_at<=now() then raise exception 'mealdeck_checkout_quote_expired'; end if;
    if public.mealdeck_online_checkout_status(q.tenant_id,q.location_id)->'channelOpen' is distinct from 'true'::jsonb then
      raise exception 'mealdeck_checkout_unavailable'; end if;
    priced:=mealdeck_private.price_checkout_lines(q.tenant_id,q.location_id,q.selection);
    if priced->'lines' is distinct from q.priced_lines or (priced->>'grossPence')::integer<>q.gross_pence then
      raise exception 'mealdeck_checkout_price_changed'; end if;
    offer:=mealdeck_private.opening_offer(q.tenant_id,q.location_id);
    if mealdeck_private.consume_staff_voucher(q.id,p_customer,p_guest,p_staff,p_room) then null; elsif q.discount_pence>0 and (offer->>'status'<>'active' or not exists(
      select 1 from mealdeck_private.checkout_settings c where c.tenant_id=q.tenant_id and c.location_id=q.location_id
        and c.opening_start_date=q.opening_start_date)) then raise exception 'mealdeck_checkout_offer_changed'; end if;
    -- Existing canonical total = net goods + delivery. Gross/discount remain
    -- immutable in the linked quote, avoiding a fabricated free line or fee.
    handoff:=mealdeck_private.allocate_checkout_handoff_code(q.tenant_id,q.location_id);
    insert into public.orders(tenant_id,location_id,customer_id,status,fulfilment,source,currency,
      subtotal_pence,delivery_pence,total_pence,customer_name,customer_email,customer_phone,vehicle,
      vehicle_registration,handoff_code,packing_plan,cutlery_requested,review_confirmed_at,handoff_code_reserved,guest_checkout,group_order_room_id,notes)
      values(q.tenant_id,q.location_id,p_customer,'payment_pending',q.fulfilment::public.fulfilment_type,
        'mealdeck','GBP',q.total_pence,0,q.total_pence,member->>'name',member->>'email',member->>'phone',
        q.vehicle,q.vehicle->>'registrationLast4',handoff,
        q.packing_plan,(q.packing_plan->>'cutleryRequested')::boolean,now(),true,p_guest is not null,p_room,
        (select n.notes from mealdeck_private.checkout_quote_notes n where n.quote_id=q.id)) returning * into o;
    for line in select value from jsonb_array_elements(q.priced_lines) loop
      insert into public.order_items(tenant_id,order_id,brand_id,menu_item_id,item_name,quantity,unit_price_pence,modifiers,notes,
        checkout_line_id,parent_checkout_line_id,base_unit_price_pence)
        values(q.tenant_id,o.id,(line->>'brand_id')::uuid,(line->>'menu_item_id')::uuid,line->>'name',
          (line->>'quantity')::integer,(line->>'unit_pence')::integer,line->'modifiers',line->>'attachment',
          line->>'lineId',line->>'parentLineId',(line->>'base_unit_pence')::integer);
    end loop;
  return o;
end $function$
;
CREATE OR REPLACE FUNCTION mealdeck_private.prepare_stripe_order_for_identity(p_quote uuid, p_customer uuid, p_guest uuid, p_attempt uuid, p_stripe_account text, p_livemode boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q mealdeck_private.checkout_quotes%rowtype;s mealdeck_private.stripe_orders%rowtype;
  member jsonb;priced jsonb;o public.orders%rowtype;line jsonb;offer jsonb;handoff text;launch jsonb:=mealdeck_private.launch_window();
begin
  if p_attempt is null or p_stripe_account is null or p_stripe_account !~ '^acct_[A-Za-z0-9]+$' or p_livemode is null then
    raise exception 'mealdeck_checkout_configuration_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('checkout-attempt:'||case when p_guest is null then 'member:'||p_customer::text else 'guest:'||p_guest::text end||':'||p_attempt::text,0));
  select * into q from mealdeck_private.checkout_quotes where id=p_quote and customer_id is not distinct from p_customer
    and guest_id is not distinct from p_guest for update;
  if not found then raise exception 'mealdeck_checkout_quote_unavailable'; end if;
  member:=mealdeck_private.checkout_identity(q.tenant_id,q.location_id,p_customer,p_guest);
  if p_guest is not null and launch->'guestEligible' is distinct from 'true'::jsonb then
    raise exception 'mealdeck_checkout_guest_unavailable'; end if;
  if launch->'orderingOpen' is distinct from 'true'::jsonb then
    raise exception 'mealdeck_checkout_outside_opening_hours'; end if;
  -- A previously prepared Stripe session can still complete through its webhook,
  -- but a new prepare request or retry is never admitted outside opening hours.
  if public.mealdeck_online_checkout_status(q.tenant_id,q.location_id)->'channelOpen' is distinct from 'true'::jsonb then
    raise exception 'mealdeck_checkout_unavailable'; end if;
  select * into s from mealdeck_private.stripe_orders where customer_id is not distinct from p_customer and guest_id is not distinct from p_guest
    and (attempt_id=p_attempt or quote_id=p_quote) for update;
  if found then
    if s.quote_id<>p_quote or s.stripe_account<>p_stripe_account or s.livemode<>p_livemode then
      raise exception 'mealdeck_checkout_attempt_conflict'; end if;
    if s.captured_pence>0 then raise exception 'mealdeck_checkout_already_paid'; end if;
    if s.void_reason is not null or s.expires_at<=now() then raise exception 'mealdeck_checkout_session_expired'; end if;
    select * into o from public.orders where id=s.order_id;
  else
    o:=mealdeck_private.materialize_payment_order(p_quote,p_customer,p_guest,null,null);
    insert into mealdeck_private.stripe_orders(order_id,quote_id,customer_id,guest_id,attempt_id,stripe_account,livemode)
      values(o.id,q.id,p_customer,p_guest,p_attempt,p_stripe_account,p_livemode) returning * into s;
  end if;
  return jsonb_build_object('orderId',o.id,'quoteId',q.id,'totalPence',o.total_pence,
    'grossPence',q.gross_pence,'discountPence',q.discount_pence,'currency','gbp','email',o.customer_email,
    'fulfilment',q.fulfilment,'sessionId',s.session_id,'sessionUrl',s.session_url,'expiresAt',s.expires_at,
    'lines',q.priced_lines,'requestHash',q.request_hash);
end $function$
;
CREATE OR REPLACE FUNCTION mealdeck_private.checkout_receipt_for_identity(p_order uuid, p_customer uuid, p_guest uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare base jsonb; o public.orders%rowtype; state mealdeck_private.local_driver_orders%rowtype;
begin
  base:=mealdeck_private.checkout_receipt_before_own_driver(p_order,p_customer,p_guest);
  select * into o from public.orders where id=p_order;
  if o.fulfilment<>'delivery' then return base; end if;
  select * into state from mealdeck_private.local_driver_orders where order_id=p_order;
  if state.order_id is null then raise exception 'mealdeck_delivery_order_invalid'; end if;
  return base||jsonb_build_object(
    'collectionEstimateMinutes',60,
    'estimatedReadyAt',case when o.paid_at is null then null else o.paid_at+interval '60 minutes' end,
    'readyForCollectionAt',(select coalesce(p.ready_for_handoff_at,p.sealed_at)
      from public.mealdeck_pass_orders p where p.order_id=p_order),
    'driverHandoverAt',state.handed_to_driver_at,'deliveredAt',state.delivered_at,
    'completedAt',state.delivered_at);
end $function$
;
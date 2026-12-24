-- MealDeck Luton only. No staff settings are changed. The service wrapper is the sole
-- overnight entry point. Original guest/member checks, prices and stock still apply.
begin;
set local lock_timeout='4s';
do $guard$
declare r record; h text;
begin
 if to_regnamespace('dishbee_private') is not null or not exists(select from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id='94f97f02-70ec-445a-87a4-b51c0956d193')
 then raise exception 'Independent Luton installation required'; end if;
 for r in select * from (values
 ('public.md_trade_gate(uuid,uuid)','f7c21c19a81cad39494c899ba3011b5f'),
 ('public.md_reserve(uuid,uuid,uuid,timestamptz,int)','faa4ac0d9ce42e375c4cb50ed1109afc'),
 ('public.mealdeck_online_checkout_status(uuid,uuid)','8996e4631a0932855e453bcd37ff1a6f'),
 ('mealdeck_private.guard_quote_availability()','dc5eb64b778c6405191e9c75fae9ad48'),
 ('mealdeck_private.guard_payment_preparation_availability()','64e5d08b2ba62af9569ea77f3a9b5882'),
 ('mealdeck_ops_private.kitchen_accept_locked_order(uuid,uuid,uuid,text)','f5c9e3e443487b012b288b52fdd053a3'),
 ('public.mealdeck_printer_acceptance_board(uuid,uuid)','fb9d67b5d289b38612536641cd690593'),
 ('public.mealdeck_printer_accept_order(uuid,uuid,uuid,text)','ae24d99dd27b24318e8a03ef3f6c2989')
 ) x(sig,expected) loop
 select md5(prosrc) into strict h from pg_proc where oid=r.sig::regprocedure;
 if h<>r.expected then raise exception 'Review live definition %',r.sig; end if;
 end loop;
end $guard$;

create function mealdeck_private.collection_day(at_time timestamptz) returns date
language plpgsql stable strict set search_path='' as $$
declare uk timestamp:=at_time at time zone 'Europe/London'; d date:=uk::date;
begin
 if uk::time>=time '23:00' then d:=d+1;
 elsif (extract(isodow from d)<>1 or d in (date '2026-12-21',date '2026-12-28'))
    and uk::time>=(case when extract(isodow from d)>=5 then time '16:00' else time '17:00' end)
 then return null; end if;
 if extract(isodow from d)=1 and d not in (date '2026-12-21',date '2026-12-28') then d:=d+1; end if;
 return d;
end $$;
revoke all on function mealdeck_private.collection_day(timestamptz) from public,anon,authenticated;

-- Only the service role can enter the scoped transaction. No changes to the
-- ordinary channel, payment recovery, group, WhatsApp, staff or delivery RPCs.
do $patch$
declare f regprocedure; old text; updated text; marker text:=$m$(current_setting('mealdeck.overnight',true)='collection' and auth.role()='service_role') is true$m$;
begin
 foreach f in array array['public.mealdeck_online_checkout_status(uuid,uuid)'::regprocedure,
   'mealdeck_private.guard_quote_availability()'::regprocedure,
   'mealdeck_private.guard_payment_preparation_availability()'::regprocedure,
   'public.md_reserve(uuid,uuid,uuid,timestamptz,int)'::regprocedure] loop
 old:=pg_get_functiondef(f);
 if f='public.mealdeck_online_checkout_status(uuid,uuid)'::regprocedure then
   updated:=replace(old,'s.checkout_enabled and c.enabled',
    '(s.checkout_enabled or (s.availability_state=''closed'' and '||marker||')) and c.enabled');
 elsif f='public.md_reserve(uuid,uuid,uuid,timestamptz,int)'::regprocedure then
   updated:=replace(old,$o$local_due::date<>(now() at time zone 'Europe/London')::date$o$,
    $n$(local_due::date<>(now() at time zone 'Europe/London')::date and not (mode in ('pickup','curbside') and local_due::date is not distinct from mealdeck_private.collection_day(now()) and $n$||marker||'))');
 else
   updated:=replace(old,$o$not settings.checkout_enabled or settings.availability_state not in ('online','busy')$o$,
     $n$(not settings.checkout_enabled or settings.availability_state not in ('online','busy')) and not (settings.availability_state='closed' and $n$||marker||')');
 end if;
 if old=updated then raise exception 'Patch mismatch %',f; end if;
 execute updated;
 end loop;
end $patch$;

create function public.md_overnight(p_action text,p_input jsonb,p_due timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 t constant uuid:='94f97f02-70ec-445a-87a4-b51c0956d193';
 l constant uuid:='a0ba64ac-e268-44d3-8345-fce8d24999b6';
 d date:=mealdeck_private.collection_day(now()); gate jsonb; state jsonb; result jsonb;
 customer uuid:=(p_input->>'p_customer')::uuid; token text:=p_input->>'p_token_hash';
 mode text:=p_input->>'p_fulfilment'; quote_id uuid:=(p_input->>'p_quote')::uuid;
 due_local timestamp:=p_due at time zone 'Europe/London';
 previous text:=coalesce(current_setting('mealdeck.overnight',true),'');
begin
 if auth.role() is distinct from 'service_role' or p_action is null or p_action not in ('status','guest','quote','pay')
   then raise exception 'forbidden'; end if;
 if d is null then return '{"available":false}'::jsonb; end if;
 if p_action='pay' then
   perform pg_advisory_xact_lock(hashtextextended(l::text||'collection',0));
   perform 1 from mealdeck_private.checkout_settings where tenant_id=t and location_id=l for share;
 end if;
 gate:=public.md_trade_gate(t,l);
 perform set_config('mealdeck.overnight','collection',true);
 state:=public.mealdeck_online_checkout_status(t,l);
 if state->>'channelOpen' is distinct from 'true' or coalesce(state#>>'{kitchen,state}','') not in ('closed','online','busy')
    or gate->'holds' is null or (gate->'holds') ? 'collection'
    or ((gate->>'capacity')::int>0 and (gate->>'active')::int>=(gate->>'capacity')::int)
    or jsonb_typeof(gate->'scheduledBusy') is distinct from 'array' then
   perform set_config('mealdeck.overnight',previous,true);
   if p_action='status' then return '{"available":false}'::jsonb; end if;
   raise exception 'mealdeck_checkout_unavailable';
 end if;
 if p_action='status' then
   result:=jsonb_build_object('available',true,'planningAt',(d+time '13:00') at time zone 'Europe/London',
     'busy',gate->'scheduledBusy','guest',state->'guestCheckoutEligible');
 elsif p_action='guest' then
   result:=public.mealdeck_begin_guest_session(t,l,token,p_input->>'p_name',p_input->>'p_email',p_input->>'p_phone');
 else
   if p_due is null or due_local::date<>d or due_local::time>time '22:45'
     or due_local::time<(case when extract(isodow from d)>=5 then time '16:45' else time '17:45' end)
     or extract(second from due_local)<>0 or extract(minute from due_local)::int%15<>0
     or p_due<=clock_timestamp()+interval '50 minutes' or (customer is null)=(token is null)
     then raise exception 'invalid advance booking'; end if;
   if p_action='pay' then
     select q.fulfilment::text into strict mode from mealdeck_private.checkout_quotes q
       where q.id=quote_id and q.tenant_id=t and q.location_id=l;
   end if;
   if mode is null or mode not in ('pickup','curbside') then raise exception 'invalid method'; end if;
   if p_action='quote' then
     if customer is null then
      if p_input->>'p_notes' is null then result:=public.mealdeck_create_guest_checkout_quote(t,l,token,mode,nullif(p_input->'p_vehicle','null'::jsonb),p_input->'p_selection',p_input->>'p_request_hash',p_input->'p_packing');
      else result:=public.mealdeck_create_guest_checkout_quote_with_notes(t,l,token,mode,nullif(p_input->'p_vehicle','null'::jsonb),p_input->'p_selection',p_input->>'p_request_hash',p_input->'p_packing',p_input->>'p_notes'); end if;
     else
      if p_input->>'p_notes' is null then result:=public.mealdeck_create_checkout_quote(t,l,customer,mode,nullif(p_input->'p_vehicle','null'::jsonb),p_input->'p_selection',p_input->>'p_request_hash',p_input->'p_packing');
      else result:=public.mealdeck_create_checkout_quote_with_notes(t,l,customer,mode,nullif(p_input->'p_vehicle','null'::jsonb),p_input->'p_selection',p_input->>'p_request_hash',p_input->'p_packing',p_input->>'p_notes'); end if;
     end if;
   else
    if customer is null then result:=public.mealdeck_prepare_guest_stripe_order(t,l,token,quote_id,(p_input->>'p_attempt')::uuid,p_input->>'p_stripe_account',(p_input->>'p_livemode')::boolean);
    else result:=public.mealdeck_prepare_stripe_order(quote_id,customer,(p_input->>'p_attempt')::uuid,p_input->>'p_stripe_account',(p_input->>'p_livemode')::boolean); end if;
    if result->>'fulfilment' is distinct from mode or public.md_reserve(t,l,(result->>'orderId')::uuid,p_due,1)->>'ok' is distinct from 'true' then raise exception 'slot conflict'; end if;
   end if;
 end if;
 perform set_config('mealdeck.overnight',previous,true);
 return result;
end $$;
revoke all on function public.md_overnight(text,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.md_overnight(text,jsonb,timestamptz) to service_role;
commit;

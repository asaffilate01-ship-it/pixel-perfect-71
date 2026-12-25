-- Read-only dependency check for the installation owner, before 0019 only.
-- Separately verify the migration ledger, exact site, backup and client drain.
do $preflight$
declare item text; f regprocedure; owner_id oid;
begin
 select relowner into strict owner_id from pg_class where oid='mealdeck_private.installation'::regclass;
 if to_regnamespace('dishbee_private') is not null or current_user in ('anon','authenticated','service_role')
   or owner_id<>current_user::regrole or not exists(select from mealdeck_private.installation
    where singleton and business_id is not null and profile='mealdeck-independent-v1')
 then raise exception 'review independent installation and owner'; end if;
 if to_regclass('mealdeck_private.counter_sales') is not null or to_regclass('mealdeck_private.counter_quotes') is not null
    or to_regprocedure('public.md_counter_transfer(uuid,uuid,uuid,text,jsonb)') is not null
    or to_regprocedure('public.md_counter_payment(uuid,uuid,uuid,uuid,text,jsonb)') is not null
 then raise exception 'review existing counter installation'; end if;
 foreach item in array array['counter_devices','counter_links','counter_shifts','counter_entries','counter_allocations',
 'checkout_quotes','guest_sessions','cash_checkout_quotes','cash_closed_quotes','cash_orders','stripe_orders',
 'payment_orders','payment_collections','receipt_jobs','order_numbers'] loop
   if not exists(select from pg_class where oid=to_regclass('mealdeck_private.'||item)
     and relkind='r' and relowner=owner_id and relrowsecurity)
   then raise exception 'dependency table mismatch %',item; end if;
 end loop;
 foreach item in array array['public.md_counter_link(uuid,uuid,uuid,text,jsonb)',
 'public.md_counter_manage(uuid,uuid,jsonb)','public.md_trade(uuid,uuid,jsonb)','public.md_service_brief(uuid,uuid)',
 'public.mealdeck_ops_recipe_costs(uuid,uuid)','mealdeck_private.cash_authorize_locked(uuid,uuid,uuid)',
 'public.mealdeck_create_cash_quote(uuid,uuid,uuid,jsonb,jsonb,text,text,text,text)',
 'public.mealdeck_confirm_cash_order(uuid,uuid,uuid,uuid,uuid,boolean)',
 'public.mealdeck_cash_order_status(uuid,uuid,uuid,uuid,uuid)',
 'public.mealdeck_cancel_cash_order_attempt(uuid,uuid,uuid,uuid,uuid)',
 'public.mealdeck_prepare_stripe_order(uuid,uuid,uuid,text,boolean)',
 'public.mealdeck_prepare_guest_stripe_order(uuid,uuid,text,uuid,uuid,text,boolean)',
 'public.mealdeck_reconcile_stripe_event(text,text,text,uuid,text,text,text,boolean,text,integer,integer,boolean)'] loop
   f:=to_regprocedure(item);
   if not exists(select from pg_proc where oid=f and proowner=owner_id and prosecdef and proconfig is not null)
   then raise exception 'dependency function mismatch %',item; end if;
   if item like 'public.mealdeck_%' and item not like 'public.mealdeck_ops_%' or item like 'public.md_counter_link(%' then
    if not has_function_privilege('service_role',f,'execute') or has_function_privilege('anon',f,'execute')
      or has_function_privilege('authenticated',f,'execute') then raise exception 'dependency grants mismatch %',item; end if;
   end if;
 end loop;
 if exists(select from mealdeck_private.counter_links where expires>clock_timestamp()) then
   raise exception 'drain legacy links'; end if;
end $preflight$;

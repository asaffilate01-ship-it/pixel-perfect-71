-- Reviewed manual operation: independent MealDeck database only.
-- Adds scoped reads and idempotent manual expense recording. No bank, payment,
-- order, refund, provider, stock or historical migration is changed.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.stripe_orders') is null
    or to_regclass('mealdeck_private.payment_orders') is null
    or to_regclass('mealdeck_private.payment_collections') is null
    or to_regclass('auth.mfa_factors') is null
    or to_regclass('public.mealdeck_ops_expenses') is null
    or to_regclass('public.mealdeck_refund_allocations') is null
  then raise exception 'mealdeck_finance_wrong_installation'; end if;
  if not exists(select 1 from mealdeck_private.installation
    where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_finance_wrong_installation'; end if;
end $guard$;

create table if not exists mealdeck_private.finance_expense_requests(
  tenant_id uuid not null, location_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  request_id uuid not null,
  expense_id uuid unique references public.mealdeck_ops_expenses(id) on delete restrict,
  state text not null check(state in ('recorded','closed')),
  created_at timestamptz not null default now(),
  primary key(tenant_id,location_id,actor_id,request_id),
  foreign key(tenant_id,location_id) references public.tenant_locations(tenant_id,id),
  check((state='recorded')=(expense_id is not null))
);
alter table mealdeck_private.finance_expense_requests enable row level security;
revoke all on mealdeck_private.finance_expense_requests from public,anon,authenticated,service_role;
create index if not exists mealdeck_finance_paid_period
  on public.orders(tenant_id,location_id,paid_at) where source='mealdeck' and paid_at is not null;
create index if not exists mealdeck_finance_refund_period
  on public.mealdeck_refund_allocations(tenant_id,location_id,created_at) where status='settled';

create or replace function mealdeck_private.finance_assert_scope(p_tenant uuid,p_location uuid,p_write boolean)
returns void language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=auth.uid(); v_aal text;
begin
  if current_setting('role',true) is distinct from 'authenticated' or v_actor is null
    or not exists(select 1 from auth.users u where u.id=v_actor and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()))
    or not mealdeck_ops_private.can(p_tenant,p_location,'finance.read')
    or (p_write and not mealdeck_ops_private.can(p_tenant,p_location,'finance.manage'))
    or to_regnamespace('dishbee_private') is not null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenants where id=p_tenant and currency='GBP')
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and active)
  then raise exception 'mealdeck_finance_forbidden' using errcode='42501'; end if;
  v_aal:=coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'aal',
    nullif(current_setting('request.jwt.claim.aal',true),''),'aal1');
  if exists(select 1 from auth.mfa_factors where user_id=v_actor and status='verified') and v_aal<>'aal2'
  then raise exception 'mealdeck_finance_mfa_required' using errcode='42501'; end if;
end $$;
revoke all on function mealdeck_private.finance_assert_scope(uuid,uuid,boolean) from public,anon,authenticated,service_role;

create or replace function public.mealdeck_ops_finance_report(p_tenant uuid,p_location uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare v_start timestamptz; v_end timestamptz; v_paid jsonb; v_pending jsonb; v_refunds bigint;
  v_expenses jsonb; v_rows jsonb; v_daily jsonb; v_total bigint; v_count bigint; v_review bigint;
begin
  perform mealdeck_private.finance_assert_scope(p_tenant,p_location,false);
  if p_from is null or p_to is null or p_from<date '2000-01-01' or p_to>date '2100-12-31'
    or p_to<p_from or p_to-p_from>93
  then raise exception 'mealdeck_finance_invalid_period' using errcode='22023'; end if;
  v_start:=p_from::timestamp at time zone 'Europe/London';
  v_end:=(p_to+1)::timestamp at time zone 'Europe/London';
  if exists(select 1 from public.orders where tenant_id=p_tenant and location_id=p_location and source='mealdeck'
    and currency<>'GBP' and ((paid_at>=v_start and paid_at<v_end) or (created_at>=v_start and created_at<v_end)))
  then raise exception 'mealdeck_finance_currency_mismatch' using errcode='22023'; end if;
  -- Gross remains the original recorded paid order value, including orders
  -- subsequently refunded. Refund activity is reported separately by its own day.
  select jsonb_build_object('orders',count(*),'grossPence',coalesce(sum(o.total_pence),0)) into v_paid
    from public.orders o where o.tenant_id=p_tenant and o.location_id=p_location and o.source='mealdeck'
      and o.paid_at>=v_start and o.paid_at<v_end;
  select coalesce(jsonb_agg(jsonb_build_object('date',d,'orders',n,'grossPence',g) order by d),'[]'::jsonb)
    into v_daily from (select (o.paid_at at time zone 'Europe/London')::date d,count(*) n,sum(o.total_pence) g
      from public.orders o where o.tenant_id=p_tenant and o.location_id=p_location and o.source='mealdeck'
        and o.paid_at>=v_start and o.paid_at<v_end group by 1) daily;
  with pending as (
    select o.total_pence,case
      when s.void_reason is not null or po.hold_reason is not null or exists(
        select 1 from mealdeck_private.payment_collections c where c.order_id=o.id and c.hold_reason is not null)
        then 'review'
      when s.session_id is not null and s.captured_pence=0 and s.verified_at is null
        and s.void_reason is null and s.expires_at<=now() then 'deadline_passed'
      else 'unresolved' end kind
    from public.orders o left join mealdeck_private.stripe_orders s on s.order_id=o.id
    left join mealdeck_private.payment_orders po on po.order_id=o.id
    where o.tenant_id=p_tenant and o.location_id=p_location and o.source='mealdeck'
      and o.status='payment_pending' and o.paid_at is null and o.created_at>=v_start and o.created_at<v_end
  ) select jsonb_build_object(
    'orders',count(*),'valuePence',coalesce(sum(total_pence),0),
    'unresolvedOrders',count(*) filter(where kind='unresolved'),
    'unresolvedValuePence',coalesce(sum(total_pence) filter(where kind='unresolved'),0),
    'deadlinePassedOrders',count(*) filter(where kind='deadline_passed'),
    'deadlinePassedValuePence',coalesce(sum(total_pence) filter(where kind='deadline_passed'),0),
    'reviewOrders',count(*) filter(where kind='review'),
    'reviewValuePence',coalesce(sum(total_pence) filter(where kind='review'),0)
  ) into v_pending from pending;
  select count(*) into v_review from public.orders o
    where o.tenant_id=p_tenant and o.location_id=p_location and o.source='mealdeck'
      and o.paid_at>=v_start and o.paid_at<v_end and (
        exists(select 1 from mealdeck_private.stripe_orders s where s.order_id=o.id and s.void_reason is not null)
        or exists(select 1 from mealdeck_private.payment_orders p where p.order_id=o.id and p.hold_reason is not null)
        or exists(select 1 from mealdeck_private.payment_collections c where c.order_id=o.id and c.hold_reason is not null));
  select coalesce(sum(r.amount_pence),0) into v_refunds from public.mealdeck_refund_allocations r
    join public.orders o on o.id=r.order_id and o.tenant_id=r.tenant_id and o.location_id=r.location_id
    where r.tenant_id=p_tenant and r.location_id=p_location and o.source='mealdeck'
      and r.status='settled' and r.created_at>=v_start and r.created_at<v_end;
  select count(*),coalesce(sum(amount_pence),0) into v_count,v_total from public.mealdeck_ops_expenses
    where tenant_id=p_tenant and location_id=p_location and occurred_on between p_from and p_to;
  select coalesce(jsonb_agg(jsonb_build_object('expenseId',id,'date',occurred_on,'category',category,
    'amountPence',amount_pence,'note',note) order by occurred_on desc,created_at desc,id desc),'[]'::jsonb)
    into v_rows from (select * from public.mealdeck_ops_expenses
      where tenant_id=p_tenant and location_id=p_location and occurred_on between p_from and p_to
      order by occurred_on desc,created_at desc,id desc limit 500) e;
  select coalesce(jsonb_agg(jsonb_build_object('category',category,'amountPence',amount,'entries',entries)
    order by amount desc,category),'[]'::jsonb) into v_expenses from (
      select category,sum(amount_pence) amount,count(*) entries from public.mealdeck_ops_expenses
      where tenant_id=p_tenant and location_id=p_location and occurred_on between p_from and p_to group by category) x;
  return jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,
    'periodFrom',p_from,'periodTo',p_to,'timeZone','Europe/London','currency','GBP','generatedAt',now(),
    'paid',v_paid,'daily',v_daily,'paidReviewOrders',v_review,'pending',v_pending,'recordedRefundsPence',v_refunds,
    'expenses',jsonb_build_object('count',v_count,'totalPence',v_total,'rows',v_rows,'categories',v_expenses,
      'limit',500,'truncated',v_count>500),
    'evidence',jsonb_build_object('bankSettlementVerified',false,'vatCalculated',false,
      'actualCogsCalculated',false,'reconciled',false));
end $$;
revoke all on function public.mealdeck_ops_finance_report(uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_finance_report(uuid,uuid,date,date) to authenticated;

create or replace function mealdeck_private.expense_request_result(p_tenant uuid,p_location uuid,p_actor uuid,p_request uuid)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('version',1,'tenantId',p_tenant,'locationId',p_location,'requestId',p_request,
    'state',coalesce(r.state,'not_recorded'),'expense',case when e.id is null then null else
      jsonb_build_object('expenseId',e.id,'date',e.occurred_on,'category',e.category,'amountPence',e.amount_pence,'note',e.note) end)
  from (values(1)) one(n) left join mealdeck_private.finance_expense_requests r
    on r.tenant_id=p_tenant and r.location_id=p_location and r.actor_id=p_actor and r.request_id=p_request
  left join public.mealdeck_ops_expenses e on e.id=r.expense_id and e.tenant_id=p_tenant and e.location_id=p_location;
$$;
revoke all on function mealdeck_private.expense_request_result(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.mealdeck_ops_record_expense_v2(
  p_tenant uuid,p_location uuid,p_request uuid,p_date date,p_category text,p_amount_pence bigint,p_note text
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare v_actor uuid:=auth.uid(); r mealdeck_private.finance_expense_requests%rowtype;
  e public.mealdeck_ops_expenses%rowtype; v_id uuid;
begin
  perform mealdeck_private.finance_assert_scope(p_tenant,p_location,true);
  if p_request is null or p_date is null or p_date<date '2000-01-01'
    or p_category is null or p_category not in ('labour','rent','utilities','marketing','packaging','supplies','software','repair','transport','other')
    or p_amount_pence is null or p_amount_pence not between 1 and 1000000000
    or p_note is null or length(p_note)>300 or p_note~'[[:cntrl:]]'
  then raise exception 'mealdeck_finance_invalid_expense' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-expense:'||p_tenant::text||':'||p_location::text||':'||v_actor::text||':'||p_request::text,0));
  -- Recheck after waiting. The original actor/request can recover only while
  -- current verified finance access remains in force.
  perform mealdeck_private.finance_assert_scope(p_tenant,p_location,true);
  select * into r from mealdeck_private.finance_expense_requests
    where tenant_id=p_tenant and location_id=p_location and actor_id=v_actor and request_id=p_request;
  if found then
    select * into e from public.mealdeck_ops_expenses where id=r.expense_id;
    if r.state<>'recorded' or e.occurred_on is distinct from p_date or e.category is distinct from p_category
      or e.amount_pence is distinct from p_amount_pence or e.note is distinct from p_note
    then raise exception 'mealdeck_finance_expense_conflict' using errcode='22023'; end if;
    return mealdeck_private.expense_request_result(p_tenant,p_location,v_actor,p_request);
  end if;
  if p_date>(now() at time zone 'Europe/London')::date+31
  then raise exception 'mealdeck_finance_invalid_expense' using errcode='22023'; end if;
  insert into public.mealdeck_ops_expenses(tenant_id,location_id,occurred_on,category,amount_pence,note,recorded_by)
    values(p_tenant,p_location,p_date,p_category,p_amount_pence,p_note,v_actor) returning id into v_id;
  insert into mealdeck_private.finance_expense_requests(tenant_id,location_id,actor_id,request_id,expense_id,state)
    values(p_tenant,p_location,v_actor,p_request,v_id,'recorded');
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,v_actor,'finance.expense_recorded','expense',v_id,
      jsonb_build_object('requestId',p_request,'date',p_date,'category',p_category,'amountPence',p_amount_pence));
  return mealdeck_private.expense_request_result(p_tenant,p_location,v_actor,p_request);
end $$;
revoke all on function public.mealdeck_ops_record_expense_v2(uuid,uuid,uuid,date,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_record_expense_v2(uuid,uuid,uuid,date,text,bigint,text) to authenticated;

create or replace function public.mealdeck_ops_expense_request_status(p_tenant uuid,p_location uuid,p_request uuid,p_close boolean default false)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare v_actor uuid:=auth.uid(); v_changed integer;
begin
  perform mealdeck_private.finance_assert_scope(p_tenant,p_location,true);
  if p_request is null or p_close is null then raise exception 'mealdeck_finance_invalid_expense' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mealdeck-expense:'||p_tenant::text||':'||p_location::text||':'||v_actor::text||':'||p_request::text,0));
  perform mealdeck_private.finance_assert_scope(p_tenant,p_location,true);
  if p_close then
    -- Tombstone and save use one lock. A recorded expense wins; a closure that
    -- wins first prevents a delayed save from creating an expense afterwards.
    insert into mealdeck_private.finance_expense_requests(tenant_id,location_id,actor_id,request_id,state)
      values(p_tenant,p_location,v_actor,p_request,'closed') on conflict do nothing;
    get diagnostics v_changed=row_count;
    if v_changed>0 then
      insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
        values(p_tenant,p_location,v_actor,'finance.expense_request_closed','expense_request',p_request,
          jsonb_build_object('requestId',p_request));
    end if;
  end if;
  return mealdeck_private.expense_request_result(p_tenant,p_location,v_actor,p_request);
end $$;
revoke all on function public.mealdeck_ops_expense_request_status(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.mealdeck_ops_expense_request_status(uuid,uuid,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;

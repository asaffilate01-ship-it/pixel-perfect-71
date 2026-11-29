-- Authenticated courier event receipts and leased GET-only status recovery.
-- Reviewed owner operation for the independent MealDeck kitchen. Apply after
-- 20261129_external_courier_bookings.sql. No provider calls or activation occur.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
set local check_function_bodies=on;

do $guard$ begin
  if current_user in ('anon','authenticated','service_role','authenticator')
    or to_regnamespace('dishbee_private') is not null
    or to_regclass('mealdeck_private.installation') is null
    or to_regclass('mealdeck_private.courier_booking_intents') is null
    or to_regprocedure('public.mealdeck_courier_booking_record(uuid,uuid,uuid,uuid,uuid,integer,text,boolean,jsonb)') is null
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id is not null)
  then raise exception 'mealdeck_courier_recovery_wrong_installation'; end if;
end $guard$;

-- Return history survives uncertain reads so a later return-leg DELIVERED
-- response cannot resurrect customer completion on the original order.
alter table mealdeck_private.courier_booking_intents add column if not exists return_started_at timestamptz;
update mealdeck_private.courier_booking_intents b set return_started_at=coalesce(
  (select min(a.created_at) from public.mealdeck_ops_audit_log a where a.entity_id=b.order_id
    and a.action in ('courier.booking.record','courier.recovery.record')
    and a.next_value->>'providerStatus'='returning'),
  case when b.provider_status='returning' then b.last_verified_at end)
  where b.return_started_at is null and (b.provider_status='returning' or exists(
    select 1 from public.mealdeck_ops_audit_log a where a.entity_id=b.order_id
      and a.action in ('courier.booking.record','courier.recovery.record')
      and a.next_value->>'providerStatus'='returning'));
create or replace function mealdeck_private.courier_recovery_return_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.return_started_at is not null and new.return_started_at is distinct from old.return_started_at
  then raise exception 'mealdeck_courier_booking_return_immutable'; end if;
  return new;
end $$;
drop trigger if exists courier_recovery_return_immutable on mealdeck_private.courier_booking_intents;
create trigger courier_recovery_return_immutable before update of return_started_at on mealdeck_private.courier_booking_intents
  for each row execute function mealdeck_private.courier_recovery_return_guard();

create table if not exists mealdeck_private.courier_recovery_settings (
  tenant_id uuid not null,
  location_id uuid not null,
  provider text not null check(provider in ('uber_direct','just_eat_go')),
  account text not null check(account ~ '^[A-Za-z0-9_-]{1,128}$'),
  live boolean not null check(live),
  enabled boolean not null default false,
  commissioned_at timestamptz,
  permission_reference text,
  primary key(tenant_id,location_id,provider,account,live),
  check(not enabled or (commissioned_at is not null
    and isfinite(commissioned_at) and nullif(btrim(permission_reference),'') is not null)),
  check(permission_reference is null or length(permission_reference)<=500)
);
alter table mealdeck_private.courier_recovery_settings enable row level security;
revoke all on mealdeck_private.courier_recovery_settings from public,anon,authenticated,service_role;

create table if not exists mealdeck_private.courier_recovery_jobs (
  attempt_id uuid primary key references mealdeck_private.courier_booking_intents(attempt_id),
  revision bigint not null default 1 check(revision>0),
  generation bigint not null default 0 check(generation>=0),
  processed_generation bigint not null default 0 check(processed_generation>=0 and processed_generation<=generation),
  claimed_generation bigint,
  lease_id uuid,
  lease_until timestamptz,
  claimed_version integer,
  provider_booking_id_hint text check(provider_booking_id_hint ~ '^[A-Za-z0-9_-]{1,128}$'),
  next_check_at timestamptz default now(),
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  failures integer not null default 0 check(failures>=0 and failures<=100000),
  problem text check(problem in ('provider_unavailable','identity_mismatch',
    'original_reference_required','configuration_changed','response_uncertain','recovery_conflict')),
  check((lease_id is null)=(lease_until is null)),
  check((lease_id is null)=(claimed_version is null)),
  check((lease_id is null)=(claimed_generation is null))
);
create index if not exists courier_recovery_jobs_due_idx
  on mealdeck_private.courier_recovery_jobs(next_check_at,attempt_id) where next_check_at is not null;
alter table mealdeck_private.courier_recovery_jobs enable row level security;
revoke all on mealdeck_private.courier_recovery_jobs from public,anon,authenticated,service_role;

create table if not exists mealdeck_private.courier_event_receipts (
  provider text not null check(provider in ('uber_direct','just_eat_go')),
  account text not null,
  live boolean not null check(live),
  event_id text not null check(event_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  body_sha256 text not null check(body_sha256 ~ '^[a-f0-9]{64}$'),
  attempt_id uuid not null references mealdeck_private.courier_booking_intents(attempt_id),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  kind text not null check(kind ~ '^[A-Za-z][A-Za-z0-9._:-]{0,79}$'),
  reference text check(reference ~ '^md_[a-f0-9]{32}$'),
  quote_id text not null check(quote_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  provider_booking_id text check(provider_booking_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  primary key(provider,account,live,event_id)
);
create index if not exists courier_event_receipts_attempt_idx
  on mealdeck_private.courier_event_receipts(attempt_id,received_at);
create index if not exists courier_event_receipts_retention_idx
  on mealdeck_private.courier_event_receipts(received_at);
alter table mealdeck_private.courier_event_receipts enable row level security;
revoke all on mealdeck_private.courier_event_receipts from public,anon,authenticated,service_role;

create or replace function mealdeck_private.courier_recovery_assert_scope(
  p_tenant uuid,p_location uuid,p_provider text,p_account text,p_live boolean
) returns void language plpgsql volatile security definer set search_path='' as $$
begin
  if (coalesce(nullif(current_setting('role',true),''),'none')<>'service_role'
      and session_user<>'service_role')
    or p_tenant is null or p_location is null or p_live is distinct from true
    or not exists(select 1 from mealdeck_private.installation
      where singleton and profile='mealdeck-independent-v1' and business_id=p_tenant)
    or not exists(select 1 from public.tenant_locations
      where tenant_id=p_tenant and id=p_location and slug='shared-kitchen' and active)
  then raise exception 'mealdeck_courier_recovery_forbidden' using errcode='42501'; end if;
  -- Lock settings before order/intent/job locks, including the first job seed.
  -- A concurrent withdrawal cannot be missed between admission and claiming.
  perform 1 from mealdeck_private.courier_recovery_settings s
    where s.tenant_id=p_tenant and s.location_id=p_location and s.provider=p_provider
      and s.account=p_account and s.live=p_live and s.enabled
      and s.commissioned_at is not null and s.commissioned_at<=now()
      and nullif(btrim(s.permission_reference),'') is not null for share;
  if not found then raise exception 'mealdeck_courier_recovery_forbidden' using errcode='42501'; end if;
end $$;

-- A settings withdrawal revokes outstanding worker leases and versions the safe
-- metadata. Historical verified delivery evidence and ownership remain intact.
create or replace function mealdeck_private.courier_recovery_settings_changed()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then raise exception 'mealdeck_courier_recovery_settings_identity'; end if;
  if row(new.tenant_id,new.location_id,new.provider,new.account,new.live)
    is distinct from row(old.tenant_id,old.location_id,old.provider,old.account,old.live)
  then raise exception 'mealdeck_courier_recovery_settings_identity'; end if;
  if new is distinct from old then
    update mealdeck_private.courier_recovery_jobs j set revision=j.revision+1,
      lease_id=null,lease_until=null,claimed_version=null,claimed_generation=null,
      next_check_at=case when new.enabled then now() else null end,
      problem=case when new.enabled then null else 'configuration_changed' end
      from mealdeck_private.courier_booking_intents b where b.attempt_id=j.attempt_id
        and b.tenant_id=new.tenant_id and b.location_id=new.location_id
        and b.provider=new.provider and b.account=new.account and b.live=new.live;
  end if;
  return new;
end $$;
drop trigger if exists courier_recovery_settings_changed on mealdeck_private.courier_recovery_settings;
create trigger courier_recovery_settings_changed before update or delete on mealdeck_private.courier_recovery_settings
  for each row execute function mealdeck_private.courier_recovery_settings_changed();

create or replace function mealdeck_private.courier_recovery_safe(p_attempt uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('revision',j.revision,
    'status',case
      when not coalesce(s.enabled and s.commissioned_at<=now(),false) then 'disabled'
      when j.lease_until>now() then 'checking'
      when j.failures>=5 or j.problem in ('identity_mismatch','original_reference_required','configuration_changed')
        or (b.claimed_at<now()-interval '48 hours' and b.state not in ('delivered','returned','failed','rejected'))
        then 'needs_attention'
      when j.failures>0 then 'retrying'
      when j.generation>j.processed_generation then 'waiting'
      when j.last_success_at is not null and j.problem is null then 'current'
      else 'waiting' end,
    'lastAttemptAt',j.last_attempt_at,'lastSuccessAt',j.last_success_at,
    'nextCheckAt',case when s.enabled and s.commissioned_at<=now() and b.claimed_at>=now()-interval '48 hours'
      and b.state in ('submitting','uncertain','booked','returning','cancelled')
      then j.next_check_at else null end,
    'failures',j.failures,'problem',j.problem)
  from mealdeck_private.courier_recovery_jobs j
  join mealdeck_private.courier_booking_intents b on b.attempt_id=j.attempt_id
  left join mealdeck_private.courier_recovery_settings s on s.tenant_id=b.tenant_id
    and s.location_id=b.location_id and s.provider=b.provider and s.account=b.account and s.live=b.live
  where j.attempt_id=p_attempt
$$;

create or replace function mealdeck_private.courier_booking_safe(p_attempt uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('attemptId',b.attempt_id,'orderId',b.order_id,'provider',b.provider,
    'state',b.state,'providerStatus',b.provider_status,'version',b.version,
    'amountPence',(b.quote->>'amountPence')::integer,'currency','GBP',
    'createdAt',b.created_at,'updatedAt',b.updated_at,'lastVerifiedAt',b.last_verified_at,
    'reference',b.reference,'providerBookingId',b.provider_booking_id,
    'orderNumber',mealdeck_private.paid_order_number(b.order_id),
    'recovery',mealdeck_private.courier_recovery_safe(b.attempt_id))
  from mealdeck_private.courier_booking_intents b where b.attempt_id=p_attempt
$$;

-- All staff and background observations pass the same identity/version/result
-- recorder. Only the worker wrapper supplies a null actor; no staff is invented.
create or replace function mealdeck_private.courier_booking_record_result(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_attempt uuid,
  p_expected_version integer,p_account text,p_live boolean,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype; observed timestamptz;
  outcome text; status text; booking_id text; next_state text;
begin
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
  if b.return_started_at is not null and outcome='verified'
    and status in ('created','pickup','dropoff','delivered') then
    outcome:='uncertain'; status:='unknown';
    p_result:=p_result||jsonb_build_object('outcome','uncertain','providerStatus','unknown','reason','return_state_conflict');
  end if;
  next_state:=case when outcome='uncertain' then 'uncertain' when outcome='rejected' then 'rejected'
    when status in ('created','pickup','dropoff') then 'booked' else status end;
  -- A non-null ID is independently identity-verified by the server adapter,
  -- including held cost/status outcomes. Retain it for original-ID recovery.
  if b.provider='uber_direct' and booking_id is not null and booking_id !~ '^del_[A-Za-z0-9_-]{1,124}$'
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  -- JET create is only a 202 request acceptance. Its original quote/request ID
  -- remains the lookup key; only the verified status GET may bind its order ID.
  if b.provider='just_eat_go' and p_result->>'source'<>'status'
    and (outcome='verified' or booking_id is not null)
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  if p_result->>'reason'='return_job_observed' and (b.provider<>'just_eat_go'
    or p_result->>'source'<>'status' or outcome<>'uncertain' or booking_id is null)
  then raise exception 'mealdeck_courier_booking_result_invalid'; end if;
  if b.state in ('rejected','delivered','cancelled','returned','failed') and next_state<>b.state
    and not (b.provider='uber_direct' and b.state='cancelled' and next_state='returned'
      and outcome='verified' and p_result->>'source'='status'
      and booking_id is not distinct from b.provider_booking_id)
  then raise exception 'mealdeck_courier_booking_terminal'; end if;
  update mealdeck_private.courier_booking_intents set state=next_state,provider_status=status,
    provider_booking_id=coalesce(b.provider_booking_id,booking_id),version=version+1,updated_at=now(),
    last_observed_at=observed,last_verified_at=case when outcome='verified' then observed else b.last_verified_at end,
    return_started_at=case when (outcome='verified' and status='returning') or p_result->>'reason'='return_job_observed'
      then coalesce(b.return_started_at,observed) else b.return_started_at end,
    last_result=p_result where attempt_id=p_attempt;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,p_actor,case when p_actor is null then 'courier.recovery.record' else 'courier.booking.record' end,'order',p_order,
      jsonb_build_object('state',b.state,'version',b.version),
      jsonb_build_object('attemptId',p_attempt,'state',next_state,'providerStatus',status,'version',b.version+1));
  return mealdeck_private.courier_booking_internal(p_attempt);
end $$;

create or replace function public.mealdeck_courier_booking_record(
  p_actor uuid,p_tenant uuid,p_location uuid,p_order uuid,p_attempt uuid,
  p_expected_version integer,p_account text,p_live boolean,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
begin
  perform mealdeck_private.courier_booking_assert_scope(p_actor,p_tenant,p_location);
  return mealdeck_private.courier_booking_record_result(p_actor,p_tenant,p_location,p_order,
    p_attempt,p_expected_version,p_account,p_live,p_result);
end $$;

create or replace function public.mealdeck_courier_event_receive(
  p_tenant uuid,p_location uuid,p_provider text,p_account text,p_live boolean,
  p_event_id text,p_digest text,p_occurred_at timestamptz,p_kind text,
  p_reference text default null,p_quote_id text default null,p_provider_booking_id text default null
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype;
  receipt mealdeck_private.courier_event_receipts%rowtype; found_order uuid; hint text;
begin
  perform mealdeck_private.courier_recovery_assert_scope(p_tenant,p_location,p_provider,p_account,p_live);
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9_-]{1,128}$'
    or p_digest is null or p_digest !~ '^[a-f0-9]{64}$'
    or p_kind is null
    or (p_provider='uber_direct' and p_kind<>'event.delivery_status')
    or (p_provider='just_eat_go' and p_kind not in ('COURIERJOBSTATUS','DELIVERYCREATED','CANCELJOBSTATUS','DELIVERYREJECTED'))
    or p_occurred_at is null or not isfinite(p_occurred_at)
    or p_occurred_at<now()-interval '24 hours' or p_occurred_at>now()+interval '5 minutes'
    or p_quote_id is null or p_quote_id !~ '^[A-Za-z0-9_-]{1,128}$'
    or (p_reference is not null and p_reference !~ '^md_[a-f0-9]{32}$')
    or (p_provider_booking_id is not null and p_provider_booking_id !~ '^[A-Za-z0-9_-]{1,128}$')
    or (p_provider='uber_direct' and (p_reference is null or p_provider_booking_id is null
      or p_provider_booking_id !~ '^del_[A-Za-z0-9_-]{1,124}$'))
  then raise exception 'mealdeck_courier_recovery_event_invalid'; end if;

  -- Unknown references receive the same acknowledgement and store no payload.
  select order_id into found_order from mealdeck_private.courier_booking_intents
    where tenant_id=p_tenant and location_id=p_location and provider=p_provider
      and account=p_account and live=p_live and quote->>'quoteId'=p_quote_id
      and (p_reference is null or reference=p_reference) and claimed_at is not null;
  if not found then return jsonb_build_object('received',true,'duplicate',false); end if;
  perform 1 from public.orders where id=found_order for update;
  select * into b from mealdeck_private.courier_booking_intents where order_id=found_order for update;
  if b.provider_booking_id is not null and p_provider_booking_id is not null
      and b.provider_booking_id<>p_provider_booking_id
  then return jsonb_build_object('received',true,'duplicate',false); end if;

  select * into receipt from mealdeck_private.courier_event_receipts
    where provider=p_provider and account=p_account and live=p_live and event_id=p_event_id;
  if found then
    if receipt.body_sha256<>p_digest or receipt.attempt_id<>b.attempt_id
    then raise exception 'mealdeck_courier_recovery_event_conflict'; end if;
    return jsonb_build_object('received',true,'duplicate',true);
  end if;

  -- Keep a bounded status-only receipt ledger. Replays are admitted for only
  -- 24 hours; thirty-day hashes cover that whole window. The per-order ceiling
  -- prevents a faulty provider flooding a single intent; GET polling continues.
  delete from mealdeck_private.courier_event_receipts where (provider,account,live,event_id) in
    (select e.provider,e.account,e.live,e.event_id from mealdeck_private.courier_event_receipts e
      join mealdeck_private.courier_booking_intents owned on owned.attempt_id=e.attempt_id
      where e.provider=p_provider and e.account=p_account and e.live=p_live
        and owned.tenant_id=p_tenant and owned.location_id=p_location
        and e.received_at<now()-interval '30 days' order by e.received_at limit 1000);
  if (select count(*) from mealdeck_private.courier_event_receipts where attempt_id=b.attempt_id)>=512
  then raise exception 'mealdeck_courier_recovery_event_limit'; end if;
  insert into mealdeck_private.courier_event_receipts(provider,account,live,event_id,body_sha256,
    attempt_id,occurred_at,kind,reference,quote_id,provider_booking_id)
    values(p_provider,p_account,p_live,p_event_id,p_digest,b.attempt_id,p_occurred_at,p_kind,
      p_reference,p_quote_id,p_provider_booking_id);

  insert into mealdeck_private.courier_recovery_jobs(attempt_id) values(b.attempt_id)
    on conflict(attempt_id) do nothing;
  select provider_booking_id_hint into hint from mealdeck_private.courier_recovery_jobs
    where attempt_id=b.attempt_id for update;
  if p_provider='uber_direct' and b.provider_booking_id is null and hint is not null
    and hint<>p_provider_booking_id
  then raise exception 'mealdeck_courier_recovery_event_conflict'; end if;
  update mealdeck_private.courier_recovery_jobs set generation=generation+1,revision=revision+1,
    provider_booking_id_hint=case when p_provider='uber_direct'
      then coalesce(b.provider_booking_id,provider_booking_id_hint,p_provider_booking_id)
      else null end,
    next_check_at=case when b.state in ('submitting','uncertain','booked','returning','cancelled')
      and b.claimed_at>=now()-interval '48 hours' then now() else null end
    where attempt_id=b.attempt_id;
  return jsonb_build_object('received',true,'duplicate',false);
end $$;

create or replace function public.mealdeck_courier_recovery_claim(
  p_tenant uuid,p_location uuid,p_provider text,p_account text,p_live boolean,p_limit integer default 1
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare candidate record; b mealdeck_private.courier_booking_intents%rowtype;
  j mealdeck_private.courier_recovery_jobs%rowtype; lease uuid; until_at timestamptz;
  claims jsonb:='[]'::jsonb;
begin
  perform mealdeck_private.courier_recovery_assert_scope(p_tenant,p_location,p_provider,p_account,p_live);
  if p_limit is distinct from 1 then raise exception 'mealdeck_courier_recovery_limit'; end if;
  -- Periodic reads cover lost/no-retry provider events as well as queued events.
  insert into mealdeck_private.courier_recovery_jobs(attempt_id)
    select intent_row.attempt_id from mealdeck_private.courier_booking_intents intent_row
      where intent_row.tenant_id=p_tenant and intent_row.location_id=p_location and intent_row.provider=p_provider
        and intent_row.account=p_account and intent_row.live=p_live
        and intent_row.state in ('submitting','uncertain','booked','returning','cancelled')
        and intent_row.claimed_at>=now()-interval '48 hours'
        and not exists(select 1 from mealdeck_private.courier_recovery_jobs recovery_row where recovery_row.attempt_id=intent_row.attempt_id)
      order by intent_row.claimed_at,intent_row.attempt_id limit 200
    on conflict(attempt_id) do nothing;

  for candidate in select intent_row.order_id,intent_row.attempt_id
    from mealdeck_private.courier_booking_intents intent_row
    join mealdeck_private.courier_recovery_jobs recovery_row on recovery_row.attempt_id=intent_row.attempt_id
    where intent_row.tenant_id=p_tenant and intent_row.location_id=p_location and intent_row.provider=p_provider
      and intent_row.account=p_account and intent_row.live=p_live
      and intent_row.state in ('submitting','uncertain','booked','returning','cancelled')
      and intent_row.claimed_at>=now()-interval '48 hours'
      and recovery_row.next_check_at<=now() and (recovery_row.lease_until is null or recovery_row.lease_until<=now())
    order by recovery_row.next_check_at,intent_row.attempt_id limit 25
  loop
    -- Global order is canonical order -> intent -> recovery job. Skip busy
    -- orders instead of waiting behind staff handover or a second worker.
    perform 1 from public.orders where id=candidate.order_id for update skip locked;
    if not found then continue; end if;
    select * into b from mealdeck_private.courier_booking_intents where attempt_id=candidate.attempt_id for update;
    select * into j from mealdeck_private.courier_recovery_jobs where attempt_id=b.attempt_id for update skip locked;
    if not found or j.next_check_at is null or j.next_check_at>now() or j.lease_until>now()
      or b.state not in ('submitting','uncertain','booked','returning','cancelled')
      or b.claimed_at<now()-interval '48 hours'
    then continue; end if;
    lease:=gen_random_uuid(); until_at:=clock_timestamp()+interval '120 seconds';
    update mealdeck_private.courier_recovery_jobs set lease_id=lease,lease_until=until_at,
      claimed_version=b.version,claimed_generation=generation,last_attempt_at=now(),revision=revision+1
      where attempt_id=b.attempt_id;
    claims:=jsonb_build_array(jsonb_build_object('leaseId',lease,'leaseUntil',until_at,
      'expectedVersion',b.version,
      'providerBookingIdHint',case when b.provider='uber_direct'
        then coalesce(b.provider_booking_id,j.provider_booking_id_hint) else null end,
      'record',jsonb_build_object('attemptId',b.attempt_id,'orderId',b.order_id,
        'provider',b.provider,'account',b.account,'live',b.live,'reference',b.reference,
        'quoteId',b.quote->>'quoteId','amountPence',(b.quote->>'amountPence')::integer,
        'providerBookingId',b.provider_booking_id,'version',b.version)));
    exit;
  end loop;
  return jsonb_build_object('tenantId',p_tenant,'locationId',p_location,'provider',p_provider,
    'account',p_account,'live',p_live,'claims',claims);
end $$;

create or replace function public.mealdeck_courier_recovery_finish(
  p_tenant uuid,p_location uuid,p_attempt uuid,p_lease uuid,p_expected_version integer,
  p_provider text,p_account text,p_live boolean,p_result jsonb default null,p_problem text default null
) returns jsonb language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare b mealdeck_private.courier_booking_intents%rowtype;
  j mealdeck_private.courier_recovery_jobs%rowtype; found_order uuid;
  result jsonb; verified boolean:=false; problem_code text; next_at timestamptz; failure_count integer;
begin
  perform mealdeck_private.courier_recovery_assert_scope(p_tenant,p_location,p_provider,p_account,p_live);
  if p_lease is null or p_attempt is null or p_expected_version is null
    or p_expected_version<=0
    or (p_problem is not null and p_problem not in ('provider_unavailable','identity_mismatch',
      'original_reference_required','configuration_changed','response_uncertain','recovery_conflict'))
    or (p_result is null and p_problem is null)
    or (p_result is not null and (p_result->>'source' is distinct from 'status'
      or p_result->>'outcome' is null or p_result->>'outcome' not in ('verified','uncertain')
      or (p_result->>'outcome'='verified' and p_problem is not null)))
  then raise exception 'mealdeck_courier_recovery_result_invalid'; end if;
  select order_id into found_order from mealdeck_private.courier_booking_intents where attempt_id=p_attempt
    and tenant_id=p_tenant and location_id=p_location and provider=p_provider and account=p_account and live=p_live;
  if not found then raise exception 'mealdeck_courier_recovery_conflict'; end if;
  perform 1 from public.orders where id=found_order for update;
  select * into b from mealdeck_private.courier_booking_intents where attempt_id=p_attempt for update;
  select * into j from mealdeck_private.courier_recovery_jobs where attempt_id=p_attempt for update;
  if not found or j.lease_id is distinct from p_lease or j.lease_until<=clock_timestamp()
  then return jsonb_build_object('saved',false,'conflict',true,'verified',false); end if;
  if j.claimed_version is distinct from p_expected_version or b.version<>p_expected_version then
    update mealdeck_private.courier_recovery_jobs set lease_id=null,lease_until=null,
      claimed_version=null,claimed_generation=null,revision=revision+1,
      next_check_at=now()+interval '10 seconds',problem='recovery_conflict'
      where attempt_id=p_attempt;
    return jsonb_build_object('saved',false,'conflict',true,'verified',false);
  end if;
  problem_code:=p_problem;
  if p_result is not null then
    -- Fenced readback cannot invent a new order, quote, provider, or delivery ID.
    if p_result->>'reference' is distinct from b.reference
      or p_result->>'quoteId' is distinct from b.quote->>'quoteId'
      or (p_result->>'providerBookingId' is not null and b.provider_booking_id is not null
        and p_result->>'providerBookingId'<>b.provider_booking_id)
    then raise exception 'mealdeck_courier_recovery_result_invalid'; end if;
    verified:=p_result->>'outcome'='verified';
    begin
      result:=mealdeck_private.courier_booking_record_result(null,p_tenant,p_location,b.order_id,
        p_attempt,p_expected_version,p_account,p_live,p_result);
    exception when raise_exception then
      -- The shared recorder validates every field before this one known
      -- conflict. Preserve terminal evidence and defer, rather than leaving an
      -- uncounted lease loop after a contradictory or unavailable readback.
      if sqlerrm='mealdeck_courier_booking_terminal' then
        verified:=false; problem_code:='response_uncertain';
      else raise; end if;
    end;
    verified:=verified and coalesce(result->'booking'->>'state'<>'uncertain',false);
    if not verified then problem_code:=coalesce(problem_code,'response_uncertain'); end if;
  elsif problem_code not in ('provider_unavailable','configuration_changed','original_reference_required')
    and b.state not in ('rejected','delivered','cancelled','returned','failed') then
    -- An invalid/mismatched response holds handover immediately. It is not a
    -- verified provider state and does not refresh the last good observation.
    result:=mealdeck_private.courier_booking_record_result(null,p_tenant,p_location,b.order_id,
      p_attempt,p_expected_version,p_account,p_live,jsonb_build_object('source','status','outcome','uncertain',
        'providerBookingId',b.provider_booking_id,'providerStatus','unknown',
        'observedAt',greatest(now(),b.last_observed_at),'reference',b.reference,
        'quoteId',b.quote->>'quoteId','reason',problem_code));
  end if;
  select * into b from mealdeck_private.courier_booking_intents where attempt_id=p_attempt;
  failure_count:=case when verified then 0 else least(100000,j.failures+1) end;
  next_at:=case
    when b.state in ('rejected','delivered','returned','failed') or b.claimed_at<now()-interval '48 hours' then null
    when j.generation>j.claimed_generation then now()
    when verified and b.state='cancelled' then now()+interval '5 minutes'
    when verified then now()+interval '30 seconds'
    else now()+make_interval(secs=>least(600,30*power(2,least(failure_count-1,5))::integer)) end;
  update mealdeck_private.courier_recovery_jobs set lease_id=null,lease_until=null,
    claimed_version=null,claimed_generation=null,revision=revision+1,
    processed_generation=greatest(processed_generation,j.claimed_generation),
    last_success_at=case when verified then (p_result->>'observedAt')::timestamptz else last_success_at end,
    next_check_at=next_at,failures=failure_count,problem=case when verified then null else problem_code end
    where attempt_id=p_attempt;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,null,'courier.recovery.check','order',b.order_id,
      jsonb_build_object('attemptId',p_attempt,'verified',verified,'problem',problem_code));
  return jsonb_build_object('saved',true,'conflict',false,'verified',verified);
end $$;

-- New source commands remain scoped staff actions. Recovery exposes only these
-- three service-only RPCs; private tables and helpers are never Data API methods.
do $acl$ declare f record; begin
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='mealdeck_private' and (p.proname like 'courier_recovery_%'
      or p.proname='courier_booking_record_result')
  loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature); end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in
      ('mealdeck_courier_event_receive','mealdeck_courier_recovery_claim','mealdeck_courier_recovery_finish')
  loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $acl$;
commit;

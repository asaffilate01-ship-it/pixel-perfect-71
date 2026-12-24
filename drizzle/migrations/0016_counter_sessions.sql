-- MealDeck only. Browser roles have no direct table access.
create table mealdeck_private.counter_devices(
 id uuid primary key default gen_random_uuid(),tenant uuid not null,location uuid not null,
 label text not null check(length(label) between 1 and 45), actor uuid not null,
 invitation bytea,expires timestamptz,key_hash bytea,last_seen timestamptz,revoked timestamptz,
 status text not null default 'pairing',created timestamptz not null default clock_timestamp()
);
create table mealdeck_private.counter_links(
 digest bytea primary key,tenant uuid not null,location uuid not null,device uuid references mealdeck_private.counter_devices,
 actor uuid, destination text not null check(destination in ('cash','phone')),
 basket text not null check(octet_length(basket) between 10 and 32000),
 expires timestamptz not null, check((device is null)<>(actor is null))
);
create index counter_link_cleanup on mealdeck_private.counter_links(expires);
create table mealdeck_private.counter_shifts(
 id uuid primary key default gen_random_uuid(),tenant uuid not null,location uuid not null,
 opened timestamptz not null default clock_timestamp(), opened_by uuid not null,
 opening integer not null check(opening between 0 and 100000000),
 closed timestamptz,closed_by uuid, counted integer check(counted between 0 and 100000000),
 expected bigint,sales bigint,sale_count integer,sequence_no integer,
 unique(tenant,location,sequence_no)
);
create unique index one_open_counter on mealdeck_private.counter_shifts(tenant,location) where closed is null;
create table mealdeck_private.counter_entries(
 id uuid primary key,shift uuid not null references mealdeck_private.counter_shifts,
 actor uuid not null,at timestamptz not null default clock_timestamp(),
 kind text not null check(kind in ('in','out','refund')),amount integer not null check(amount between 1 and 100000000),
 reason text not null check(length(reason) between 2 and 80)
);
create table mealdeck_private.counter_allocations(
 order_id uuid primary key,shift uuid references mealdeck_private.counter_shifts,tenant uuid not null,location uuid not null
);
alter table mealdeck_private.counter_devices enable row level security;
alter table mealdeck_private.counter_links enable row level security;
alter table mealdeck_private.counter_shifts enable row level security;
alter table mealdeck_private.counter_entries enable row level security;
alter table mealdeck_private.counter_allocations enable row level security;
revoke all on mealdeck_private.counter_devices,mealdeck_private.counter_links,mealdeck_private.counter_shifts,
 mealdeck_private.counter_entries,mealdeck_private.counter_allocations from public,anon,authenticated,service_role;
--> statement-breakpoint
create function public.md_counter_manage(p_tenant uuid,p_location uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=auth.uid(); op text:=p_data->>'action'; tok text; n integer; expected_value bigint;
 s mealdeck_private.counter_shifts%rowtype; amount_total bigint; sale_total bigint; sale_n integer; result jsonb;
begin
 if a is null or (auth.jwt()->>'aal') is distinct from 'aal2' or p_tenant is null or p_location is null then raise exception 'MFA required'; end if;
 perform public.md_trade(p_tenant,p_location,'{"action":"read"}'::jsonb);
 if not (with scoped as (
   select v from public.mealdeck_ops_my_access() x cross join lateral
    jsonb_array_elements(case when jsonb_typeof(to_jsonb(x))='array' then to_jsonb(x) else jsonb_build_array(to_jsonb(x)) end) v
    where v->>'tenant_id'=p_tenant::text and (v->>'location_id' is null or v->>'location_id'=p_location::text)
  ) select exists(select 1 from scoped where v->>'role' in ('owner','admin'))
   and not exists(select 1 from scoped where (v->'deny_permissions') ?| array['finance.read','finance.manage','staff.manage']) )
 then raise exception 'Manager required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||p_location::text||'counter',0));
 if op='enrol' then
  tok:=gen_random_uuid()::text;
  insert into mealdeck_private.counter_devices(tenant,location,label,actor,invitation,expires)
   values(p_tenant,p_location,btrim(p_data->>'label'),a,sha256(convert_to(tok,'UTF8')),clock_timestamp()+interval '5 minutes');
  return jsonb_build_object('invitation',tok);
 elsif op='revoke' then
  update mealdeck_private.counter_devices set revoked=clock_timestamp(),key_hash=null,invitation=null,status='revoked'
   where id=(p_data->>'id')::uuid and tenant=p_tenant and location=p_location and revoked is null;
  if not found then raise exception 'Unknown device';end if;
  delete from mealdeck_private.counter_links where device=(p_data->>'id')::uuid;
 elsif op not in ('read','open','move','close') or op is null then raise exception 'Invalid action';end if;
 select * into s from mealdeck_private.counter_shifts where tenant=p_tenant and location=p_location and closed is null for update;
 if op='open' then
  if s.id is not null then raise exception 'Already open';end if;
  -- Establish a first-installation boundary. Never attach older sales to a new shift.
  if not exists(select 1 from mealdeck_private.counter_shifts where tenant=p_tenant and location=p_location) then
   insert into mealdeck_private.counter_allocations(order_id,tenant,location)
    select order_id,p_tenant,p_location from mealdeck_private.cash_orders where tenant_id=p_tenant and location_id=p_location;
  end if;
  insert into mealdeck_private.counter_shifts(tenant,location,opened_by,opening)
    values(p_tenant,p_location,a,(p_data->>'amount')::integer) returning * into s;
 elsif op in ('move','close') then
  if s.id is null or s.id is distinct from (p_data->>'shift')::uuid then raise exception 'Shift changed';end if;
  if op='move' then
    insert into mealdeck_private.counter_entries(id,shift,actor,kind,amount,reason)
     values((p_data->>'id')::uuid,s.id,a,p_data->>'kind',(p_data->>'amount')::integer,btrim(p_data->>'reason'));
  end if;
 end if;
 if s.id is not null then
  select coalesce(sum(case when kind='in' then amount else -amount end),0) into amount_total
   from mealdeck_private.counter_entries where shift=s.id;
  -- Allocate exactly the visible immutable cash rows. Any later commit is unallocated until next count.
  if op='close' then
   if (p_data->>'amount') is null then raise exception 'Count required';end if;
   insert into mealdeck_private.counter_allocations(order_id,tenant,location,shift)
    select c.order_id,p_tenant,p_location,s.id from mealdeck_private.cash_orders c where c.tenant_id=p_tenant and c.location_id=p_location
      and not exists(select 1 from mealdeck_private.counter_allocations r where r.order_id=c.order_id);
  end if;
  select count(*),coalesce(sum(c.amount_pence),0) into sale_n,sale_total
    from mealdeck_private.cash_orders c left join mealdeck_private.counter_allocations r on r.order_id=c.order_id
    where c.tenant_id=p_tenant and c.location_id=p_location and
      (case when op='close' then r.shift=s.id else r.order_id is null end);
  expected_value:=s.opening+amount_total+sale_total;
  if op='close' then
   if expected_value is distinct from (p_data->>'expected')::bigint or sale_n is distinct from (p_data->>'sales')::int then raise exception 'Totals changed';end if;
   select coalesce(max(sequence_no),0)+1 into n from mealdeck_private.counter_shifts where tenant=p_tenant and location=p_location;
   update mealdeck_private.counter_shifts set closed=clock_timestamp(),closed_by=a,counted=(p_data->>'amount')::integer,
     expected=expected_value,sales=sale_total,sale_count=sale_n,sequence_no=n where id=s.id;
   s.id:=null;
  end if;
 end if;
 select jsonb_build_object('devices',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',label,'status',
    case when key_hash is null and expires<clock_timestamp() then 'expired' when key_hash is not null and last_seen<clock_timestamp()-interval '70 seconds' then 'offline' else status end,
    'lastSeen',last_seen) order by created desc) from mealdeck_private.counter_devices where tenant=p_tenant and location=p_location and revoked is null),'[]'::jsonb),
   'current',case when s.id is not null then jsonb_build_object('id',s.id,'float',s.opening,'expected',expected_value,'sales',sale_n,'gross',sale_total,'adjustments',amount_total) end,
   'history',coalesce((select jsonb_agg(x order by x.number desc) from
     (select sequence_no as number,closed,opening,sales,sale_count,expected,counted,counted-expected as variance
      from mealdeck_private.counter_shifts where tenant=p_tenant and location=p_location and closed is not null order by sequence_no desc limit 30)x),'[]'::jsonb))
 into result;
 return result;
end $$;
revoke all on function public.md_counter_manage(uuid,uuid,jsonb) from public,anon,service_role;
grant execute on function public.md_counter_manage(uuid,uuid,jsonb) to authenticated;
--> statement-breakpoint
create function public.md_counter_link(p_tenant uuid,p_location uuid,p_actor uuid,p_key text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare op text:=p_data->>'action'; dest text:=p_data->>'destination'; device_id uuid; tok text; raw text;
begin
 if p_tenant is null or p_location is null then raise exception 'Missing scope'; end if;
 if p_actor is not null then perform mealdeck_private.cash_authorize_locked(p_actor,p_tenant,p_location);end if;
 if op='pair' then
  tok:=gen_random_uuid()::text;
  update mealdeck_private.counter_devices set invitation=null,key_hash=sha256(convert_to(tok,'UTF8')),last_seen=clock_timestamp(),status='online'
   where tenant=p_tenant and location=p_location and invitation=sha256(convert_to(p_data->>'token','UTF8'))
   and expires>clock_timestamp() and revoked is null returning id into device_id;
  if not found then raise exception 'Invalid pairing';end if;
  return jsonb_build_object('key',tok);
 elsif op in ('issue','heartbeat') and p_actor is null then
  update mealdeck_private.counter_devices set last_seen=clock_timestamp(),status=case when p_data->>'status'='closed' then 'closed' else 'online' end
   where tenant=p_tenant and location=p_location and key_hash=sha256(convert_to(p_key,'UTF8')) and revoked is null returning id into device_id;
  if not found then raise exception 'Pairing required';end if;
  if op='heartbeat' then return '{"ok":true}'::jsonb;end if;
 end if;
 delete from mealdeck_private.counter_links where expires<=clock_timestamp();
 if op='issue' then
  if p_actor is not null and dest is distinct from 'phone' then raise exception 'Invalid staff destination';end if;
  tok:=gen_random_uuid()::text;
  insert into mealdeck_private.counter_links values(sha256(convert_to(tok,'UTF8')),p_tenant,p_location,device_id,p_actor,dest,p_data->>'basket',clock_timestamp()+interval '5 minutes');
  return jsonb_build_object('token',tok);
 elsif op='claim' then
  if (dest='cash') is distinct from (p_actor is not null) then raise exception 'Wrong recipient';end if;
  delete from mealdeck_private.counter_links where digest=sha256(convert_to(p_data->>'token','UTF8')) and tenant=p_tenant
   and location=p_location and destination=dest and expires>clock_timestamp() returning basket into raw;
  if not found then raise exception 'Expired or redeemed';end if;
  return jsonb_build_object('basket',raw);
 end if;
 raise exception 'Invalid operation';
end $$;
revoke all on function public.md_counter_link(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.md_counter_link(uuid,uuid,uuid,text,jsonb) to service_role;

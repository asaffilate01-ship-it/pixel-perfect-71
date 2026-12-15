-- Apply only on the verified MealDeck project after review.
begin;
create table public.mealdeck_hubrise_dev_events (
  tenant_id uuid not null check (tenant_id = '94f97f02-70ec-445a-87a4-b51c0956d193'),
  location_id uuid not null check (location_id = 'a0ba64ac-e268-44d3-8345-fce8d24999b6'),
  event_id text not null check (event_id ~ '^[a-zA-Z0-9-]{1,60}$'),
  order_id text not null check (order_id ~ '^[a-zA-Z0-9-]{1,60}$'),
  cancelled boolean not null,
  received_at timestamptz not null default now(),
  primary key (tenant_id, location_id, event_id)
);
alter table public.mealdeck_hubrise_dev_events enable row level security;
revoke all on public.mealdeck_hubrise_dev_events from public, anon, authenticated, service_role;
grant select, insert on public.mealdeck_hubrise_dev_events to service_role;
create index on public.mealdeck_hubrise_dev_events (tenant_id, location_id, received_at desc);
-- Server-only activation for the verified Luton developer connection.
create table public.mealdeck_hubrise_dev_control (
  tenant_id uuid not null check (tenant_id = '94f97f02-70ec-445a-87a4-b51c0956d193'),
  location_id uuid not null check (location_id = 'a0ba64ac-e268-44d3-8345-fce8d24999b6'),
  admin_id uuid not null,
  enabled boolean not null default false,
  primary key (tenant_id,location_id)
);
alter table public.mealdeck_hubrise_dev_control enable row level security;
revoke all on public.mealdeck_hubrise_dev_control from public, anon, authenticated, service_role;
grant select on public.mealdeck_hubrise_dev_control to service_role;
insert into public.mealdeck_hubrise_dev_control(tenant_id,location_id,admin_id,enabled)
select a.tenant_id,l.id,a.user_id,true
from public.mealdeck_ops_staff_access a
join public.tenants t on t.id=a.tenant_id and t.slug='mealdeck' and t.active
join public.tenant_locations l on l.tenant_id=t.id and l.active
where a.enabled and a.role='owner' and a.location_id is null
and t.id='94f97f02-70ec-445a-87a4-b51c0956d193'
and l.id='a0ba64ac-e268-44d3-8345-fce8d24999b6';
do $$ begin
 if (select count(*) from public.mealdeck_hubrise_dev_control) <> 1 then
  raise exception 'Expected exactly one Luton developer owner';
 end if;
end $$;
select cron.schedule('mealdeck-luton-dev-events-expiry','17 3 * * *',
  $job$delete from public.mealdeck_hubrise_dev_events where received_at < now()-interval '30 days'$job$);
notify pgrst, 'reload schema';
commit;

-- Apply only on the verified MealDeck project after review.
begin;
create table public.mealdeck_hubrise_dev_events (
  tenant_id uuid not null,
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
commit;

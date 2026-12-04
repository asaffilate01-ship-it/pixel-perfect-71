begin;
set local lock_timeout='5s';
do $$
begin
  if to_regnamespace('dishbee_private') is not null or not exists (
    select from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1'
  ) or to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'Independent MealDeck and pg_cron required';
  end if;
end $$;

alter table public.menu_item_channel_rules add column if not exists mealdeck_restock_at timestamptz;
create index if not exists mealdeck_due_menu_stock on public.menu_item_channel_rules(mealdeck_restock_at)
  where mealdeck_restock_at is not null;

-- Any later visibility decision, including another explicit sold-out write,
-- supersedes the scheduled one. Prices can still be edited independently.
create or replace function mealdeck_private.clear_menu_restock() returns trigger
language plpgsql set search_path='' as $$
begin
  new.mealdeck_restock_at := null;
  return new;
end $$;
create or replace trigger clear_menu_restock before update of visible on public.menu_item_channel_rules
for each row execute function mealdeck_private.clear_menu_restock();

create or replace function public.mealdeck_ops_timed_stock(p_tenant uuid,p_location uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not mealdeck_ops_private.can(p_tenant,p_location,'menu.write') then raise exception 'mealdeck_ops_forbidden'; end if;
  if not exists(select from cron.job where jobname='mealdeck-expire-menu-stock' and active and database=current_database()) then
    raise exception 'mealdeck_stock_scheduler_unavailable';
  end if;
  return (select coalesce(jsonb_object_agg(menu_item_id,mealdeck_restock_at),'{}'::jsonb)
    from public.menu_item_channel_rules where tenant_id=p_tenant and location_id=p_location
    and channel_key='mealdeck' and mealdeck_restock_at is not null);
end $$;

create or replace function public.mealdeck_ops_hold_stock_today(p_tenant uuid,p_location uuid,p_item uuid,p_basis text)
returns timestamptz language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare deadline timestamptz := ((clock_timestamp() at time zone 'Europe/London')::date+1)::timestamp at time zone 'Europe/London';
begin
  perform public.mealdeck_ops_timed_stock(p_tenant,p_location);
  if exists(select from auth.mfa_factors where user_id=auth.uid() and status='verified')
    and (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'mealdeck_stock_mfa_required'; end if;
  if not exists(select from public.menu_items where tenant_id=p_tenant and id=p_item and active for update)
    then raise exception 'mealdeck_publication_conflict'; end if;
  if to_regprocedure('public.mealdeck_ops_menu_visibility_checked(uuid,uuid,uuid,text,boolean)') is not null then
    if exists(select from public.menu_item_channel_rules where tenant_id=p_tenant and location_id=p_location
      and channel_key='mealdeck' and menu_item_id=p_item and not visible) then raise exception 'mealdeck_publication_conflict'; end if;
    perform public.mealdeck_ops_menu_visibility_checked(p_tenant,p_location,p_item,p_basis,false);
  else
    -- Materialise the default visible rule so concurrent legacy stock writes also serialize.
      insert into public.menu_item_channel_rules(tenant_id,location_id,channel_key,menu_item_id,visible)
        values(p_tenant,p_location,'mealdeck',p_item,true) on conflict do nothing;
      if not (select visible from public.menu_item_channel_rules where tenant_id=p_tenant and location_id=p_location
        and channel_key='mealdeck' and menu_item_id=p_item for update) then raise exception 'mealdeck_publication_conflict'; end if;
    perform public.mealdeck_ops_set_menu_visibility(p_tenant,p_location,p_item,false);
  end if;
  update public.menu_item_channel_rules set mealdeck_restock_at=deadline where tenant_id=p_tenant and location_id=p_location
    and channel_key='mealdeck' and menu_item_id=p_item;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.stock_hold','menu_item',p_item,jsonb_build_object('until',deadline));
  return deadline;
end $$;

-- Compare the displayed deadline inside the write. An expired or replaced
-- hold must be reviewed before a staff member changes its duration.
create or replace function public.mealdeck_ops_keep_sold_out(
  p_tenant uuid,p_location uuid,p_item uuid,p_expected_until timestamptz
) returns boolean language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
begin
  if not mealdeck_ops_private.can(p_tenant,p_location,'menu.write') then raise exception 'mealdeck_ops_forbidden'; end if;
  if exists(select from auth.mfa_factors where user_id=auth.uid() and status='verified')
    and (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'mealdeck_stock_mfa_required'; end if;
  update public.menu_item_channel_rules set mealdeck_restock_at=null,updated_at=now()
    where tenant_id=p_tenant and location_id=p_location and menu_item_id=p_item and channel_key='mealdeck'
      and not visible and mealdeck_restock_at=p_expected_until and mealdeck_restock_at>clock_timestamp();
  if not found then raise exception 'mealdeck_stock_hold_changed' using errcode='40001'; end if;
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,actor_id,action,entity_type,entity_id,previous_value,next_value)
    values(p_tenant,p_location,auth.uid(),'menu.cancel_restock','menu_item',p_item,
      jsonb_build_object('until',p_expected_until),jsonb_build_object('visible',false));
  return true;
end $$;
revoke all on function public.mealdeck_ops_keep_sold_out(uuid,uuid,uuid,timestamptz) from public,anon,service_role;
grant execute on function public.mealdeck_ops_keep_sold_out(uuid,uuid,uuid,timestamptz) to authenticated;

create or replace function mealdeck_private.expire_menu_stock() returns void
language sql security definer set search_path='' as $$
  with expired as (
    update public.menu_item_channel_rules r set visible=true,updated_at=now()
    where channel_key='mealdeck' and not visible and mealdeck_restock_at<=now()
    and exists(select from public.menu_items i where i.id=r.menu_item_id and i.tenant_id=r.tenant_id and i.active)
    returning tenant_id,location_id,menu_item_id
  )
  insert into public.mealdeck_ops_audit_log(tenant_id,location_id,action,entity_type,entity_id,next_value)
    select tenant_id,location_id,'menu.automatic_restock','menu_item',menu_item_id,jsonb_build_object('visible',true) from expired;
  update public.menu_item_channel_rules set mealdeck_restock_at=null where channel_key='mealdeck' and mealdeck_restock_at<=now();
$$;
revoke all on function mealdeck_private.expire_menu_stock(),mealdeck_private.clear_menu_restock() from public,anon,authenticated,service_role;
revoke all on function public.mealdeck_ops_timed_stock(uuid,uuid),public.mealdeck_ops_hold_stock_today(uuid,uuid,uuid,text) from public,anon,service_role;
grant execute on function public.mealdeck_ops_timed_stock(uuid,uuid),public.mealdeck_ops_hold_stock_today(uuid,uuid,uuid,text) to authenticated;
select cron.schedule('mealdeck-expire-menu-stock','* * * * *','select mealdeck_private.expire_menu_stock()');
notify pgrst, 'reload schema';
commit;

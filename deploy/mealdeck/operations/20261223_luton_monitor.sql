begin;
set local lock_timeout='5s';
do $$ begin
 if to_regnamespace('dishbee_private') is not null or not exists(select from mealdeck_private.installation i join public.tenant_locations l on l.tenant_id=i.business_id where i.singleton and i.profile='mealdeck-independent-v1' and l.id='a0ba64ac-e268-44d3-8345-fce8d24999b6' and l.active and l.timezone='Europe/London') then raise exception 'Luton only'; end if;
end $$;
create function public.md_trade_stock(p_tenant uuid,p_location uuid,p_items jsonb,p_visible boolean)
returns integer language plpgsql security definer set search_path='' as $$
declare x record; n integer:=0;
begin
 if p_location is distinct from 'a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid or auth.uid() is null or
 (auth.jwt()->>'aal') is distinct from 'aal2' or not coalesce(mealdeck_ops_private.can(p_tenant,p_location,'menu.write') and mealdeck_ops_private.can(p_tenant,p_location,'menu.read'),false) then raise exception 'forbidden'; end if;
 if p_visible is null or p_items is null or jsonb_array_length(p_items) not between 1 and 200 then raise exception 'invalid selection'; end if;
 for x in select * from jsonb_to_recordset(p_items) as t(id uuid,brand uuid,name text) order by id loop
  perform 1 from public.menu_items where id=x.id and tenant_id=p_tenant and brand_id=x.brand and name=x.name and active for update;
  if not found then raise exception 'product changed'; end if;
  perform 1 from public.menu_item_channel_rules where tenant_id=p_tenant and location_id=p_location and menu_item_id=x.id and channel_key='mealdeck' for update;
  if not exists(select from public.mealdeck_ops_menu_list(p_tenant,p_location) m where m.item_id=x.id and m.visible<>p_visible)
     then raise exception 'stock changed'; end if;
  if public.mealdeck_ops_set_menu_visibility(p_tenant,p_location,x.id,p_visible) is distinct from true then raise exception 'stock unconfirmed'; end if;
  n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.md_trade_stock(uuid,uuid,jsonb,boolean) from public,anon,service_role;
grant execute on function public.md_trade_stock(uuid,uuid,jsonb,boolean) to authenticated;

-- Probe anonymous checkout only, without retaining body, cookies or headers.
create table mealdeck_private.md_probe(id bigint primary key,started timestamptz not null default clock_timestamp());
revoke all on mealdeck_private.md_probe from public,anon,authenticated,service_role;
create function mealdeck_private.md_tick() returns void language plpgsql security definer set search_path='' as $$
declare
 t uuid; l uuid:='a0ba64ac-e268-44d3-8345-fce8d24999b6'; sample record; body jsonb; method text; ok boolean;
begin
 if not pg_try_advisory_xact_lock(651963027) then return; end if;
 select business_id into strict t from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1';
 for sample in select q.*,r.status_code,r.content from mealdeck_private.md_probe q left join net._http_response r on r.id=q.id
 where r.id is not null or q.started<now()-interval '90 seconds' loop
  body:=null;
  if sample.status_code=200 then begin body:=sample.content::jsonb;exception when invalid_text_representation then body:=null;end;end if;
  ok:=jsonb_typeof(body->'kitchen')='object' and jsonb_typeof(body->'available')='boolean' and jsonb_typeof(body->'fulfilments')='array';
  foreach method in array array['collection','delivery'] loop
   insert into public.md_trade_log(tenant,location,at,channel,action,actual,connection)
   values(t,l,sample.started,method,'observe',case when ok then (body->>'available')::boolean and (body->'fulfilments') ? (case when method='delivery' then 'delivery' else 'pickup' end) end,case when ok then 'Reached' else 'Unknown' end);
  end loop;
  delete from mealdeck_private.md_probe where id=sample.id;
 end loop;
 insert into mealdeck_private.md_probe(id) select net.http_get(url:='https://mealdeck.co.uk/api/checkout',timeout_milliseconds:=12000);
end $$;
revoke all on function mealdeck_private.md_tick() from public,anon,authenticated,service_role;
select cron.schedule('mealdeck-luton-website-monitor','* * * * *','select mealdeck_private.md_tick()');
select mealdeck_private.md_tick();
commit;

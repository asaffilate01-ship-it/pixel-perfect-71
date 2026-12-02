-- Run after installing the order promo schema and the two LOAD’D Munch Boxes.
do $activate$
declare tenant uuid; kitchen uuid; a uuid; b uuid;
begin
 if to_regnamespace('dishbee_private') is not null then raise exception 'Wrong installation'; end if;
 select business_id into strict tenant from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' for update;
 select id into strict kitchen from public.tenant_locations where tenant_id=tenant and slug='shared-kitchen' and active;
 select id into strict a from public.menu_items where tenant_id=tenant and sku='loadd-munch-boxes-munch-box-1';
 select id into strict b from public.menu_items where tenant_id=tenant and sku='loadd-munch-boxes-munch-box-2';
 insert into mealdeck_private.order_promos(slug,tenant_id,location_id,item_a,item_b,opens_at,closes_at,draws_at)
 values ('munchbox-cinema-20261203',tenant,kitchen,a,b,'2026-12-03 00:00Z','2026-12-07 00:00Z','2026-12-07 19:00Z')
 on conflict(slug) do nothing;
 if not exists(select 1 from mealdeck_private.order_promos where slug='munchbox-cinema-20261203'
 and tenant_id=tenant and location_id=kitchen and item_a=a and item_b=b) then raise exception 'Existing campaign has different products'; end if;
end $activate$;

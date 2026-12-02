-- psql variables sku_a and sku_b are the two owner-confirmed Luton menu SKUs.
\set ON_ERROR_STOP on
insert into mealdeck_private.order_promos(slug,tenant_id,location_id,item_a,item_b,opens_at,closes_at,draws_at)
values ('munchbox-cinema-20261203',(select business_id from mealdeck_private.installation where singleton),
 (select l.id from public.tenant_locations l join mealdeck_private.installation i on i.business_id=l.tenant_id where l.slug='shared-kitchen'),
 (select m.id from public.menu_items m join mealdeck_private.installation i on i.business_id=m.tenant_id where m.sku=:'sku_a'),
 (select m.id from public.menu_items m join mealdeck_private.installation i on i.business_id=m.tenant_id where m.sku=:'sku_b'),
 '2026-12-03 00:00Z','2026-12-07 00:00Z','2026-12-07 19:00Z');

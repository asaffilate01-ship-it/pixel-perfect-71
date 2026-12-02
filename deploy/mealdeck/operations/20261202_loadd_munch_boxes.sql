-- Install both configurable boxes in the independent Luton menu, atomically.
begin;
set local lock_timeout='5s';
do $boxes$
declare
 tenant uuid; kitchen uuid; brand uuid; category uuid; station uuid; item uuid; grp uuid;
 g record; o record; b record; group_key text; option_key text; sku text;
 groups jsonb:='[]'; items jsonb:='[]'; bindings jsonb:='[]'; options jsonb;
 group_keys text[]:='{}'; def text; sig regprocedure; prior text;
begin
 if to_regnamespace('dishbee_private') is not null or current_user in ('anon','authenticated','service_role')
 then raise exception 'Independent MealDeck database owner required'; end if;
 select business_id into strict tenant from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' for update;
 if exists(select 1 from public.mealdeck_ops_audit_log where tenant_id=tenant and action='catalogue.loadd_munch_boxes_20261202') then return; end if;
 select id into strict kitchen from public.tenant_locations where tenant_id=tenant and slug='shared-kitchen' and active;
 select id into strict brand from public.tenant_brands where tenant_id=tenant and slug='loadd' and active;
 select id into strict station from public.kitchen_stations where tenant_id=tenant and location_id=kitchen and code='SHARED' and active;
 lock table public.menu_items in share row exclusive mode;
 insert into public.menu_categories(tenant_id,brand_id,slug,name,active,sort_order)
 values(tenant,brand,'munch-boxes','Munch Boxes',true,
  (select coalesce(min(c.sort_order),1)-1 from public.menu_categories c where c.tenant_id=tenant and c.brand_id=brand)) returning id into category;

 for g in select * from (values
 ('burger','Burger',array['The Ace','The Cruncher','Big Flame']),
 ('donner','Stir-fry donner flavour',array['Plain','Fiery Sweet Chilli','Dynamite','Korean BBQ']),
 ('chicken','Wings or tenders',array['3 wings','3 tenders']),
 ('flavour','Wings or tenders flavour',array['Plain Flavour','Korean BBQ','Dynamite','Fiery Sweet Chilli']),
 ('fries','Load’d fries',array['Beef Load’d Fries','Chicken Load’d Fries']),
 ('drink','Included drink',array['Coke','Pepsi Max','Tango Apple','Water Bottle'])
 ) x(key,label,choices) loop
  group_key:='loadd-munch-'||g.key;
  grp:=extensions.uuid_generate_v5(tenant,'mealdeck-launch-v1:group:'||group_key);
  group_keys:=array_append(group_keys,group_key);
  insert into public.modifier_groups(id,tenant_id,name,min_select,max_select)
  values(grp,tenant,'Munch Box · '||g.label,1,1);
  options:='[]';
  for o in select label,lower(replace(replace(label,'’',''),' ','-')) as slug from unnest(g.choices) label loop
   option_key:=group_key||'-'||o.slug;
   insert into public.modifier_options(id,tenant_id,group_id,name,price_delta_pence,active)
   values(extensions.uuid_generate_v5(tenant,'mealdeck-launch-v1:option:'||option_key),tenant,grp,o.label,
    0,true);
   options:=options||jsonb_build_object('id',option_key,'allowed',true);
   if g.key='drink' then
    bindings:=bindings||jsonb_build_object('option',option_key,'group',group_key,'brand','loadd','sku','loadd-cans-drinks-'||o.slug);
   end if;
  end loop;
  groups:=groups||jsonb_build_object('id',group_key,'options',options);
 end loop;

 for b in select * from (values(1,2000,''),(2,2500,', lamb chops')) x(n,price,extra) loop
  sku:='loadd-munch-boxes-munch-box-'||b.n;
  if exists(select 1 from public.menu_items m where m.tenant_id=tenant and m.sku='loadd-munch-boxes-munch-box-'||b.n)
  then raise exception 'Existing box requires reconciliation'; end if;
  insert into public.menu_items(tenant_id,brand_id,category_id,name,description,price_pence,sku,active)
  values(tenant,brand,category,'Munch Box '||b.n,'Choose The Ace, The Cruncher or Big Flame as your burger. Includes stir-fry donner, mac & cheese, 3 wings or 3 tenders, 2 chilli bites'||b.extra||', beef or chicken Load’d fries and a drink.',b.price,sku,true)
  returning id into item;
  insert into public.menu_item_modifier_groups(tenant_id,item_id,group_id,sort_order)
  select tenant,item,extensions.uuid_generate_v5(tenant,'mealdeck-launch-v1:group:'||k),pos-1 from unnest(group_keys) with ordinality as x(k,pos);
  insert into public.menu_item_station_routes(tenant_id,location_id,item_id,station_id,prep_kind) values(tenant,kitchen,item,station,'prep');
  insert into public.menu_item_channel_rules(tenant_id,location_id,channel_key,menu_item_id,visible) values(tenant,kitchen,'mealdeck',item,true);
  items:=items||jsonb_build_object('sku',sku,'brand','loadd','groups',to_jsonb(group_keys));
 end loop;

 -- Extend the reviewed manifests, preserving the installed stock, quote and public-menu wrappers.
 sig:='mealdeck_private.public_menu_before_included_stock()'::regprocedure;
 select md5(prosrc),pg_get_functiondef(oid) into prior,def from pg_proc where oid=sig;
 if prior<>'29ca45226d72512c1f21c38be46ee8f2' then raise exception 'Unexpected public catalogue version'; end if;
 def:=replace(def,'"items":[','"items":['||substr(items::text,2,length(items::text)-2)||',');
 execute replace(def,'"groups":[{','"groups":['||substr(groups::text,2,length(groups::text)-2)||',{');
 sig:='mealdeck_private.included_drink_stock_bindings(uuid)'::regprocedure;
 select md5(prosrc),pg_get_functiondef(oid) into prior,def from pg_proc where oid=sig;
 if prior<>'24f016f9c04e02c1db294147e2af6a79' then raise exception 'Unexpected drink stock bindings'; end if;
 execute replace(def,'"bindings":[','"bindings":['||substr(bindings::text,2,length(bindings::text)-2)||',');
 if (select count(*) from jsonb_array_elements(public.mealdeck_public_menu()->'items') row
 where row->>'sku' in ('loadd-munch-boxes-munch-box-1','loadd-munch-boxes-munch-box-2')
 and (select count(*) from jsonb_object_keys(row->'options'))=19)<>2 then raise exception 'Munch Box menu verification failed'; end if;
 insert into public.mealdeck_ops_audit_log(tenant_id,location_id,action,entity_type,entity_id,next_value)
 values(tenant,kitchen,'catalogue.loadd_munch_boxes_20261202','catalogue',brand,jsonb_build_object('items',items));
end $boxes$;
commit;

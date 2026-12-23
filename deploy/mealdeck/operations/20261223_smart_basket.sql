-- Install on the dedicated MealDeck database after the trading controls.
begin;
set local lock_timeout='5s';
do $$begin
 if to_regnamespace('dishbee_private') is not null or not exists(
 select from mealdeck_private.installation where singleton and profile='mealdeck-independent-v1' and business_id is not null)
 or to_regprocedure('public.md_trade(uuid,uuid,jsonb)') is null
 then raise exception 'MealDeck trading installation required'; end if;
end$$;
create table mealdeck_private.basket_rules(
 tenant uuid not null, location uuid not null, revision bigint generated always as identity primary key,
 actor uuid not null, changed timestamptz not null default now(), rules jsonb not null);
create index basket_rules_scope on mealdeck_private.basket_rules(tenant,location,revision desc);
create table mealdeck_private.basket_quotes(
 tenant uuid not null, location uuid not null, quote uuid primary key,
 accepted boolean not null, created timestamptz not null default now());
create index basket_quote_scope on mealdeck_private.basket_quotes(tenant,location,created);
alter table mealdeck_private.basket_quotes enable row level security;
alter table mealdeck_private.basket_rules enable row level security;
revoke all on mealdeck_private.basket_rules,mealdeck_private.basket_quotes from public,anon,authenticated,service_role;

create function public.md_basket_quote(p_tenant uuid,p_location uuid,p_quote uuid,p_ids text[])
returns void language sql security definer set search_path='' as $$
 insert into mealdeck_private.basket_quotes(tenant,location,quote,accepted)
 select p_tenant,p_location,q.id,cardinality(p_ids)>0 from mealdeck_private.checkout_quotes q
 where q.id=p_quote and q.tenant_id=p_tenant and q.location_id=p_location and cardinality(p_ids)<=20
 on conflict do nothing
$$;

-- Implicit-feedback item similarity learned only from fulfilled purchases.
create function public.md_basket_feed(p_tenant uuid,p_location uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with sold as materialized (
 select distinct o.id,m.sku from public.orders o
 join public.order_items i on i.order_id=o.id and i.tenant_id=o.tenant_id
 join public.menu_items m on m.id=i.menu_item_id and m.tenant_id=i.tenant_id
 where o.tenant_id=p_tenant and o.location_id=p_location and o.payment_status='paid'
 and o.status::text='fulfilled' and o.paid_at>=now()-interval '30 days' and m.active and m.sku is not null
 ), counts as (select sku,count(*) n from sold group by sku having count(*)>=5),
 together as (
 select a.sku x,b.sku y,count(*) n from sold a join sold b on a.id=b.id and a.sku<>b.sku
 group by a.sku,b.sku having count(*)>=5
 ), ranked as (
 select x,y,t.n/sqrt(a.n::numeric*b.n) score from together t
 join counts a on a.sku=x join counts b on b.sku=y order by score desc,x,y limit 300
 )
 select jsonb_build_object('rules',coalesce((select rules from mealdeck_private.basket_rules
 where tenant=p_tenant and location=p_location order by revision desc limit 1),
 '{"enabled":true,"crossBrand":true,"checkout":true,"links":[],"hidden":[],"limit":3}'::jsonb),
 'pairs',coalesce((select jsonb_agg(jsonb_build_array(x,y,round(score,2))) from ranked),'[]'::jsonb),
 'popular',array(select sku from counts order by n desc,sku limit 12))
$$;

create function public.md_basket_admin(p_tenant uuid,p_location uuid,p_rules jsonb default null,p_revision bigint default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rev bigint; stats jsonb;
begin
 if auth.uid() is null or (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'MFA required';end if;
 -- Reuse owner/admin, scoped permission and explicit deny checks.
 perform public.md_trade(p_tenant,p_location,'{"action":"read"}'::jsonb);
 perform pg_advisory_xact_lock(hashtextextended(p_location::text||'basket',0));
 select coalesce(max(revision),0) into rev from mealdeck_private.basket_rules where tenant=p_tenant and location=p_location;
 if p_rules is not null then
 if p_revision is distinct from rev then raise exception 'stale revision';end if;
 if not coalesce(length(p_rules::text)<=16000 and
 p_rules-array['enabled','crossBrand','checkout','links','hidden','limit']='{}'::jsonb and
 jsonb_typeof(p_rules->'enabled')='boolean' and jsonb_typeof(p_rules->'checkout')='boolean' and
 jsonb_typeof(p_rules->'crossBrand')='boolean' and p_rules->'limit' in ('1'::jsonb,'2'::jsonb,'3'::jsonb)
 and jsonb_array_length(p_rules->'links')<=30 and jsonb_array_length(p_rules->'hidden')<=30
 and not exists(select from jsonb_array_elements(p_rules->'links') as t(v)
 where jsonb_array_length(v)<>2 or v->0=v->1 or jsonb_typeof(v->0)<>'string' or jsonb_typeof(v->1)<>'string')
 and not exists(select from jsonb_array_elements(p_rules->'hidden') as t(v) where jsonb_typeof(v)<>'string')
 and not exists(select from (
 select jsonb_array_elements_text(p_rules->'hidden') sku
 union select jsonb_array_elements_text(v) from jsonb_array_elements(p_rules->'links') t(v)
 ) ids where sku !~ '^[a-z0-9-]{1,180}$' or not exists(select from public.menu_items m where m.tenant_id=p_tenant and m.sku=ids.sku)),false)
 then raise exception 'invalid rules';end if;
 insert into mealdeck_private.basket_rules(tenant,location,actor,rules) values(p_tenant,p_location,auth.uid(),p_rules) returning revision into rev;
 end if;
 with outcomes as (
 select b.quote,b.accepted,max(o.total_pence) paid from mealdeck_private.basket_quotes b
 left join mealdeck_private.stripe_orders s on s.quote_id=b.quote
 left join public.orders o on o.id=s.order_id and o.tenant_id=b.tenant and o.location_id=b.location and o.payment_status='paid'
 where b.tenant=p_tenant and b.location=p_location and b.created>=now()-interval '30 days'
 group by b.quote,b.accepted)
 select jsonb_build_object('quotes',count(*),'accepted',count(*) filter(where accepted),
 'paid',count(paid),'withExtra',count(paid) filter(where accepted),
 'revenue',coalesce(sum(paid) filter(where accepted),0)) into stats from outcomes;
 return jsonb_build_object('revision',rev,'rules',public.md_basket_feed(p_tenant,p_location)->'rules','stats',stats);
end$$;
revoke all on function public.md_basket_admin(uuid,uuid,jsonb,bigint),public.md_basket_feed(uuid,uuid),public.md_basket_quote(uuid,uuid,uuid,text[]) from public,anon,authenticated,service_role;
grant execute on function public.md_basket_admin(uuid,uuid,jsonb,bigint) to authenticated;
grant execute on function public.md_basket_feed(uuid,uuid),public.md_basket_quote(uuid,uuid,uuid,text[]) to service_role;
-- Only the verified member can read their own product identifiers.
create function public.md_basket_history(p_tenant uuid,p_location uuid,p_customer uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select to_jsonb(array(
 select m.sku from public.orders o join public.order_items i on i.order_id=o.id and i.tenant_id=o.tenant_id
 join public.menu_items m on m.id=i.menu_item_id and m.tenant_id=i.tenant_id
 where o.tenant_id=p_tenant and o.location_id=p_location and o.customer_id=p_customer
 and o.payment_status='paid' and o.status::text='fulfilled' and o.paid_at>=now()-interval '90 days'
 and m.active and m.sku is not null
 group by m.sku order by count(distinct o.id) desc,max(o.paid_at) desc,m.sku limit 12))
$$;
revoke all on function public.md_basket_history(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.md_basket_history(uuid,uuid,uuid) to service_role;
commit;

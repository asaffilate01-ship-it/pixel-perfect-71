-- Additive, service-role-only. No activation, token exchange, or external calls.
create table mealdeck_private.luton_hubrise_grant (
 singleton boolean primary key default true check(singleton),
 phase text not null check(phase in ('disconnected','authorising','exchanging','connected','revoking')),
 state uuid, actor uuid, expires_at timestamptz, cipher text,
 changed_at timestamptz not null default now(),
 check((phase in ('connected','revoking')) = (cipher is not null))
);
alter table mealdeck_private.luton_hubrise_grant enable row level security;
revoke all on mealdeck_private.luton_hubrise_grant from public,anon,authenticated;
create function public.mealdeck_luton_hubrise_grant(p_tenant uuid,p_location uuid,p_op text,p_actor uuid,p_arg jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g mealdeck_private.luton_hubrise_grant%rowtype;
begin
 if p_tenant is distinct from '94f97f02-70ec-445a-87a4-b51c0956d193'::uuid or
    p_location is distinct from 'a0ba64ac-e268-44d3-8345-fce8d24999b6'::uuid then raise exception 'scope';end if;
 insert into mealdeck_private.luton_hubrise_grant(singleton,phase) values(true,'disconnected') on conflict do nothing;
 select * into g from mealdeck_private.luton_hubrise_grant where singleton for update;
 if p_op='get' then return jsonb_build_object('phase',g.phase,'cipher',g.cipher);end if;
 if p_actor is null then raise exception 'owner';end if;
 if p_op='begin' and (g.phase='disconnected' or (g.phase='authorising' and g.expires_at<=now())) then
   update mealdeck_private.luton_hubrise_grant set phase='authorising',state=(p_arg->>'state')::uuid,
     actor=p_actor,expires_at=now()+interval '10 minutes',changed_at=now() where singleton;
   return 'true'::jsonb;
 elsif p_op='claim' and g.phase='authorising' and g.actor=p_actor and g.state=(p_arg->>'state')::uuid and g.expires_at>now() then
   update mealdeck_private.luton_hubrise_grant set phase='exchanging',changed_at=now() where singleton;
   return 'true'::jsonb;
 elsif p_op in ('save','reset') and g.phase='exchanging' and g.actor=p_actor and g.state=(p_arg->>'state')::uuid then
   if p_op='save' and (p_arg->>'cipher') ~ '^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$' and length(p_arg->>'cipher')<=2000 then
     update mealdeck_private.luton_hubrise_grant set phase='connected',cipher=p_arg->>'cipher',state=null,expires_at=null,changed_at=now() where singleton;
   elsif p_op='reset' then
     update mealdeck_private.luton_hubrise_grant set phase='disconnected',state=null,actor=null,expires_at=null,changed_at=now() where singleton;
   else return 'false'::jsonb;end if;
   return 'true'::jsonb;
 elsif p_op='revoke_claim' then
   if g.phase in ('authorising','disconnected') then
     update mealdeck_private.luton_hubrise_grant set phase='disconnected',state=null,actor=null,expires_at=null,changed_at=now() where singleton;
     return '{"phase":"disconnected"}'::jsonb;
   elsif g.phase='connected' or (g.phase='revoking' and g.changed_at<=now()-interval '30 seconds') then
     -- Prevent new reads/writes as soon as the operator requests revocation.
     update mealdeck_private.luton_hubrise_grant set phase='revoking',changed_at=now() where singleton;
     return jsonb_build_object('phase','revoking','cipher',g.cipher);
   end if;
 elsif p_op='revoked' and g.phase='revoking' and g.cipher=p_arg->>'cipher' then
   update mealdeck_private.luton_hubrise_grant set phase='disconnected',cipher=null,actor=null,changed_at=now() where singleton;
   return 'true'::jsonb;
 end if;
 return 'false'::jsonb;
end $$;
revoke all on function public.mealdeck_luton_hubrise_grant(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.mealdeck_luton_hubrise_grant(uuid,uuid,text,uuid,jsonb) to service_role;

-- Marketplace identity is an independent external identity, not an Auth/loyalty
-- profile. The provider's stable customer ID is unique within the Luton scope.
create table mealdeck_private.luton_hubrise_customers (
 tenant uuid not null, site text not null, external_id text not null,
 local_id uuid not null default gen_random_uuid(), last_seen timestamptz not null default now(),
 primary key(tenant,site,external_id), unique(local_id)
);
alter table mealdeck_private.luton_hubrise_customers enable row level security;
revoke all on mealdeck_private.luton_hubrise_customers from public,anon,authenticated;
create function mealdeck_private.luton_hubrise_attach_customer()
returns trigger language plpgsql security definer set search_path='' as $$
declare eid text:=new.ticket#>>'{details,customerId}'; lid uuid;
begin
 if new.tenant<>'94f97f02-70ec-445a-87a4-b51c0956d193'::uuid or new.site<>'175yq-0' then raise exception 'scope';end if;
 if new.ticket#>>'{details,customerIdentitySource}'='hubrise-order-customer' and eid is not null and eid ~ '^[A-Za-z0-9-]{1,60}$' then
   insert into mealdeck_private.luton_hubrise_customers(tenant,site,external_id)
    values(new.tenant,new.site,eid)
    on conflict(tenant,site,external_id) do update set last_seen=now() returning local_id into lid;
   new.ticket=jsonb_set(new.ticket,'{details,customerAssociation}',to_jsonb(lid),true);
 elsif new.ticket?'details' then
   new.ticket=new.ticket #- '{details,customerAssociation}';
 end if;
 return new;
end $$;
revoke all on function mealdeck_private.luton_hubrise_attach_customer() from public,anon,authenticated;
create trigger luton_hubrise_customer_link before insert or update of ticket
 on mealdeck_private.luton_market_queue for each row execute function mealdeck_private.luton_hubrise_attach_customer();
-- Do not backfill from the legacy top-level field: only freshly verified GETs
-- establish identity. Purge inactive pseudonymous identities after 90 days.
do $schedule$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
   perform cron.schedule('mealdeck-luton-hubrise-customer-expiry','27 3 * * *',$purge$
    delete from mealdeck_private.luton_hubrise_customers c where last_seen<now()-interval '90 days'
      and not exists(select 1 from mealdeck_private.luton_market_queue q where q.tenant=c.tenant and q.site=c.site
        and q.ticket#>>'{details,customerAssociation}'=c.local_id::text);
   $purge$);
 end if;
end $schedule$;

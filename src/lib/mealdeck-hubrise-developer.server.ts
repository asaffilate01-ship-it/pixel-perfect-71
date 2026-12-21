import { grantSettings, managedToken, productionGrant } from "../../tools/hubrise-kds/production-grant.mjs";
import { productionConnection } from "../../tools/hubrise-kds/subscription.mjs";
import { callback } from "../../tools/hubrise-kds/callback.mjs";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { readMealDeckCheckoutServerKey, readMealDeckRuntimeConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import { effectiveOpsPermissions } from "./mealdeck-ops-access";
import { PAYMENT_NO_STORE, readPaymentInput, requirePaymentOrigin, verifiedPaymentUser } from "./mealdeck-payment-server-core";
import { hosted } from "../../tools/hubrise-kds/hosted.mjs";

import { ingest, marketAction, marketSettings, recover } from "../../tools/hubrise-kds/market.mjs";
import { configurationHealth, queueHealth } from "../../tools/hubrise-kds/health.mjs";
import { SCREEN_VERSION } from "../../tools/hubrise-kds/kitchen-view.mjs";

async function marketplace(request:Request, env:MealDeckRuntimeEnv, actor:string|null, input?:{action:string;state?:string|undefined;code?:string|undefined}) {
  const config=readMealDeckRuntimeConfig(env,"luton");
  const key=config && readMealDeckCheckoutServerKey(env,config);
  const reply=(body:unknown,status:number)=>Response.json(body,{status,headers:PAYMENT_NO_STORE});
  if(!config || !key || config.locationId!=="a0ba64ac-e268-44d3-8345-fce8d24999b6")
    return reply({error:true},503);
  const service=createClient(config.url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const managed=env["MEALDECK_HUBRISE_MANAGED_CONNECTION"]==="enabled";
  const settings=grantSettings(env);
  // Kitchen screens poll these two. An unfinished setup is a normal state for
  // them, not a server fault; storage and provider failures still surface.
  const kitchenRead=input?.action==="market_list"||input?.action==="market_recover"||input?.action==="market_status";
  const notReady=(reason:"not_configured"|"not_connected")=>
    kitchenRead?reply({configured:false,reason,v:SCREEN_VERSION},200):reply({error:true},503);
  const grantStore=async(op:string,arg:object)=>{
    const {data,error}=await service.rpc("mealdeck_luton_hubrise_grant",{
      p_tenant:config.tenantId,p_location:config.locationId,p_op:op,p_actor:actor,p_arg:arg
    });
    if(error)throw new Error("Connection storage unavailable");
    return data;
  };
  if(managed && input && ["market_authorize","market_connect","market_disconnect","market_check","market_register"].includes(input.action)){
    // Only the owner branch in the authenticated handler can invoke these.
    if(!actor)return reply({error:true},403);
    // Do not advertise OAuth unless the durable signed-callback queue is installed.
    const {data,error}=await service.rpc("mealdeck_luton_market",{
      p_tenant:config.tenantId,p_location:config.locationId,p_site:"175yq-0",
      p_op:"list",p_actor:actor,p_arg:{}
    });
    if(error||!Array.isArray(data))return reply({error:true},503);
    const result=await productionGrant(input,settings,grantStore);
    return reply(result.body,result.status);
  }
  if(!managed && input && ["market_authorize","market_connect","market_disconnect"].includes(input.action))
    return reply({error:true,reason:"managed_connection_unavailable"},503);
  let effectiveEnv=env;
  if(managed){
    if(!settings)return notReady("not_configured");
    // Incoming callbacks authenticate and check their resource scope before
    // touching grant storage. Staff actions already have verified authority.
    const token=input ? await managedToken(settings,grantStore) : "managed-pending";
    if(!token)return notReady("not_connected");
    effectiveEnv={...env,HUBRISE_LUTON_PRODUCTION_TOKEN:token};
  }
  const cfg=marketSettings(effectiveEnv);
  if(!cfg)return notReady("not_configured");
  if(managed&&!input)cfg.loadToken=()=>managedToken(settings,grantStore);
  const storeAs=(who:string|null)=>async(op:string,arg:object)=>{
    const {data,error}=await service.rpc("mealdeck_luton_market",{
      p_tenant:config.tenantId,p_location:config.locationId,p_site:cfg.site,
      p_op:op,p_actor:who,p_arg:arg
    });
    if(error)throw new Error("Storage unavailable");
    return data;
  };
  const store=storeAs(actor);
  if(input?.action==="market_recover"){
    // Read-only sweep requested by a verified kitchen screen. The queue is
    // read as that staff member; missed tickets are recorded as the system,
    // exactly like a signed callback. No provider status is ever written.
    if(!actor)return reply({error:true},403);
    const result=await recover(cfg,{list:store,record:storeAs(null)});
    return reply(result.body,result.status);
  }
  if(input?.action==="market_status"){
    // Read-only check for the kitchen screen: is the saved connection still
    // accepted, and are order notifications switched on. Two fixed words only;
    // no account detail, token or order content. Never registers anything.
    if(!actor)return reply({error:true},403);
    const link=await productionConnection(cfg,false);
    return reply({connection:link.resources?"verified":link.subscription==="conflict"?"mismatch":"unknown",
      notifications:link.resources?link.subscription:"unknown",v:SCREEN_VERSION},200);
  }
  if(input?.action==="market_check" || input?.action==="market_register"){
    if(!actor || !Array.isArray(await store("list",{})))return reply({error:true},503);
    const result=await productionConnection(cfg,input.action==="market_register");
    return reply(result,200);
  }
  const result=input ? await marketAction(input,cfg,store) : await ingest(request,cfg,store);
  if(input?.action==="market_list"&&result.status===200)
    return reply({...(result.body as object),sources:[...cfg.sources.values()].map(source=>source.name),v:SCREEN_VERSION},200);
  return reply(result.body,result.status);
}

/** Owner-only summary: setting presence, grant phase and queue counts. No values, tokens or order content. */
async function connectionHealth(env:MealDeckRuntimeEnv, actor:string) {
  const health=configurationHealth(env);
  const config=readMealDeckRuntimeConfig(env,"luton");
  const key=config && readMealDeckCheckoutServerKey(env,config);
  // Screens get plain labels. Setting names stay on the server.
  const body={...health,gaps:health.gaps.map(gap=>({label:gap.label,why:gap.why})),database:"unavailable",grant:"unknown",designatedOwner:actor===env["MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID"]?.trim(),
    queue:null as ReturnType<typeof queueHealth>|null};
  if(!config||!key)return body;
  const service=createClient(config.url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  try{
    const {data,error}=await service.rpc("mealdeck_luton_market",{p_tenant:config.tenantId,p_location:config.locationId,
      p_site:"175yq-0",p_op:"list",p_actor:actor,p_arg:{}}).abortSignal(AbortSignal.timeout(5000));
    if(!error&&Array.isArray(data)){body.database="ready";body.queue=queueHealth(data);}
  }catch{/* reported as unavailable */}
  try{
    const {data,error}=await service.rpc("mealdeck_luton_hubrise_grant",{p_tenant:config.tenantId,p_location:config.locationId,
      p_op:"get",p_actor:actor,p_arg:{}}).abortSignal(AbortSignal.timeout(5000));
    const phase=!error&&data&&typeof data==="object"&&!Array.isArray(data)?data["phase"]:null;
    if(typeof phase==="string")body.grant=phase;
  }catch{/* reported as unknown */}
  return body;
}

const inputSchema = z.object({
  tenantId: z.uuid(), locationId: z.uuid(),
  action: z.enum(["market_status","market_health","market_recover","market_authorize","market_connect","market_disconnect","market_check","market_register","callback_check","callback_register","market_list", "market_update", "tickets", "authorize", "check", "connect", "disconnect", "update"]),
  state: z.uuid().optional(),
  code: z.string().trim().min(1).max(512).optional(),
  id: z.string().regex(/^[a-z0-9-]{1,60}$/i).optional(),
  minutes: z.string().regex(/^(?:[1-9]|[1-9]\d|1[01]\d|120)$/).optional(),
  from: z.string().max(32).optional(), to: z.string().max(32).optional(),
});

export async function handleHubriseDeveloperRequest(request: Request, env: MealDeckRuntimeEnv) {
  const deny = (status = 403) => Response.json({ error: true }, { status, headers: PAYMENT_NO_STORE });
  try {
    if (request.headers.has("X-HubRise-Hmac-SHA256")) {
      if(new URL(request.url).origin!=="https://mealdeck.co.uk" || new URL(request.url).searchParams.get("callback")!=="production")return deny(503);
      // Non-5xx responses consume the event. Surface transient errors for retry.
      try { return await marketplace(request,env,null); }
      catch { return deny(503); }
    }
    requirePaymentOrigin(request);
    const url = new URL(request.url);
    if (url.protocol !== "https:" || request.headers.get("origin") !== url.origin) return deny();
    const input = inputSchema.parse(await readPaymentInput(request, 4096));
    const config = readMealDeckRuntimeConfig(env, "luton");
    if (!config || input.tenantId !== config.tenantId || input.locationId !== config.locationId ||
        config.locationId !== "a0ba64ac-e268-44d3-8345-fce8d24999b6") return deny();
    const client = createClient(config.url, config.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: request.headers.get("Authorization") ?? "" } },
    });
    const user = await verifiedPaymentUser(request, client, true);
    const { data, error } = await client.rpc("mealdeck_ops_my_access");
    if (error || !Array.isArray(data)) return deny();
    const permissions = effectiveOpsPermissions(data, input.tenantId, input.locationId);
    if (!permissions.has("orders.read") || !permissions.has("orders.status")) return deny();
    if(input.action==="market_health"){
      if(!permissions.has("staff.manage") ||
          !data.some(a=>a.tenant_id===input.tenantId && a.location_id===null && a.role==="owner")) return deny();
      return Response.json(await connectionHealth(env,user),{headers:PAYMENT_NO_STORE});
    }
    if(["market_authorize","market_connect","market_disconnect","market_check","market_register"].includes(input.action)){
      if(url.origin!=="https://mealdeck.co.uk" || !permissions.has("staff.manage") ||
          !data.some(a=>a.tenant_id===input.tenantId && a.location_id===null && a.role==="owner") ||
          user!==env["MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID"]) return deny();
      return await marketplace(request,env,user,input);
    }
    if(input.action==="market_list"||input.action==="market_update"||input.action==="market_recover"||input.action==="market_status"){
      // Staff access is already verified above. A storage or network fault here
      // is temporary, and must not be reported to the kitchen as a sign-in problem.
      try { return await marketplace(request,env,user,input); }
      catch { return Response.json({ error: true, reason: "temporary" }, { status: 503, headers: PAYMENT_NO_STORE }); }
    }
    const registration = input.action === "callback_check" || input.action === "callback_register";
    const control = registration || input.action === "tickets" || input.action === "connect"
      ? await developerControl(env).catch(()=>null) : null;
    const callbackAdmin = url.origin === "https://mealdeck.co.uk" &&
      control?.admin_id === user && permissions.has("staff.manage") &&
      !!env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() &&
      env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() !== env["HUBRISE_PRODUCTION_CLIENT_SECRET"]?.trim() &&
      data.some(a=>a.tenant_id===input.tenantId && a.location_id===null && a.role==="owner");
    if (registration || (input.action === "connect" && callbackAdmin)) {
      if (!callbackAdmin) return deny();
      const {table,scope} = eventStore(env);
      const {error} = await table.select("event_id").match(scope).limit(1).abortSignal(AbortSignal.timeout(3000));
      if (error) return deny(503);
    }
    const result = await hosted({
      callbackAdmin,
      webAuthorize: url.origin === "https://mealdeck.co.uk" && env["HUBRISE_DEV_WEB_OAUTH"] === "enabled",
      flytCreator: env["HUBRISE_DEV_JUST_EAT_CREATOR"]?.trim() ?? "",
      input, identity: [user, input.tenantId, input.locationId].join("/"),
      client: env["HUBRISE_DEV_CLIENT_ID"]?.trim() ?? "",
      secret: env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() ?? "",
      cookies: request.headers.get("cookie") ?? "",
    }).catch(() => null);
    if (!result) return deny(502);
    const headers = new Headers(PAYMENT_NO_STORE);
    if (result.setCookie) headers.set("Set-Cookie", result.setCookie);
    if (input.action === "tickets" && control &&
        result.body && typeof result.body === "object" && "orders" in result.body && Array.isArray(result.body.orders)) {
      const ids = new Set(result.body.orders.map(ticket => ticket.id));
      try {
        const {table, scope} = eventStore(env);
        const {data,error} = await table.select("event_id,order_id,cancelled,received_at").match(scope)
          .gte("received_at",new Date(Date.now()-86400000).toISOString())
          .order("received_at",{ascending:false}).limit(500).abortSignal(AbortSignal.timeout(3000));
        if (error) throw error;
        result.body = {...result.body, callbackAdmin, callbacks:data.filter(row=>ids.has(row.order_id))};
      } catch {
        result.body = {...result.body as object, callbackUnavailable:true};
      }
    }
    return Response.json(result.body, { status: result.status, headers });
  } catch {
    return deny();
  }
}

function eventStore(env: MealDeckRuntimeEnv) {
  const config = readMealDeckRuntimeConfig(env, "luton");
  if (!config || config.locationId !== "a0ba64ac-e268-44d3-8345-fce8d24999b6") throw Error();
  const key = readMealDeckCheckoutServerKey(env, config);
  if (!key) throw Error();
  const db = createClient(config.url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return { db, table: db.from("mealdeck_hubrise_dev_events"),
    scope: { tenant_id: config.tenantId, location_id: config.locationId } };
}

async function developerControl(env: MealDeckRuntimeEnv) {
  const flag = env["HUBRISE_DEV_CALLBACK_ENABLED"];
  if (flag !== undefined && flag !== "true") return null;
  const {db,scope} = eventStore(env);
  const {data,error} = await db.from("mealdeck_hubrise_dev_control")
    .select("admin_id").match({...scope,enabled:true}).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
  if (error || !data?.admin_id ||
      (env["HUBRISE_DEV_CALLBACK_ADMIN_ID"] && env["HUBRISE_DEV_CALLBACK_ADMIN_ID"] !== data.admin_id)) return null;
  return data;
}

export async function handleDeveloperCallback(request: Request, env: MealDeckRuntimeEnv) {
  let status = 503;
  if (env["HUBRISE_DEV_CALLBACK_ENABLED"] !== "false" &&
      env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() !== env["HUBRISE_PRODUCTION_CLIENT_SECRET"]?.trim() &&
      new URL(request.url).origin === "https://mealdeck.co.uk" && request.method === "POST") {
    status = await callback(request, env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() ?? "", async event => {
      if (!await developerControl(env)) throw Error();
      const {table,scope} = eventStore(env);
      const {error} = await table.upsert({...scope,...event}, {
        onConflict:"tenant_id,location_id,event_id", ignoreDuplicates:true
      }).abortSignal(AbortSignal.timeout(6000));
      if (error) throw Error();
    }).catch(() => 503);
  }
  return new Response(null,{status, headers:PAYMENT_NO_STORE});
}


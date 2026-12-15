import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { readMealDeckCheckoutServerKey, readMealDeckRuntimeConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import { effectiveOpsPermissions } from "./mealdeck-ops-access";
import { PAYMENT_NO_STORE, readPaymentInput, requirePaymentOrigin, verifiedPaymentUser } from "./mealdeck-payment-server-core";
import { hosted } from "../../tools/hubrise-kds/hosted.mjs";

import { ingest, marketAction, marketSettings } from "../../tools/hubrise-kds/market.mjs";

async function marketplace(request:Request, env:MealDeckRuntimeEnv, actor:string|null, input?:{action:string}) {
  const cfg=marketSettings(env);
  const config=readMealDeckRuntimeConfig(env,"luton");
  const key=config && readMealDeckCheckoutServerKey(env,config);
  const reply=(body:unknown,status:number)=>Response.json(body,{status,headers:PAYMENT_NO_STORE});
  if(!cfg || !config || !key || config.locationId!=="a0ba64ac-e268-44d3-8345-fce8d24999b6")
    return reply({error:true},503);
  const service=createClient(config.url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const store=async(op:string,arg:object)=>{
    const {data,error}=await service.rpc("mealdeck_luton_market",{
      p_tenant:config.tenantId,p_location:config.locationId,p_site:cfg.site,
      p_op:op,p_actor:actor,p_arg:arg
    });
    if(error)throw new Error("Storage unavailable");
    return data;
  };
  const result=input ? await marketAction(input,cfg,store) : await ingest(request,cfg,store);
  return reply(result.body,result.status);
}

const inputSchema = z.object({
  tenantId: z.uuid(), locationId: z.uuid(),
  action: z.enum(["market_list", "market_update", "tickets", "authorize", "check", "connect", "disconnect", "update"]),
  state: z.uuid().optional(),
  code: z.string().trim().min(1).max(512).optional(),
  id: z.string().regex(/^[a-z0-9-]{1,60}$/i).optional(),
  from: z.string().max(32).optional(), to: z.string().max(32).optional(),
});

export async function handleHubriseDeveloperRequest(request: Request, env: MealDeckRuntimeEnv) {
  const deny = (status = 403) => Response.json({ error: true }, { status, headers: PAYMENT_NO_STORE });
  try {
    if (request.headers.has("X-HubRise-Hmac-SHA256")) {
      if(new URL(request.url).protocol!=="https:")return deny();
      return await marketplace(request,env,null);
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
    if(input.action==="market_list"||input.action==="market_update")
      return await marketplace(request,env,user,input);
    const result = await hosted({
      input, identity: [user, input.tenantId, input.locationId].join("/"),
      client: env["HUBRISE_DEV_CLIENT_ID"]?.trim() ?? "",
      secret: env["HUBRISE_DEV_CLIENT_SECRET"]?.trim() ?? "",
      cookies: request.headers.get("cookie") ?? "",
    }).catch(() => null);
    if (!result) return deny(502);
    const headers = new Headers(PAYMENT_NO_STORE);
    if (result.setCookie) headers.set("Set-Cookie", result.setCookie);
    return Response.json(result.body, { status: result.status, headers });
  } catch {
    return deny();
  }
}

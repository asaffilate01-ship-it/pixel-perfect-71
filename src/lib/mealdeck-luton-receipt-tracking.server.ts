import { safeCourierTrackingUrl } from "./mealdeck-tracking-links";
import { parseMealDeckTrackingReply } from "./mealdeck-tracking-contract";
import { presentMealDeckTracking } from "./mealdeck-tracking-presentation";

type Inputs = {
  locationId:string;
  orderId:string;
  receipt:Record<string,unknown>;
  env:Readonly<Record<string,string|undefined>>;
  lookup:(order:string, code:string)=>Promise<unknown>;
};

// Called only after the member or guest receipt RPC has established ownership.
// Never use a browser-provided handoff code, URL or provider account.
export async function lutonReceiptTracking({locationId,orderId,receipt,env,lookup}:Inputs) {
  if (locationId!=="a0ba64ac-e268-44d3-8345-fce8d24999b6" ||
    env["MEALDECK_LUTON_RECEIPT_TRACKING"]!=="signed-off" ||
    !env["MEALDECK_TRACKING_ALLOWED_HOSTS"] ||
    receipt["orderId"]!==orderId || receipt["verifiedPaid"]!==true ||
    receipt["fulfilment"]!=="delivery" || receipt["held"]!==false ||
    receipt["paymentStatus"]!=="paid" || receipt["completedAt"] || receipt["deliveredAt"] ||
    ["cancelled","canceled","rejected","failed","refunded"].includes(String(receipt["status"]))) return;
  const code=receipt["handoffCode"];
  if(typeof code!=="string" || !/^\d{4}$/.test(code))return;
  try {
    const result=parseMealDeckTrackingReply(await lookup(orderId,code));
    if(result.kind!=="found" || result.row.fulfilment!=="delivery")return;
    const progress=presentMealDeckTracking({...result.row,observedAt:new Date().toISOString()});
    if(!progress.canOpenCourierTracking || progress.isFinalStatus || progress.tone==="review")return;
    const hosts=env["MEALDECK_TRACKING_ALLOWED_HOSTS"];
    const url=safeCourierTrackingUrl(result.row.trackingUrlCandidate,hosts);
    if(!url||!hosts.split(",").some(s=>s.trim().toLowerCase()===new URL(url).hostname))return;
    return url;
  } catch { return; }
}

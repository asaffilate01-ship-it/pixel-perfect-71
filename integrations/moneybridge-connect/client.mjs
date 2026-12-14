import { createHmac } from "node:crypto";

/** Portable server-only client. No browser key, tenant onboarding, financial action or retries. */
const PATH="/api/connect/sandbox/validate";
const PRODUCTS=new Set(["unipathway","dishbee","mealdeck","zoryn-pay","eventplanr","external"]);
const ACK_FIELDS=["ok","canExecute","productionAvailable","environment","validation","requestId","productId","amountMinor","replayProtection"];
const MAX=2048;
const invalid=()=>new Error("MoneyBridge synthetic validation unavailable");
function endpoint(origin){
 if(typeof origin!=="string"||origin.length>512)throw invalid();
 const url=new URL(origin);
 if(url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw invalid();
 return new URL(PATH,url);
}
function signingKey(key){
 if(typeof key!=="string"||key.length!==43||!/^[A-Za-z0-9_-]{43}$/.test(key))throw invalid();
 const decoded=Buffer.from(key,"base64url");
 if(decoded.length!==32||decoded.toString("base64url")!==key)throw invalid();
 return decoded;
}
function draft(productId,input){
 if(!input||typeof input!=="object"||Array.isArray(input)||!Object.hasOwn(input,"requestId")||!Object.hasOwn(input,"amountMinor")||
    Reflect.ownKeys(input).length!==2)throw invalid();
 const {requestId,amountMinor}=input;
 if(typeof requestId!=="string"||requestId.length!==41||!/^TEST-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)||
    !Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>1_000_000)throw invalid();
 return {schemaVersion:1,environment:"synthetic-local",productId,requestId,amountMinor,sourceCurrency:"GBP",destinationCountry:"PK"};
}
function ack(value,expected){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==ACK_FIELDS.length||!ACK_FIELDS.every(k=>Object.hasOwn(value,k))||
   value.ok!==true||value.canExecute!==false||value.productionAvailable!==false||value.environment!=="synthetic-local"||value.validation!=="authenticated-shape-only"||
   value.requestId!==expected.requestId||value.productId!==expected.productId||value.amountMinor!==expected.amountMinor||
   value.replayProtection!=="no-state-no-side-effects")throw invalid();
 return Object.freeze({ok:true,canExecute:false,productionAvailable:false,environment:"synthetic-local",validation:"authenticated-shape-only",requestId:expected.requestId,productId:expected.productId,amountMinor:expected.amountMinor,replayProtection:"no-state-no-side-effects"});
}
/** Origin/key must come from operator-controlled server configuration, not a request or a model. */
export function createMoneyBridgeSandboxClient(config,{fetchImpl=fetch,clock=Date.now,timeoutMs=5000}={}){
 if(config?.enabled!==true||config?.environment!=="SANDBOX"||!PRODUCTS.has(config.productId)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||typeof fetchImpl!=="function")throw invalid();
 const url=endpoint(config.origin),key=signingKey(config.key),productId=config.productId;
 return Object.freeze({async validate(input){
  const expected=draft(productId,input);
  const body=JSON.stringify(expected),now=clock();
  if(!Number.isSafeInteger(now)||now<1_000_000_000_000||now>9_999_999_999_999)throw invalid();
  const ts=String(Math.floor(now/1000));
  const sig=createHmac("sha256",key).update("moneybridge-connect-sandbox-v1\nPOST\n"+PATH+"\n"+productId+"\n"+ts+"\n").update(body,"utf8").digest("hex");
  const controller=new AbortController();
  let stop;const stopped=new Promise((_,reject)=>{stop=reject;});
  const deadline=performance.now()+timeoutMs;
  const timer=setTimeout(()=>{controller.abort();stop(invalid());},timeoutMs);
  let reader;
  try{
   const response=await Promise.race([fetchImpl(new URL(url),{method:"POST",body,headers:{"content-type":"application/json","accept":"application/json","x-moneybridge-product":productId,"x-moneybridge-timestamp":ts,"x-moneybridge-signature":"v1="+sig},redirect:"error",cache:"no-store",credentials:"omit",signal:controller.signal}),stopped]);
   if(response.status!==200||response.redirected||response.headers.get("content-type")?.split(";",1)[0]?.trim().toLowerCase()!=="application/json")throw invalid();
   const length=response.headers.get("content-length");
   if(length!==null&&(!/^\d{1,8}$/.test(length)||Number(length)>MAX))throw invalid();
   reader=response.body?.getReader();if(!reader)throw invalid();
   let count=0,chunks=0;const parts=[];
   for(;;){
    if(controller.signal.aborted||performance.now()>=deadline||++chunks>MAX+32)throw invalid();
    const part=await Promise.race([reader.read(),stopped]);if(part.done)break;
    count+=part.value.byteLength;if(count>MAX)throw invalid();parts.push(Buffer.from(part.value));
   }
   if(controller.signal.aborted||performance.now()>=deadline)throw invalid();
   return ack(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,count))),expected);
  }catch{throw invalid();}
  finally{clearTimeout(timer);try{void reader?.cancel().catch(()=>{});}catch{}try{reader?.releaseLock();}catch{}}
 }});
}

import {statusBody,matchesTime} from './timing.mjs';
import {subscription} from './subscription.mjs';
import {account,location,oauth,endpoint,project,receive} from './protocol.mjs';
import {actions,allowed} from './actions.mjs';

const bytes=new TextEncoder();
const encode=data=>btoa(String.fromCharCode(...new Uint8Array(data)));
export const WEB_REDIRECT='https://mealdeck.co.uk/api/ops/hubrise?oauth=developer';
const cookieName='__Host-md-hubrise-dev';
const cookie=(value,seconds)=>cookieName+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+seconds;

// One browser session, bound to the verified staff identity and kitchen.
// No global token cache or persistent credentials in application storage.
export async function hosted({callbackAdmin=false,webAuthorize=false,flytCreator,client,secret,identity,cookies,input,request=fetch,now=Date.now()}) {
  const reply=(body,status=200,setCookie)=>({body,status,setCookie});
  const fail=(status=403)=>reply({error:true},status);
  if(!client||!secret)return reply({configured:false});
  const raw=await crypto.subtle.digest('SHA-256',bytes.encode('md-hubrise-dev-v1:'+secret));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
  const additionalData=bytes.encode(JSON.stringify([client,identity,location]));
  async function seal(payload,seconds){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=bytes.encode(JSON.stringify({...payload,until:now+seconds*1000}));
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,data);
    return cookie(encode(iv)+'.'+encode(encrypted),seconds);
  }
  async function open(){
    try {
      const value=cookies.split(/;\s*/).find(v=>v.startsWith(cookieName+'='))?.slice(cookieName.length+1);
      if(!value||value.length>4000)return {};
      const [iv,data]=value.split('.').map(s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)));
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData},key,data);
      const result=JSON.parse(new TextDecoder().decode(plain));
      if(result.until>now)return result;
    } catch { /* Expired, different user or corrupted ciphertext. */ }
    return {};
  }
  const {state,token,resources}=await open();
  const problem=(reason,status=403)=>reply({error:true,reason},status);
  if(input.action==='disconnect'){
    if(!token)return reply({connected:false},200,cookie('',0));
    try {
      const res=await request(oauth+'revoke',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),
        headers:{Authorization:'Basic '+btoa(client+':'+secret),'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({token}).toString()});
      // Keep the sealed session if revocation is uncertain. Never report a
      // disconnected grant unless HubRise confirms it.
      if(res.status!==200)return problem('revoke_unconfirmed',502);
      return reply({connected:false},200,cookie('',0));
    } catch {return problem('revoke_unconfirmed',502);}
  }
  if(input.action==='check'){
    if(!state)return problem('session_missing');
    if(!input.state||state!==input.state)return problem('session_changed');
    return reply({ready:true});
  }
  if(input.action==='authorize'){
    if(token)return problem('already_connected',409);
    const nonce=crypto.randomUUID();
    const params=new URLSearchParams({client_id:client,scope:'location[orders.write]',
      redirect_uri:webAuthorize?WEB_REDIRECT:'urn:ietf:wg:oauth:2.0:oob',state:nonce,
      country:'GB',account_name:'Meal Deck',location_name:'LUTON'});
    return reply({url:oauth+'authorize?'+params},200,await seal({state:nonce},600));
  }
  if(input.action==='connect'){
    if(!state)return problem('session_missing');
    if(input.state!==state)return problem('session_changed');
    const code=input.code?.trim();
    if(!code||/\s/.test(code))return problem('code_format',400);
    // Older Workers reject redirect: error. Manual mode never follows a
    // redirect, and the status checks below refuse every redirect response.
    let authorization;
    try { authorization='Basic '+btoa(client+':'+secret); }
    catch { return problem('credential_format',502); }
    let res;
    try {
      res=await request(oauth+'token',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),
        headers:{Authorization:authorization,
          'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
        body:new URLSearchParams({code}).toString()});
    } catch (err) {
      return problem(['TimeoutError','AbortError'].includes(err?.name)
        ? 'exchange_timeout' : 'exchange_unreachable',502);
    }
    if(res.status>=300&&res.status<400)return problem('exchange_redirect',502);
    if(res.status===429)return problem('exchange_busy',429);
    if(res.status===401)return problem('credentials_rejected');
    if(res.status===400)return problem('code_rejected',400);
    if(!res.ok)return problem('exchange_failed',502);
    const result=await res.json().catch(()=>null);
    if(typeof result?.access_token!=='string'||!result.access_token)return problem('invalid_reply',502);
    if(result.state!==state)return problem('state_mismatch');
    if(result.account_id!==account||result.location_id!==location)return problem('wrong_location');
    const safeResources={};
    for(const key of ['account_id','account_name','location_id','location_name','catalog_id','catalog_name','customer_list_id','customer_list_name']){
      if(typeof result[key]==='string'&&result[key].length<=100)safeResources[key]=result[key].replace(/[\p{Cc}\p{Cf}]/gu,' ');
    }
    // Only an independently approved owner can register a callback. This
    // checks first, preserves foreign callbacks and confirms read-back.
    const callbackStatus=callbackAdmin?await subscription(result.access_token,true,request):undefined;
    return reply({connected:true,resources:safeResources,callbackStatus},200,
      await seal({token:result.access_token,resources:safeResources},3600));
  }
  if(!token)return reply({configured:true,connected:false});
  if(input.action==='callback_check'||input.action==='callback_register'){
    if(!callbackAdmin)return fail();
    const callbackStatus=await subscription(token,input.action==='callback_register',request);
    return reply({connected:true,callbackStatus});
  }
  if(input.action==='tickets'){
    try {
      const orders=await receive(token,request,now);
      if (!flytCreator) return reply({connected:true,resources,orders});
      try {
        if (!/^Just Eat(?: [A-Za-z0-9-]+)*$/i.test(flytCreator)) throw Error();
        const flyt=await receive(token,request,now,flytCreator);
        for (const ticket of flyt) {
          if (!orders.some(row=>row.id===ticket.id))
            orders.push({...ticket,readOnly:true,channel:'Just Eat · read only'});
        }
        return reply({connected:true,resources,orders});
      } catch { return reply({connected:true,resources,orders,flytUnavailable:true}); }
    }
    catch { return problem('orders_unavailable',502); }
  }
  const {id,from,to}=input;
  if(input.action!=='update'||!/^[a-z0-9-]{1,60}$/i.test(id)||!Object.hasOwn(actions,from)||
     !actions[from].includes(to))return fail();
  const call=async (method,body)=>{
    const res=await request(endpoint+'/'+id,{method,redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{'X-Access-Token':token,'Content-Type':'application/json'},
      body:method==='PATCH'?JSON.stringify(body):undefined});
    return res.ok?project(await res.json()):null;
  };
  const before=await call('GET');
  if(before?.id!==id||before.status!==from||!allowed(before).includes(to))return fail(409);
  const body=statusBody(before,to,input.minutes,now);
  if(!body)return fail(409);
  const after=await call('PATCH',body);
  if(!matchesTime(body,after))return fail(409);
  if(after?.id!==id||after.status!==to)return fail(409);
  return reply({connected:true,id,status:to});
}

import {account,location,oauth,endpoint,project,receive} from './protocol.mjs';
import {actions} from './actions.mjs';

const bytes=new TextEncoder();
const encode=data=>btoa(String.fromCharCode(...new Uint8Array(data)));
const cookieName='__Host-md-hubrise-dev';
const cookie=(value,seconds)=>cookieName+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+seconds;

// One browser session, bound to the verified staff identity and kitchen.
// No global token cache or persistent credentials in application storage.
export async function hosted({client,secret,identity,cookies,input,request=fetch,now=Date.now()}) {
  const reply=(body,status=200,setCookie)=>({body,status,setCookie});
  const fail=(status=403)=>reply({error:true},status);
  if(input.action==='disconnect')return reply({connected:false},200,cookie('',0));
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
  const {state,token}=await open();
  if(input.action==='authorize'){
    const nonce=crypto.randomUUID();
    const params=new URLSearchParams({client_id:client,scope:'location[orders.write]',
      redirect_uri:'urn:ietf:wg:oauth:2.0:oob',state:nonce});
    return reply({url:oauth+'authorize?'+params},200,await seal({state:nonce},600));
  }
  if(input.action==='connect'){
    if(!state||!input.code)return fail();
    const res=await request(oauth+'token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Basic '+btoa(client+':'+secret)},body:new URLSearchParams({code:input.code})});
    const result=res.ok?await res.json():null;
    if(result?.account_id!==account||result.location_id!==location||result.state!==state||
       typeof result.access_token!=='string'||!result.access_token)
      return reply({error:true},403,cookie('',0));
    return reply({connected:true},200,await seal({token:result.access_token},3600));
  }
  if(!token)return reply({configured:true,connected:false});
  if(input.action==='tickets')return reply({connected:true,orders:await receive(token,request,now)});
  const {id,from,to}=input;
  if(input.action!=='update'||!/^[a-z0-9-]{1,60}$/i.test(id)||!Object.hasOwn(actions,from)||
     !actions[from].includes(to))return fail();
  const call=async method=>{
    const res=await request(endpoint+'/'+id,{method,redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'X-Access-Token':token,'Content-Type':'application/json'},
      body:method==='PATCH'?JSON.stringify({status:to}):undefined});
    return res.ok?project(await res.json()):null;
  };
  const before=await call('GET');
  if(before?.id!==id||before.status!==from)return fail(409);
  const after=await call('PATCH');
  if(after?.id!==id||after.status!==to)return fail(409);
  return reply({connected:true,id,status:to});
}

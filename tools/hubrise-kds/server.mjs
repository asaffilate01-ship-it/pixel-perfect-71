import { account, location, oauth, endpoint, project, receive } from './protocol.mjs';
export {project, receive} from './protocol.mjs';
import {actions} from './actions.mjs';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const host = '127.0.0.1:4762';
const nonce = () => randomBytes(32).toString('hex');
export function createKds({client,secret,fixture=false,manage=false,request=fetch}={}) {
  if(!fixture && (!client || !secret)) throw Error('Set the two developer client environment variables or use --fixture');
  const page=readFileSync(new URL('./index.html',import.meta.url));
  const sessions=new Map(), busy=new Set();
  return createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors http://127.0.0.1:5173; base-uri 'none'; form-action 'none'");
    const send=(status,body,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type});
      res.end(type==='application/json'?JSON.stringify(body):body);
    };
    const fail=(status=403)=>send(status,{error:'Developer connection unavailable'});
    if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host)) return fail();
    const now=Date.now();
    for(const [id,s] of sessions) if(s.until<now) sessions.delete(id);
    const key=req.headers.cookie?.match(/(?:^|; *)md_dev=([a-f0-9]{64})(?:;|$)/)?.[1];
    let s=sessions.get(key);
    try {
      if(req.method==='GET' && req.url==='/'){
        if(!s){
          if(sessions.size>=32) return fail(429);
          const id=nonce();
          s={until:now+3600000};
          sessions.set(id,s);
          res.setHeader('Set-Cookie','md_dev='+id+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600');
        }
        return send(200,page,'text/html; charset=utf-8');
      }
      if(!s) return fail(401);
      if(req.method==='GET' && req.url==='/actions.mjs')
        return send(200,readFileSync(new URL('./actions.mjs',import.meta.url)),'text/javascript');
      if(req.method==='GET' && req.url==='/board.js')
        return send(200,readFileSync(new URL('./board.js',import.meta.url)),'text/javascript');
      if(req.headers['x-mealdeck-mode']!=='developer') return fail();
      if(req.method==='POST' && req.url==='/disconnect'){
        sessions.delete(key);
        return send(200,{offline:true});
      }
      if(req.method==='POST' && !fixture && req.url==='/authorize'){
        s.state=nonce(); s.deadline=now+600000;
        const params=new URLSearchParams({client_id:client,scope:manage?'location[orders.write]':'location[orders.read]',
          redirect_uri:'urn:ietf:wg:oauth:2.0:oob',location_id:location,state:s.state});
        return send(200,{url:oauth+'authorize?'+params});
      }
      if(req.method==='POST' && !fixture && req.url==='/connect'){
        const state=s.state; delete s.state;
        if(!state || now>=s.deadline || req.headers['content-type']!=='text/plain') return fail();
        let code='';
        for await(const part of req){code+=part;if(code.length>512)return fail(400)}
        if(!code.trim())return fail(400);
        const response=await request(oauth+'token',{method:'POST',redirect:'error',
          signal:AbortSignal.timeout(10000),headers:{Authorization:'Basic '+Buffer.from(client+':'+secret).toString('base64')},
          body:new URLSearchParams({code:code.trim()})});
        if(!response.ok)return fail();
        const result=await response.json();
        if(result.account_id!==account||result.location_id!==location||result.state!==state||
           typeof result.access_token!=='string'||!result.access_token)return fail();
        s.token=result.access_token;
        return send(200,{connected:true});
      }
      if(req.method==='GET' && req.url==='/tickets'){
        if(fixture)return send(200,{mode:'fixture',orders:['Website','Just Eat','Uber Eats'].map((channel,i)=>
          project({location_id:location,created_by:'Developer Tools',id:'sample-'+i,channel,
            status:'new',created_at:new Date(0).toISOString(),items:[{quantity:1,product_name:'The Ace',options:[{name:'No onions'}]}]}))});
        if(!s.token)return send(200,{mode:'disconnected'});
        s.pending??=receive(s.token,request).finally(()=>{delete s.pending});
        return send(200,{mode:'developer',manage,orders:await s.pending});
      }
      const update = /^\/status\/([a-z0-9-]{1,60})\/([a-z_]+)\/([a-z_]+)$/i.exec(req.url);
      if(req.method==='POST' && manage && !fixture && s.token && update){
        const [,id,from,to]=update;
        if(!Object.hasOwn(actions,from)||!actions[from].includes(to))return fail();
        if(busy.has(id))return fail(409);
        busy.add(id);
        try {
          const url=endpoint+'/'+id;
          const call=async method=>{
            const response=await request(url,{method,redirect:'error',signal:AbortSignal.timeout(8000),
              headers:{'X-Access-Token':s.token,'Content-Type':'application/json'},
              body:method==='PATCH'?JSON.stringify({status:to}):undefined});
            if(!response.ok)throw Error('Refresh required');
            return project(await response.json());
          };
          const before=await call('GET');
          if(before?.id!==id || before.status!==from)return fail(409);
          const updated=await call('PATCH');
          if(updated?.id!==id || updated.status!==to)return fail(409);
          return send(200,{id,status:to});
        }finally{busy.delete(id)}
      }
      return fail(404);
    }catch{return fail(502)}
  });
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  createKds({client:process.env.HUBRISE_DEV_CLIENT_ID,secret:process.env.HUBRISE_DEV_CLIENT_SECRET,
    manage:process.argv.includes('--manage-tests'),fixture:process.argv.includes('--fixture')}).listen(4762,'127.0.0.1',()=>console.log('Developer KDS at http://'+host));
}

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hosted} from './hosted.mjs';

const options={client:'dummy',secret:'test-only',identity:'staff/luton',cookies:'',now:1000};
async function connect(overrides={}){
  const auth=await hosted({...options,input:{action:'authorize'}});
  const state=new URL(auth.body.url).searchParams.get('state');
  const result=await hosted({...options,cookies:auth.setCookie,input:{action:'connect',code:'example',state},
    request:async()=>Response.json({state,access_token:'hidden-value',account_id:'1jrrr',location_id:'1jrrr-0',...overrides})});
  assert.ok(!JSON.stringify(result).includes('hidden-value'));
  return result;
}
test('rejects other locations, accounts and wrong state',async()=>{
  for(const bad of [{location_id:'1jrrr-1'},{account_id:'other'},{state:'wrong'}])
    assert.equal((await connect(bad)).status,403);
});
test('sealed session is short lived and user bound',async()=>{
  const {setCookie:cookies}=await connect();
  assert.match(cookies,/Secure; HttpOnly; SameSite=Strict/);
  for(const extra of [{identity:'other'},{now:3601000},{secret:'rotated'},{cookies:cookies.replace('=','=x')}]){
    const r=await hosted({...options,cookies,...extra,input:{action:'tickets'},request:()=>assert.fail()});
    assert.equal(r.body.connected,false);
  }
});
test('only matching synthetic tests may be updated',async()=>{
  const {setCookie:cookies}=await connect();
  const input={action:'update',id:'abc',from:'new',to:'accepted'};
  const ticket={location_id:'1jrrr-0',created_by:'Developer Tools',id:'abc',status:'new',created_at:new Date().toISOString()};
  for(const changes of [{created_by:'Uber Eats'},{status:'accepted'},{id:'xyz'},{location_id:'other'},{}]){
    const methods=[];
    const r=await hosted({...options,cookies,input,request:async(url,init)=>{
      methods.push(init.method);
      return Response.json({...ticket,...changes,...(init.method==='PATCH'?{status:'accepted'}:{})});
    }});
    const valid=!Object.keys(changes).length;
    assert.deepEqual(methods,valid?['GET','PATCH']:['GET']);
    assert.equal(r.status,valid?200:409);
  }
});
test('missing configuration never starts OAuth',async()=>{
  assert.deepEqual((await hosted({...options,secret:'',input:{action:'authorize'}})).body,{configured:false});
});
test('check proves cookie round trip before approval and blocks stale tabs',async()=>{
  const auth=await hosted({...options,input:{action:'authorize'}});
  const state=new URL(auth.body.url).searchParams.get('state');
  const cookies=auth.setCookie.split(';')[0];
  const args={...options,cookies,input:{action:'check',state}};
  assert.deepEqual((await hosted(args)).body,{ready:true});
  assert.equal((await hosted({...args,cookies:''})).body.reason,'session_missing');
  assert.equal((await hosted({...args,now:601000})).body.reason,'session_missing');
  let calls=0;
  const stale=await hosted({...args,input:{action:'connect',state:'other',code:'x'},request:()=>calls++});
  assert.equal(stale.body.reason,'session_changed');
  assert.equal(calls,0);
});
test('only fixed diagnostics reach staff, never upstream text or the code',async()=>{
  for(const [status,reason] of [[400,'code_rejected'],[401,'credentials_rejected'],[503,'exchange_failed'],[200,'invalid_reply']]){
    const auth=await hosted({...options,input:{action:'authorize'}});
    const state=new URL(auth.body.url).searchParams.get('state');
    const r=await hosted({...options,cookies:auth.setCookie,input:{action:'connect',code:' x+y ',state},
      request:async(url,init)=>{
        assert.equal(url,'https://manager.hubrise.com/oauth2/v1/token');
        assert.equal(init.body,'code=x%2By');
        assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
        return new Response('sensitive upstream body',{status});
      }});
    assert.deepEqual(r.body,{error:true,reason});
  }
});
test('order read errors are distinct from client credential rejection',async()=>{
  const cookies=(await connect()).setCookie;
  const r=await hosted({...options,cookies,input:{action:'tickets'},request:async()=>new Response('',{status:403})});
  assert.equal(r.body.reason,'orders_unavailable');
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hosted} from './hosted.mjs';

const options={client:'dummy',secret:'test-only',identity:'staff/luton',cookies:'',now:1000};
async function connect(overrides={}){
  const auth=await hosted({...options,input:{action:'authorize'}});
  const state=new URL(auth.body.url).searchParams.get('state');
  const result=await hosted({...options,cookies:auth.setCookie,input:{action:'connect',code:'example'},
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

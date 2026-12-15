import test from 'node:test';
import assert from 'node:assert/strict';
import {createKds,project,receive} from './server.mjs';
import {actions,simulationDriver} from './actions.mjs';
const row={location_id:'1jrrr-0',id:'test1',created_by:'Developer Tools',created_at:'2026-12-15T14:00:00Z',channel:'Uber Eats',status:'new',customer:{email:'hidden'},items:[{product_name:'The Ace',quantity:'1.0',options:[{name:'Cheese'}]},{deleted:true}]};
const json=(x,h={})=>Response.json(x,{headers:h});
test('reject other locations, unknown states and non-developer orders',()=>{
  for(const bad of [{location_id:'other'},{created_by:'Uber Eats Bridge'},{id:'../x'},{status:'invalid'}])
    assert.equal(project({...row,...bad}),null);
  assert.deepEqual(project(row).items,['1 × The Ace · Cheese']);
  assert(!JSON.stringify(project(row)).includes('hidden'));
});
test('cursor and order id deduplication, preserve distinct ids with same reference',async()=>{
  let calls=0;
  const rows=await receive('test',async url=>{
    calls++;assert.equal(new URL(url).origin,'https://api.hubrise.com');
    return calls===1?json([row],{'X-Cursor-Next':'abc'}):json([row,{...row,id:'test2'}]);
  });
  assert.equal(rows.length,2);assert.equal(calls,2);
  await assert.rejects(receive('test',async()=>new Response('',{status:401})));
});
async function run(t,config){
  const server=createKds(config);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const request=(await import('node:http')).request;
  let cookie='';
  return (path,method='GET',body='',headers={})=>new Promise((resolve,reject)=>{
    const req=request(base+path,{method,headers:{host:'127.0.0.1:4762',cookie,'x-mealdeck-mode':'developer','content-type':'text/plain',...headers}},res=>{
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'][0].split(';')[0];
      let data='';res.on('data',b=>data+=b);res.on('end',()=>resolve({status:res.statusCode,data}));
    });req.on('error',reject);req.end(body);
  });
}
test('fixture never calls a provider and works while closed',async t=>{
  let calls=0;
  const api=await run(t,{fixture:true,manage:true,request:()=>{calls++}});
  assert.equal((await api('/tickets')).status,401);
  await api('/');
  const tickets=JSON.parse((await api('/tickets')).data).orders;
  assert.deepEqual(tickets.map(t=>simulationDriver(t.channel)),['Uber Direct','Just Eat courier','Uber Eats courier']);
  assert.equal((await api('/status/sample-0/new/accepted','POST')).status,404);
  assert.equal(calls,0);
});
for(const variant of ['read','manage','wrong-location','wrong-state','wrong-origin']){
  test('OAuth and status policy '+variant,async t=>{
    let state,patches=0,current={...row};
    const managed=variant!=='read';
    const api=await run(t,{client:'id',secret:'secret',manage:managed,request:async(url,init)=>{
      if(url.endsWith('/token'))return json({state:variant==='wrong-state'?'bad':state,
        account_id:'1jrrr',location_id:variant==='wrong-location'?'other':'1jrrr-0',access_token:'private-value'});
      assert.equal(init.headers['X-Access-Token'],'private-value');
      if(url.includes('?'))return json([current]);
      if(init.method==='PATCH'){patches++;current.status=JSON.parse(init.body).status}
      return json(current);
    }});
    await api('/');
    assert.equal((await api('/authorize','POST','',{origin:'https://example.org'})).status,403);
    const auth=new URL(JSON.parse((await api('/authorize','POST')).data).url);
    state=auth.searchParams.get('state');
    assert.equal(auth.searchParams.get('location_id'),'1jrrr-0');
    assert.equal(auth.searchParams.get('scope'),managed?'location[orders.write]':'location[orders.read]');
    const result=await api('/connect','POST','one-time');
    assert(!result.data.includes('private-value'));
    assert.equal((await api('/connect','POST','replay')).status,403);
    if(['wrong-location','wrong-state'].includes(variant)){assert.equal(result.status,403);return}
    assert.equal(result.status,200);
    assert.equal(JSON.parse((await api('/tickets')).data).orders.length,1);
    if(variant==='wrong-origin')current.created_by='Uber Eats Bridge';
    const update=await api('/status/test1/new/accepted','POST');
    if(variant!=='manage'){assert.notEqual(update.status,200);assert.equal(patches,0);return}
    assert.equal(update.status,200);
    assert.equal((await api('/status/test1/new/accepted','POST')).status,409);
    assert.equal((await api('/status/test1/accepted/completed','POST')).status,403);
    assert.equal((await api('/status/test1/accepted/cancelled','POST')).status,200);
    assert.equal(patches,2);
    assert.equal((await api('/status/test1/cancelled/accepted','POST')).status,403);
    assert.equal((await api('/disconnect','POST')).status,200);
    assert.equal((await api('/tickets')).status,401);
  });
}
test('complete path and no post-terminal updates',()=>{
  let state='new';
  for(const next of ['accepted','in_preparation','awaiting_collection','in_delivery','completed']){
    assert(actions[state].includes(next));state=next;
  }
  assert.equal(actions[state],undefined);
});

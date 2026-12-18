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

test('restricted runtime can exchange, list and update without following redirects',async()=>{
  const auth=await hosted({...options,input:{action:'authorize'}});
  const state=new URL(auth.body.url).searchParams.get('state');
  const ticket={location_id:'1jrrr-0',created_by:'Developer Tools',id:'abc',status:'new',created_at:new Date(0).toISOString()};
  const calls=[];
  const request=async(url,init)=>{
    if(init.redirect!=='manual')throw new TypeError('Unsupported redirect mode');
    calls.push(init.method??'GET');
    if(init.method==='POST')return Response.json({state,access_token:'example',account_id:'1jrrr',location_id:'1jrrr-0'});
    if(init.method==='PATCH')return Response.json({...ticket,status:'accepted'});
    return Response.json(url.includes('?')?[ticket]:ticket);
  };
  const connection=await hosted({...options,request,cookies:auth.setCookie,input:{action:'connect',code:'example',state}});
  assert.equal(connection.body.connected,true);
  const session={...options,request,cookies:connection.setCookie};
  const list=await hosted({...session,input:{action:'tickets'}});
  assert.equal(list.body.orders[0].id,'abc');
  const result=await hosted({...session,input:{action:'update',id:'abc',from:'new',to:'accepted'}});
  assert.equal(result.body.status,'accepted');
  assert.deepEqual(calls,['POST','GET','GET','PATCH']);
});

test('exchange refuses redirects and limits without retrying or disclosing data',async()=>{
  for(const [status,reason] of [[301,'exchange_redirect'],[307,'exchange_redirect'],[308,'exchange_redirect'],
    [429,'exchange_busy'],[0,'exchange_timeout'],[-1,'exchange_unreachable']]){
    const auth=await hosted({...options,input:{action:'authorize'}});
    const state=new URL(auth.body.url).searchParams.get('state');
    let calls=0;
    const result=await hosted({...options,cookies:auth.setCookie,input:{action:'connect',state,code:'example'},
      request:async(url,init)=>{
        calls++;
        assert.equal(init.redirect,'manual');
        if(status===0)throw new DOMException('sensitive','TimeoutError');
        if(status<0)throw new TypeError('sensitive');
        return new Response('sensitive',{status,headers:{location:'https://example.invalid/other'}});
      }});
    assert.equal(calls,1);
    assert.deepEqual(result.body,{error:true,reason});
    assert.equal(result.setCookie,undefined);
  }
});

test('redirected order reads and updates cannot succeed or forward a token',async()=>{
  const cookies=(await connect()).setCookie;
  for(const input of [{action:'tickets'},{action:'update',id:'abc',from:'new',to:'accepted'}]){
    let count=0;
    const result=await hosted({...options,cookies,input,request:async(url,init)=>{
      count++;
      assert.equal(init.redirect,'manual');
      return Response.redirect('https://example.invalid/',307);
    }});
    assert.equal(count,1);
    assert.equal(result.body.connected,undefined);
    assert.ok(result.status>=400);
  }
});

test('invalid credential encoding stops before any network request',async()=>{
  const settings={...options,secret:'synthetic-✓'};
  const auth=await hosted({...settings,input:{action:'authorize'}});
  const state=new URL(auth.body.url).searchParams.get('state');
  let calls=0;
  const result=await hosted({...settings,cookies:auth.setCookie,input:{action:'connect',state,code:'example'},
    request:async()=>{calls++;}});
  assert.equal(calls,0);
  assert.deepEqual(result.body,{error:true,reason:'credential_format'});
});

test('a cancellation from another client is read and blocks a stale preparation action',async()=>{
  const {setCookie:cookies}=await connect();
  const row={id:'a1',location_id:'1jrrr-0',created_by:'Developer Tools',created_at:new Date(0).toISOString(),status:'accepted'};
  const methods=[];
  const run=input=>hosted({...options,cookies,input,request:async(url,init)=>{
    methods.push(init.method??'GET');
    return Response.json(init.method?row:[row]);
  }});
  assert.equal((await run({action:'tickets'})).body.orders[0].status,'accepted');
  row.status='cancelled';
  assert.equal((await run({action:'tickets'})).body.orders[0].status,'cancelled');
  assert.equal((await run({action:'update',id:'a1',from:'accepted',to:'in_preparation'})).status,409);
  assert.deepEqual(methods,['GET','GET','GET']);
});

test('Flyt is opt-in, isolated and cannot be patched even with a forged staff action',async()=>{
  const {setCookie:cookies}=await connect();
  const row={id:'j1',location_id:'1jrrr-0',created_by:'Just Eat Flyt',created_at:new Date(0).toISOString(),status:'new'};
  const methods=[];
  const run=(flytCreator,input={action:'tickets'})=>hosted({...options,cookies,input,flytCreator,request:async(url,init)=>{
    methods.push(init.method??'GET');
    return Response.json(init.method?row:[row,{...row,id:'other',location_id:'other'}]);
  }});
  assert.equal((await run()).body.orders.length,0);
  const orders=(await run(row.created_by)).body.orders;
  assert.equal(orders.length,1);
  assert.equal(orders[0].readOnly,true);
  assert.equal((await run(row.created_by,{action:'update',id:'j1',from:'new',to:'accepted'})).status,409);
  assert.ok(!methods.includes('PATCH'));
});

test('callback management requires an approved administrator and a sealed session',async()=>{
  const {setCookie:cookies}=await connect();
  const input={action:'callback_register'};
  const request=()=>assert.fail('no upstream access');
  assert.equal((await hosted({...options,cookies,input,request})).status,403);
  assert.equal((await hosted({...options,callbackAdmin:true,input,request})).body.connected,false);
});

test('never replace passive, active or indeterminate subscriptions',async()=>{
  const {setCookie:cookies}=await connect();
  for (const data of [{url:null,events:{order:['create']}},{url:'https://example.invalid',events:{}},null,{}, {url:null,events:[]}]){
    const methods=[];
    const result=await hosted({...options,cookies,callbackAdmin:true,input:{action:'callback_register'},
      request:async(url,init)=>{methods.push(init.method);return Response.json(data)}});
    assert.deepEqual(methods,['GET']);
    assert.ok(['unknown','conflict'].includes(result.body.callbackStatus));
  }
});

test('registration checks before writing, confirms by read-back and never repeats an uncertain POST',async()=>{
  const {setCookie:cookies}=await connect();
  let config={url:null,events:{}};
  const methods=[];
  const request=async(url,init)=>{
    methods.push(init.method);
    assert.equal(url,'https://api.hubrise.com/v1/callback');
    assert.equal(init.redirect,'manual');
    if(init.method==='POST'){
      config=JSON.parse(init.body);
      throw Error('lost reply');
    }
    return Response.json(config);
  };
  const run=async action=>(await hosted({...options,cookies,callbackAdmin:true,input:{action},request})).body.callbackStatus;
  assert.equal(await run('callback_check'),'absent');
  assert.equal(await run('callback_register'),'registered');
  assert.deepEqual(config,{url:'https://mealdeck.co.uk/api/ops/hubrise?callback=developer',events:{order:['create','update']}});
  assert.equal(await run('callback_register'),'registered');
  assert.deepEqual(methods,['GET','GET','POST','GET','GET']);
});

test('developer staff confirm a pickup time on acceptance and verify the response',async()=>{
  const {setCookie:cookies}=await connect();
  const ticket={location_id:'1jrrr-0',created_by:'Developer Tools',id:'timed',status:'received',
    expected_time_pickup:true,created_at:new Date().toISOString()};
  for(const minutes of ['20','0','121']){
    let writes=0;
    const result=await hosted({...options,cookies,input:{action:'update',id:'timed',from:'received',to:'accepted',minutes},
      request:async(_,init)=>{
        if(init.method==='GET')return Response.json(ticket);
        writes++;
        const body=JSON.parse(init.body);
        assert.deepEqual(body,{status:'accepted',confirmed_time:new Date(options.now+1200000).toISOString()});
        return Response.json({...ticket,...body});
      }});
    assert.equal(writes,minutes==='20'?1:0);
    assert.equal(result.status,minutes==='20'?200:409);
  }
});

test('developer web OAuth is opt-in, retains resource IDs and automatically registers only for approved owner',async()=>{
  const auth=await hosted({...options,webAuthorize:true,input:{action:'authorize'}});
  const url=new URL(auth.body.url),state=url.searchParams.get('state');
  assert.equal(url.searchParams.get('redirect_uri'),'https://mealdeck.co.uk/api/ops/hubrise?oauth=developer');
  assert.equal(url.searchParams.get('country'),'GB');
  let callback={url:null,events:{}};
  const calls=[];
  const request=async(url,init)=>{
    calls.push([url,init.method]);
    if(url.endsWith('/token'))return Response.json({state,access_token:'sensitive',account_id:'1jrrr',location_id:'1jrrr-0',
      account_name:'Meal Deck',location_name:'Luton',catalog_id:'cat',customer_list_id:'list',ignored:'secret'});
    if(init.method==='POST')callback=JSON.parse(init.body);
    return Response.json(callback);
  };
  const r=await hosted({...options,callbackAdmin:true,cookies:auth.setCookie,
    input:{action:'connect',code:'example',state},request});
  assert.equal(r.body.callbackStatus,'registered');
  assert.equal(r.body.resources.catalog_id,'cat');
  assert.equal(r.body.resources.customer_list_id,'list');
  assert.doesNotMatch(JSON.stringify(r.body),/sensitive|secret/);
  assert.deepEqual(calls.map(c=>c[1]),['POST','GET','POST','GET']);
  const next=await hosted({...options,cookies:r.setCookie,input:{action:'tickets'},request:async()=>Response.json([])});
  assert.equal(next.body.resources.location_name,'Luton');
  assert.equal((await hosted({...options,cookies:r.setCookie,input:{action:'authorize'}})).body.reason,'already_connected');
});

test('revocation uses authenticated server request, only clears on confirmation and never retries uncertain results',async()=>{
  const cookies=(await connect()).setCookie;
  for(const code of [200,403,503,307]){
    let calls=0;
    const result=await hosted({...options,cookies,input:{action:'disconnect'},request:async(url,init)=>{
      calls++;
      assert.equal(url,'https://manager.hubrise.com/oauth2/v1/revoke');
      assert.equal(init.method,'POST');assert.equal(init.redirect,'manual');
      assert.equal(init.body,'token=hidden-value');
      assert.match(init.headers.Authorization,/^Basic /);
      return new Response(null,{status:code});
    }});
    assert.equal(calls,1);
    if(code===200){assert.equal(result.body.connected,false);assert.match(result.setCookie,/Max-Age=0/);}
    else {assert.equal(result.body.reason,'revoke_unconfirmed');assert.equal(result.setCookie,undefined);}
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {createMealDeckConnectSandbox} from "./mealdeck.server.mjs";
const key=Buffer.alloc(32,42).toString("base64url"),now=Date.parse("2026-12-14T07:30:00Z");
const env={MONEYBRIDGE_CONNECT_ENABLED:"true",MONEYBRIDGE_CONNECT_ENVIRONMENT:"SANDBOX",MONEYBRIDGE_CONNECT_ORIGIN:"https://moneybridge.example",MONEYBRIDGE_CONNECT_SANDBOX_KEY:key};
const expected={ok:true,canExecute:false,productionAvailable:false,environment:"synthetic-local",validation:"authenticated-shape-only",requestId:"TEST-00000000-0000-4000-8000-000000000001",productId:"mealdeck",amountMinor:12345,replayProtection:"no-state-no-side-effects"};
test("MealDeck adapter signs one fixed synthetic request; no order or supplier context",async()=>{
 let calls=0;
 const api=createMealDeckConnectSandbox(env,{clock:()=>now,fetchImpl:async(url,init)=>{
  calls++;assert.equal(url.href,"https://moneybridge.example/api/connect/sandbox/validate");
  assert.equal(init.method,"POST");assert.equal(init.redirect,"error");assert.equal(init.cache,"no-store");assert.equal(init.credentials,"omit");
  assert.deepEqual(JSON.parse(init.body),{schemaVersion:1,environment:"synthetic-local",productId:"mealdeck",requestId:expected.requestId,amountMinor:12345,sourceCurrency:"GBP",destinationCountry:"PK"});
  const ts=String(Math.floor(now/1000));
  const mac=createHmac("sha256",Buffer.from(key,"base64url")).update("moneybridge-connect-sandbox-v1\nPOST\n/api/connect/sandbox/validate\nmealdeck\n"+ts+"\n").update(init.body).digest("hex");
  assert.equal(init.headers["x-moneybridge-product"],"mealdeck");assert.equal(init.headers["x-moneybridge-timestamp"],ts);assert.equal(init.headers["x-moneybridge-signature"],"v1="+mac);
  return Response.json(expected);
 }});
 assert.deepEqual(await api.validateExample(),expected);assert.equal(calls,1);
});
test("default-off, production, missing key and unsafe origin never invoke transport",()=>{
 for(const patch of [{MONEYBRIDGE_CONNECT_ENABLED:"false"},{MONEYBRIDGE_CONNECT_ENVIRONMENT:"PRODUCTION"},{MONEYBRIDGE_CONNECT_SANDBOX_KEY:""},{MONEYBRIDGE_CONNECT_ORIGIN:"https://user:pass@moneybridge.example"},{MONEYBRIDGE_CONNECT_ORIGIN:"http://moneybridge.example"}])assert.throws(()=>createMealDeckConnectSandbox({...env,...patch},{fetchImpl:()=>assert.fail("network")}));
});
test("wrong product, amount or payment authority claims fail closed",async()=>{
 for(const patch of [{productId:"dishbee"},{canExecute:true},{productionAvailable:true},{amountMinor:1},{supplier:"private"}]){
  const api=createMealDeckConnectSandbox(env,{clock:()=>now,fetchImpl:async()=>Response.json({...expected,...patch})});
  await assert.rejects(()=>api.validateExample(),/synthetic validation unavailable/);
 }
});
test("network uncertainty cannot cause an automatic retry",async()=>{
 let calls=0;const api=createMealDeckConnectSandbox(env,{clock:()=>now,fetchImpl:async()=>{calls++;throw Error("private failure");}});
 await assert.rejects(()=>api.validateExample(),/synthetic validation unavailable/);assert.equal(calls,1);
});

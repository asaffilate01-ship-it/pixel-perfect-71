import {createMoneyBridgeSandboxClient} from "./client.mjs";
/** Development-only fixed example. No order, kitchen, supplier, franchise, account or settlement data. */
export function createMealDeckConnectSandbox(env,options){
 const client=createMoneyBridgeSandboxClient({
  enabled:env?.MONEYBRIDGE_CONNECT_ENABLED==="true",
  environment:env?.MONEYBRIDGE_CONNECT_ENVIRONMENT,
  origin:env?.MONEYBRIDGE_CONNECT_ORIGIN,
  productId:"mealdeck",
  key:env?.MONEYBRIDGE_CONNECT_SANDBOX_KEY
 },options);
 return Object.freeze({validateExample:()=>client.validate({requestId:"TEST-00000000-0000-4000-8000-000000000001",amountMinor:12345})});
}

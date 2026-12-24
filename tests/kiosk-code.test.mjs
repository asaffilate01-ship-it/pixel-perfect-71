import test from "node:test";
import assert from "node:assert/strict";
import { kioskCode, readKioskCode, pickupOpen, KIOSK_TTL } from "../src/lib/kiosk-code.ts";

const now = 1798117200000;
const sample = JSON.stringify({version:1,picks:[{itemId:"wrap-ç",quantity:2}]});
for (const mode of ["phone","cash"]) {
  const code = kioskCode(mode, sample, now);
  test(mode+" QR round-trips without query parameters", () => {
    assert.match(code, /^[a-zA-Z0-9._-]+$/);
    assert.equal(readKioskCode(code,mode,now+KIOSK_TTL-1),sample);
  });
  test(mode+" rejects wrong destination, stale, future and corrupt input", () => {
    assert.equal(readKioskCode(code,mode==="phone"?"cash":"phone",now),null);
    for(const at of [NaN,now-31000,now+KIOSK_TTL]) assert.equal(readKioskCode(code,mode,at),null);
    for(const value of ["",code+"!",code+".","MDL1."+mode+"."+now+".a"]) assert.equal(readKioskCode(value,mode,now),null);
  });
}
test("large baskets do not produce partial codes",()=>assert.throws(()=>kioskCode("cash","x".repeat(2000),now)));
test("only immediate pickup can open a kiosk",()=>{
  const yes={available:true,fulfilments:["pickup"]};
  assert.equal(pickupOpen(yes),true);
  for(const change of [{advanceOnly:true},{closedToday:true},{available:false},{kitchen:{state:"paused"}},{kitchen:{state:"closed"}},{fulfilments:["delivery"]}])
    assert.equal(pickupOpen({...yes,...change}),false);
  assert.equal(pickupOpen(null),false);
});

// Node 24 runs the production TypeScript modules with Vite-style relative imports.
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("./") && !specifier.endsWith(".ts") &&
        context.parentURL?.includes("/src/lib/")) return next(specifier+".ts",context);
    return next(specifier,context);
  }
});
import test from "node:test";
import assert from "node:assert/strict";
const { launchMenuBrands } = await import("../src/lib/launch-menu-catalogue.ts");
const { addLaunchPick, encodeLaunchPicks } = await import("../src/lib/launch-menu-picks.ts");
const { launchMenuOfferBasketDisplayPrice } = await import("../src/lib/launch-menu-display-prices.ts");
const { kioskCode } = await import("../src/lib/kiosk-code.ts");
const { importKioskBasket } = await import("../src/lib/kiosk-basket.ts");
const { scheduled } = await import("../src/lib/trading-clock.ts");
const { suggestions } = await import("../src/lib/smart-basket.ts");

const catalogue = structuredClone(launchMenuBrands);
let picks = [];
for (const b of catalogue) {
  const items = b.sections.flatMap(s=>s.items);
  for(const item of items) item.available = true;
  const simple = items.find(i=>i.pricePence && !i.optionGroupIds.length);
  if (simple && picks.length < 2) picks = addLaunchPick(picks,b.id,simple.id,{},2,[],catalogue);
}
const raw = encodeLaunchPicks(picks);
const code = kioskCode("cash", raw, Date.now());
test("two brands reach both destinations with original quantities",()=>{
  assert.equal(picks.length,2);
  assert.notEqual(picks[0].brandId,picks[1].brandId);
  assert.deepEqual(importKioskBasket(code,"cash",catalogue),picks);
  assert.deepEqual(importKioskBasket(kioskCode("phone",raw,Date.now()),"phone",catalogue),picks);
  assert.equal(importKioskBasket(code,"phone",catalogue),null);
  assert.ok(suggestions(catalogue,picks,0).length);
});
test("live prices win and stock loss rejects the entire code",()=>{
  const changed = structuredClone(catalogue);
  const item = changed.flatMap(b=>b.sections).flatMap(s=>s.items).find(i=>i.id===picks[0].itemId);
  item.pricePence += 10;
  const next = importKioskBasket(code,"cash",changed);
  assert.equal(launchMenuOfferBasketDisplayPrice(next,changed).itemsSubtotalPence,
    launchMenuOfferBasketDisplayPrice(picks,catalogue).itemsSubtotalPence+20);
  item.available=false;
  assert.equal(importKioskBasket(code,"cash",changed),null);
});
test("unknown selections, quantities or payment claims fail closed",()=>{
  for(const extra of [{pricePence:1},{paid:true},{quantity:99},{selections:{fake:["unknown"]}}]){
    const basket=JSON.parse(raw);
    Object.assign(basket.picks[0],extra);
    assert.equal(importKioskBasket(kioskCode("cash",JSON.stringify(basket),Date.now()),"cash",catalogue),null);
  }
});
test("immediate collection respects holiday and closing time",()=>{
  for(const [date,expected] of [["24T22:59",true],["24T23:00",false],["25T19:00",false],["26T15:59",false],["26T16:00",true]])
    assert.equal(scheduled("collection", Date.parse("2026-12-"+date+":00Z")),expected);
});

test("all five menus survive timed checkout transfer with custom choices",async()=>{
  const { emptyTimedLaunchBasket, updateTimedLaunchBasket, encodeTimedLaunchBasket, decodeTimedLaunchBasket } = await import("../src/lib/launch-basket-expiration.ts");
  const {launchItemGroups,}=await import("../src/lib/launch-menu-picks.ts");
  const byBrand={};
  let count=0,custom=0;
  for(const brand of catalogue){
    for(const item of brand.sections.flatMap(s=>s.items)){
      const selections={};
      for(const group of launchItemGroups(brand,item)){
        if(group.options.length) selections[group.id]=[group.options[0].id];
      }
      const next=addLaunchPick([],brand.id,item.id,selections,1,[],catalogue);
      if(!next.length||!launchMenuOfferBasketDisplayPrice(next,catalogue).itemsSubtotalPence) continue;
      const raw=encodeLaunchPicks(next);
      const decoded=importKioskBasket(kioskCode("phone",raw,Date.now()),"phone",catalogue);
      assert.deepEqual(decoded,next,item.name);
      const timed=updateTimedLaunchBasket(emptyTimedLaunchBasket(),decoded);
      assert.equal(encodeLaunchPicks(decodeTimedLaunchBasket(encodeTimedLaunchBasket(timed)).picks),raw);
      byBrand[brand.name]=(byBrand[brand.name]||0)+1;count++;
      if(Object.keys(next[0].selections).length) custom++;
    }
  }
  assert.equal(Object.keys(byBrand).length,5);
  assert.ok(count>=96 && custom>=21);
  
});

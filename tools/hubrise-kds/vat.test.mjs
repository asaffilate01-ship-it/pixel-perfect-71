import {test} from "node:test";
import assert from "node:assert/strict";
import {includedVat,developerTotals} from "../../src/lib/luton-vat.mjs";
import {project} from "./protocol.mjs";
test("Gross prices and discounts remain authoritative, including penny rounding",()=>{
  for(let p=0;p<100001;p++){
    const {gross,net,vat}=includedVat(p);
    assert.equal(gross,p);
    assert.equal(net+vat,p);
    assert.equal(vat,Math.floor((p+3)/6));
  }
  assert.deepEqual(includedVat(3870),{gross:3870,net:3225,vat:645});
  assert.deepEqual(includedVat(4160),{gross:4160,net:3467,vat:693});
  for(const invalid of [-1,0.2,NaN])assert.throws(()=>includedVat(invalid));
});
test("Synthetic ticket preserves modifier and does not relabel other currencies",()=>{
  const row={location_id:"1jrrr-0",created_by:"Developer Tools",created_at:new Date().toISOString(),
    status:"new",id:"abc",total:"7.99 GBP",items:[{product_name:"The Ace",quantity:1,options:[{name:"Meal"}]}]};
  assert.deepEqual(project(row).totals,["Net £6.66","VAT included (20%) £1.33","Total £7.99"]);
  assert.deepEqual(project(row).items,["1 × The Ace · Meal"]);
  assert.deepEqual(developerTotals("7.99 EUR"),[]);
});

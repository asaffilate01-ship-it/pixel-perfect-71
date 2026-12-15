import { describe,expect,test } from "bun:test";
import { manualCourierAccountSchema,manualCourierBoardSchema,manualCourierClaimSchema,manualCourierActions,manualCourierFeePence,manualCourierFresh,manualCourierFreshClaim } from "../src/lib/mealdeck-manual-courier";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const stamp="2026-12-14T12:00:00Z";
const account=manualCourierAccountSchema.parse({provider:"stuart",accountRef:"fixture",maxFeePence:500,approvedUntil:"2026-12-14T13:00:00Z"});
const claim=manualCourierClaimSchema.parse({orderId:id(1),claimId:id(2),provider:account.provider,accountRef:account.accountRef,storeOrderId:"0001",state:"claimed",version:1,created:true,responsibleForClaim:true,maxFeePence:500,staffDeliveryReference:null,staffFeePence:null,feeReviewRequired:false,handoverReference:null,deliveryProofReference:null,updatedAt:stamp});
describe("manual courier UI contracts",()=>{
  test("only an exact new claim and matching readback grant one submission",()=>{
    const read={...claim,created:false};
    expect(manualCourierFreshClaim(claim,read,claim.orderId,claim.claimId,account)).toBe(true);
    for(const bad of [undefined,{...read,version:2},{...read,responsibleForClaim:false},{...read,claimId:id(3)}]) expect(manualCourierFreshClaim(claim,bad,claim.orderId,claim.claimId,account)).toBe(false);
    expect(manualCourierFreshClaim(read,read,claim.orderId,claim.claimId,account)).toBe(false);
  });
  test("boards cannot grant submission authority and must have exact scope and fresh clock",()=>{
    const b={tenantId:id(3),locationId:id(4),checkedAt:stamp,accounts:[account],claims:[{...claim,created:false}],limited:false};
    expect(manualCourierBoardSchema.safeParse({...b,claims:[claim]}).success).toBe(false);
    expect(manualCourierBoardSchema.safeParse({...b,claims:[...b.claims,...b.claims]}).success).toBe(false);
    expect(manualCourierFresh(b,id(3),id(4),Date.parse(stamp))).toBe(true);
    expect(manualCourierFresh(b,id(5),id(4),Date.parse(stamp))).toBe(false);
    expect(manualCourierFresh(b,id(3),id(4),Date.parse(stamp)+30000)).toBe(false);
  });
  test("uncertainty, fee holds and staff-only evidence cannot skip states",()=>{
    expect(manualCourierActions(claim,true,false)).toEqual(["uncertain","confirm_booking"]);
    expect(manualCourierActions({...claim,state:"staff_recorded",created:false,feeReviewRequired:true},true,false)).toEqual([]);
    expect(manualCourierActions({...claim,state:"staff_recorded",created:false,feeReviewRequired:true},true,true)).toEqual(["approve_fee"]);
    expect(manualCourierActions({...claim,responsibleForClaim:false},true,true)).toEqual(["takeover"]);
    expect(manualCourierClaimSchema.safeParse({...claim,state:"delivered_recorded"}).success).toBe(false);
  });
  test("fee conversion uses bounded integer pence",()=>{
    expect(manualCourierFeePence("4.50")).toBe(450);expect(manualCourierFeePence("0")).toBe(0);
    for(const v of ["","-1","1.001","1e2","1000.01","01.00"])expect(manualCourierFeePence(v)).toBeNull();
  });
});

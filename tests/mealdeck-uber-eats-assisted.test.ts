import { describe, expect, test } from "bun:test";
import {
  assistedUberActions,
  assistedUberBoardSchema,
  assistedUberFresh,
  assistedUberKitchenSlip,
  assistedUberOrderSchema,
} from "../src/lib/mealdeck-uber-eats-assisted";

const stamp = "2026-12-09T20:00:00Z";
const now = Date.parse(stamp);
const id = "00000000-0000-4000-8000-000000000001";
const connectorId = "00000000-0000-4000-8000-000000000002";
const fixture = assistedUberOrderSchema.parse({
  id, connectorId, externalOrderId: "full-order-001",
  snapshot: { displayReference:"001Ab",fulfilment:"platform_delivery",placedAt:stamp,notBefore:null,notes:"Separate drinks",
    items:[{name:"Burger",quantity:2,modifiers:"No onion",instructions:"Check sesame"},{name:"Drink",quantity:1,modifiers:"No ice",instructions:""}] },
  state:"preparing",readyPositions:[],checkedAt:stamp,version:2,updatedAt:stamp,
});

describe("Uber Eats staff-assisted workflow contracts", () => {
  test("retains source identity, bounded food data, and no native payment assertion", () => {
    expect(fixture.externalOrderId).toBe("full-order-001");
    expect(fixture.snapshot.displayReference).toBe("001Ab");
    expect(assistedUberOrderSchema.safeParse({...fixture,paymentStatus:"provider_prepaid"}).success).toBe(false);
    expect(assistedUberOrderSchema.safeParse({...fixture,snapshot:{...fixture.snapshot,customerPhone:"fixture"}}).success).toBe(false);
  });
  test("requires all distinct line positions before packing", () => {
    expect(assistedUberActions(fixture,true,now).pack).toBe(false);
    expect(assistedUberActions({...fixture,readyPositions:[1,2]},true,now).pack).toBe(true);
    for (const positions of [[1,1],[3],[0],[-1],[1.5]]) expect(assistedUberOrderSchema.safeParse({...fixture,readyPositions:positions}).success).toBe(false);
    expect(assistedUberOrderSchema.safeParse({...fixture,state:"packed",readyPositions:[1]}).success).toBe(false);
  });
  test("disabled, scheduled, stale and cancelled orders cannot enter preparation", () => {
    expect(assistedUberActions(fixture,false,now).item).toBe(false);
    expect(assistedUberActions(fixture,true,now+15*60_000+1).item).toBe(false);
    const scheduled = {...fixture,state:"review" as const,checkedAt:null,snapshot:{...fixture.snapshot,notBefore:"2026-12-09T21:00:00Z"}};
    expect(assistedUberActions(scheduled,true,now).verify).toBe(false);
    expect(assistedUberActions({...fixture,state:"cancelled"},true,now)).toEqual({verify:false,item:false,pack:false,ready:false,handover:false,cancel:false});
    expect(assistedUberFresh(null,now,30_000)).toBe(false);
    expect(assistedUberFresh(stamp,now-6_000,30_000)).toBe(false);
  });
  test("staff ready is distinct from physical handover and delivery", () => {
    const packed = {...fixture,state:"packed" as const,readyPositions:[1,2]};
    expect(assistedUberActions(packed,true,now).ready).toBe(true);
    expect(assistedUberActions(packed,true,now).handover).toBe(false);
    expect(assistedUberActions({...packed,state:"ready_recorded"},true,now).handover).toBe(true);
  });
  test("ticket slip preserves allergens and quantity without claiming a payment or print dispatch", () => {
    const slip=assistedUberKitchenSlip(fixture,"Fixture brand","Hot station");
    expect(slip).toContain("STAFF TRANSCRIPTION");
    expect(slip).toContain("001Ab");
    expect(slip).toContain("2 × Burger");
    expect(slip).toContain("Check sesame");
    expect(slip).toContain("Not a payment receipt");
  });
  test("board validates scope and rejects a malformed saved ticket", () => {
    const board={tenantId:id,locationId:connectorId,checkedAt:stamp,connections:[],orders:[fixture],limited:false};
    expect(assistedUberBoardSchema.safeParse(board).success).toBe(true);
    expect(assistedUberBoardSchema.safeParse({...board,orders:[{...fixture,state:"delivered"}]}).success).toBe(false);
  });
});

test("assisted board and kitchen slip distinguish three sources and retain legacy Uber readback", () => {
  const legacy = { id: connectorId, label:"Test store", storeId:"store-a", station:"Hot", brand:null, available:true };
  const b = { tenantId:id,locationId:connectorId,checkedAt:stamp,connections:[legacy],orders:[fixture],limited:false };
  expect(assistedUberBoardSchema.parse(b).connections[0]?.platform).toBe("uber_eats");
  for (const [platform, label] of [["just_eat","JUST EAT"],["deliveroo","DELIVEROO"]] as const) {
    expect(assistedUberBoardSchema.parse({...b,connections:[{...legacy,platform}]}).connections[0]?.platform).toBe(platform);
    const slip = assistedUberKitchenSlip(fixture,"Brand","Station",platform);
    expect(slip).toContain("MEALDECK · " + label);
    expect(slip).not.toContain("UBER EATS");
    expect(slip).toContain("Not a payment receipt");
  }
  expect(assistedUberBoardSchema.safeParse({...b,connections:[{...legacy,platform:"stuart"}]}).success).toBe(false);
});

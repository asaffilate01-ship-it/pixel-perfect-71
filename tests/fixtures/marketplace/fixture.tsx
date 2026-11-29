import { createRoot } from "react-dom/client";
import { MarketplaceOrderCard } from "../../../src/components/ops/marketplace-kitchen-panel";
import type { MarketplaceBoardOrder } from "../../../src/lib/mealdeck-marketplace-board";
import "../../../src/styles.css";
import "../../../src/components/ops/ops-theme.css";

const uid=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const now=new Date().toISOString();
const sample:MarketplaceBoardOrder={
  order_id:uid(1),connector_id:uid(2),station_id:uid(3),station_name:"Grill and packing",brand_id:null,brand_name:"Synthetic QA kitchen",
  marketplace:{platform:"deliveroo",display_reference:"00AB-19",platform_state:"accepted",confirmed_at:now,sync_state:"idle",pending_action:null,capabilities:{accept:false,preparing:false,ready:false,handover:false}},
  fulfilment:"platform_delivery",payment_responsibility:"platform",payment_status:"provider_prepaid",kitchen_eligible:true,not_before:null,currency:"GBP",total_pence:1599,placed_at:now,received_at:now,hold_reason:null,revision:1,
  items:[{externalLineId:"fixture-main",name:"Stir-Fry Doner",quantity:2,unitPricePence:650,modifiers:[{name:"Included side · Rice",quantity:2},{name:"Doner flavour · Medium",quantity:2}],notes:"Keep the selected side with each main."},{externalLineId:"fixture-extra",name:"Additional fries",quantity:1,unitPricePence:299,modifiers:[],notes:null}],
  notes:"Synthetic layout fixture only. Verify notes with the merchant; no real customer or live order.",
};
const samples=[sample,{...sample,order_id:uid(4),marketplace:{...sample.marketplace,platform:"uber_eats" as const,display_reference:"00031-UE",platform_state:"preparing" as const},fulfilment:"merchant_delivery" as const},
  {...sample,order_id:uid(5),marketplace:{...sample.marketplace,platform:"just_eat" as const,display_reference:"00062-JE",platform_state:"new" as const},fulfilment:"collection" as const,kitchen_eligible:false}];
createRoot(document.getElementById("root")!).render(<main className="md-ops-shell min-h-screen p-3 sm:p-6"><div className="mx-auto max-w-6xl space-y-5"><header><p className="text-xs font-bold md-ops-muted">LOCAL SYNTHETIC QA · NO LIVE ORDERS</p><h1 className="mt-2 text-2xl font-black md-ops-ink">Marketplace kitchen orders</h1></header><div className="grid items-start gap-4 lg:grid-cols-2">{samples.map(order=><MarketplaceOrderCard key={order.order_id} order={order} fresh/>)}</div></div></main>);

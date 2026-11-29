import type { KdsOrder, KdsStation } from "./mealdeck-kds";
import type { KdsCompletedOrder } from "./mealdeck-kds-workflow";
import { kdsOrderStage, type KdsOrderStage } from "./mealdeck-kds-presentation";
import { formatPackingBagName } from "./mealdeck-packing-name";
import { orderDisplayNumber } from "./mealdeck-order-number";

export type KdsView = "tickets" | "stages";
export type KdsSort = "oldest" | "newest";
export type KdsFulfilmentFilter = "all" | KdsOrder["fulfilment"];
export type KdsStageFilter = "all" | KdsOrderStage;

export const KDS_ACTIVE_STAGES = ["queued", "accepted", "preparing", "ready", "sealed"] as const;
export const KDS_FULFILMENT_LABELS: Record<KdsOrder["fulfilment"], string> = {
  delivery: "Delivery",
  pickup: "Collection",
  curbside: "Kerbside",
  dine_in: "Dine in",
};

/** Filters select complete master orders; they never trim a ticket's food or bags. */
export function matchesKdsOrderSearch(order: KdsOrder | KdsCompletedOrder, query: string): boolean {
  const terms = query.trim().toLocaleLowerCase("en-GB").split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const values = [
    orderDisplayNumber(order.order_number, order.display_code),
    order.display_code,
    KDS_FULFILMENT_LABELS[order.fulfilment],
    order.notes ?? "",
    ...order.items.flatMap((item) => [
      item.item_name,
      item.brand_name,
      item.participant_name ?? "",
      item.notes ?? "",
      ...item.modifiers,
      ...(item.mealComponents?.map((component) => component.name) ?? []),
      ...(item.bags?.map(formatPackingBagName) ?? []),
    ]),
    ...("vehicle" in order && order.vehicle
      ? [order.vehicle.make, order.vehicle.colour, order.vehicle.registrationLast4]
      : []),
    ...((order.fulfilment === "pickup" || order.fulfilment === "curbside") && order.pickupContact
      ? [order.pickupContact.name, order.pickupContact.phone]
      : []),
    ...("deliveryContact" in order && order.deliveryContact
      ? [order.deliveryContact.name, order.deliveryContact.phone]
      : []),
    ...("deliveryAddress" in order && order.deliveryAddress
      ? [
          order.deliveryAddress.postcode,
          order.deliveryAddress.roadName,
          order.deliveryAddress.doorNumber,
          order.deliveryAddress.addressLine2,
        ]
      : []),
  ].map((value) => value.toLocaleLowerCase("en-GB"));
  return terms.every((term) => values.some((value) => value.includes(term)));
}

type Filters = { query: string; fulfilment: KdsFulfilmentFilter; sort: KdsSort };

export const KDS_STATION_ALL = "all";
export const KDS_STATION_NEEDS_ROUTING = "needs_routing";

/** Read-only grouping of the current, authorised board snapshot. */
export function kdsStationWorkload(stations: readonly KdsStation[], orders: readonly KdsOrder[]) {
  return stations.map((station) => {
    const routed = orders.filter((order) =>
      order.tickets.some((ticket) => ticket.station_id === station.station_id),
    );
    return {
      id: station.station_id,
      name: station.name,
      active: station.active,
      orders: routed.length,
      openTickets: routed.reduce(
        (total, order) =>
          total +
          order.tickets.filter(
            (ticket) => ticket.station_id === station.station_id && ticket.status !== "ready",
          ).length,
        0,
      ),
    };
  });
}

function matchesStation(order: KdsOrder, station: string | undefined): boolean {
  if (!station || station === KDS_STATION_ALL) return true;
  if (station === KDS_STATION_NEEDS_ROUTING) return !order.routing_complete;
  return order.tickets.some((ticket) => ticket.station_id === station);
}

export function selectKdsOrders(
  orders: readonly KdsOrder[],
  filters: Filters & { stage: KdsStageFilter; station?: string },
): KdsOrder[] {
  return orders
    .filter(
      (order) =>
        (filters.stage === "all" || kdsOrderStage(order) === filters.stage) &&
        matchesStation(order, filters.station) &&
        (filters.fulfilment === "all" || order.fulfilment === filters.fulfilment) &&
        matchesKdsOrderSearch(order, filters.query),
    )
    .sort((a, b) => {
      const difference = Date.parse(a.released_at) - Date.parse(b.released_at);
      return (
        (filters.sort === "newest" ? -difference : difference) ||
        a.order_id.localeCompare(b.order_id)
      );
    });
}

export function selectCompletedKdsOrders(
  orders: readonly KdsCompletedOrder[],
  filters: Filters,
): KdsCompletedOrder[] {
  return orders
    .filter(
      (order) =>
        (filters.fulfilment === "all" || order.fulfilment === filters.fulfilment) &&
        matchesKdsOrderSearch(order, filters.query),
    )
    .sort((a, b) => {
      const difference = Date.parse(a.completed_at) - Date.parse(b.completed_at);
      return (
        (filters.sort === "newest" ? -difference : difference) ||
        a.order_id.localeCompare(b.order_id)
      );
    });
}

export function kdsTicketProgress(order: KdsOrder) {
  const readyLines = order.items.filter((item) => item.status === "ready").length;
  return {
    readyLines,
    totalLines: order.items.length,
    quantity: order.items.reduce((total, item) => total + item.quantity, 0),
    bagCount: new Set(order.items.flatMap((item) => item.bags?.map((bag) => bag.number) ?? []))
      .size,
    percent: order.items.length ? Math.round((readyLines / order.items.length) * 100) : 0,
  };
}

export function kdsClockTime(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
  });
}

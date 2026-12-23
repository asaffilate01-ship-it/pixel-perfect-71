import { useState } from "react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import type { Merchandising } from "@/lib/smart-basket";
import { canQuickAddLaunchItem } from "@/lib/launch-menu-picks";
import { usePublicMenu } from "../menus/use-public-menu";

type Report = {
  revision: number;
  rules: Merchandising;
  stats: {
    quotes: number;
    accepted: number;
    paid: number;
    withExtra: number;
    revenue: number;
  };
};
export function BasketDesk({
  tenantId,
  locationId,
}: {
  tenantId: string;
  locationId: string;
}) {
  const [report, set] = useState<Report | null>(null);
  const [busy, wait] = useState(false);
  const [message, say] = useState("");
  const [source, choose] = useState("");
  const [target, pair] = useState("");
  const { catalogue, ready } = usePublicMenu();
  const items = catalogue.flatMap((brand) =>
    brand.sections.flatMap((section) =>
      section.items.map((item) => ({
        item,
        label: brand.name + " · " + item.name,
      })),
    ),
  );
  const extras = items.filter(
    ({ item }) =>
      item.available === true &&
      canQuickAddLaunchItem(item) &&
      !item.promotion &&
      !!item.pricePence,
  );
  const name = (id: string) => items.find((e) => e.item.id === id)?.label ?? id;
  async function load(save: boolean) {
    wait(true);
    say("");
    try {
      const data = await opsRpc<Report>("md_basket_admin", {
        p_tenant: tenantId,
        p_location: locationId,
        ...(save && report
          ? { p_rules: report.rules, p_revision: report.revision }
          : {}),
      });
      set(data);
      say(
        save
          ? "Saved. New baskets will use these rules."
          : "Loaded latest settings.",
      );
    } catch {
      say(
        "Unable to confirm settings. Check installation, admin access and MFA, then reload before editing.",
      );
    } finally {
      wait(false);
    }
  }
  const { rules, stats } = report ?? {};
  const update = (patch: Partial<Merchandising>) => {
    if (report) set({ ...report, rules: { ...report.rules, ...patch } });
  };
  const button = "min-h-11 rounded-xl border px-3 py-2 font-semibold";
  return (
    <section className="my-4 rounded-2xl border p-4">
      <h3 className="font-bold">Basket recommendations · Luton</h3>
      <button
        type="button"
        className={button}
        disabled={busy}
        onClick={() => void load(false)}
      >
        {report ? "Reload saved settings" : "Open settings and results"}
      </button>
      <p role="status">{message}</p>
      {rules && stats && (
        <fieldset disabled={busy} className="min-w-0 grid gap-3 mt-3">
          <p>
            Last 30 days · {stats.quotes} quotes after seeing suggestions ·{" "}
            {stats.accepted} included an add-on · {stats.paid} paid (
            {stats.quotes
              ? Math.round((stats.paid * 100) / stats.quotes) + "%"
              : "–"}{" "}
            conversion).
          </p>
          <p>
            {stats.withExtra} paid orders with a reported add-on · £
            {(stats.revenue / 100).toFixed(2)} whole-order revenue. Includes the
            original dishes. Repeat quotes count separately.
          </p>
          {(
            [
              ["enabled", "Show recommendations"],
              ["crossBrand", "Include other brands"],
              ["checkout", "Show before payment review"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="py-2">
              <input
                type="checkbox"
                checked={rules[key]}
                onChange={(e) => update({ [key]: e.target.checked })}
              />{" "}
              {label}
            </label>
          ))}
          <label>
            Basket suggestions{" "}
            <select
              value={rules.limit}
              onChange={(e) => update({ limit: Number(e.target.value) })}
            >
              {[1, 2, 3].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            When the basket includes
            <select
              className="block w-full min-h-11"
              value={source}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Select dish</option>
              {items.map(({ item, label }) => (
                <option key={item.id} value={item.id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Suggested extra
            <select
              className="block w-full min-h-11"
              value={target}
              onChange={(e) => pair(e.target.value)}
            >
              <option value="">Select available extra</option>
              {extras.map(({ item, label }) => (
                <option key={item.id} value={item.id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              disabled={
                !ready ||
                !source ||
                !target ||
                target === source ||
                rules.hidden.includes(target) ||
                rules.links.length >= 30 ||
                rules.links.some(([a, b]) => a === source && b === target)
              }
              onClick={() =>
                update({ links: [...rules.links, [source, target]] })
              }
            >
              Prioritise pairing
            </button>
            <button
              type="button"
              className={button}
              disabled={
                !ready ||
                !target ||
                rules.hidden.includes(target) ||
                rules.hidden.length >= 30
              }
              onClick={() => update({ hidden: [...rules.hidden, target] })}
            >
              Exclude extra
            </button>
          </div>
          {rules.links.map(([a, b], i) => (
            <button
              type="button"
              className={button}
              key={a + ":" + b}
              onClick={() =>
                update({ links: rules.links.filter((_, idx) => idx !== i) })
              }
            >
              {name(a)} → {name(b)} · Remove
            </button>
          ))}
          {rules.hidden.map((id) => (
            <button
              type="button"
              className={button}
              key={id}
              onClick={() =>
                update({ hidden: rules.hidden.filter((x) => x !== id) })
              }
            >
              Excluded · {name(id)} · Restore
            </button>
          ))}
          <button
            type="button"
            className={button}
            onClick={() => void load(true)}
          >
            Save rules
          </button>
        </fieldset>
      )}
    </section>
  );
}

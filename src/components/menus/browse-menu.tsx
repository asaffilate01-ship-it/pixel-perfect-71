import { useState } from "react";
import { dishTitle } from "@/lib/deck-discovery";
import { formatLaunchMenuItemPrice } from "@/lib/launch-menu-display-prices";
import {
  isLaunchBrandPriceApproved,
  type LaunchMenuBrand,
} from "@/lib/launch-menu-catalogue";

// Read-only by construction. This component has no basket, order or session callbacks.
export function BrowseMenu({
  brands,
  initialBrand,
  initialSection,
  availabilityConfirmed = false,
  logo,
  canChoose,
  onBrand,
}: {
  brands: readonly LaunchMenuBrand[];
  initialBrand: string;
  initialSection: string | undefined;
  availabilityConfirmed?: boolean;
  logo: (id: string) => string;
  canChoose: boolean;
  onBrand: (id: string) => void;
}) {
  const [selected, select] = useState(initialBrand);
  const [category, filter] = useState(initialSection ?? "");
  const [query, search] = useState("");
  const visible = brands.filter((b) => isLaunchBrandPriceApproved(b.id));
  const current = visible.find((b) => b.id === selected) ?? visible[0];
  const term = query.trim().toLowerCase();
  const sections =
    current?.sections.filter((s) =>
      s.items.some((i) => i.available === true),
    ) ?? [];
  const active = sections.some((s) => s.id === category) ? category : "";
  const results = (term ? visible : current ? [current] : []).flatMap((b) =>
    b.sections.flatMap((s) => {
      if (!term && active && s.id !== active) return [];
      const items = s.items.filter(
        (i) =>
          i.available === true &&
          (!term ||
            [b.name, s.title, i.name, dishTitle(i), i.description]
              .join(" ")
              .toLowerCase()
              .includes(term)),
      );
      return items.length ? [{ b, s, items }] : [];
    }),
  );
  return (
    <section
      id="browse-menu"
      tabIndex={-1}
      aria-labelledby="browse-title"
      className="my-5 scroll-mt-28 rounded-3xl border border-amber-200 bg-[#fffaf0] p-4 text-stone-950 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="browse-title" className="text-2xl font-black">
            Browse the menus
          </h2>
          <p className="text-sm">
            Explore dishes and prices any time. Availability is checked when you
            order.
          </p>
        </div>
        {canChoose && (
          <a
            href="#order-options"
            className="inline-flex min-h-11 items-center rounded-full bg-stone-950 px-4 text-sm font-bold text-white"
          >
            Order options ↑
          </a>
        )}
      </div>
      <input
        type="search"
        aria-label="Search all menus"
        placeholder="Search all menus"
        value={query}
        onChange={(e) => search(e.target.value)}
        className="my-4 min-h-12 w-full rounded-xl border border-stone-400 bg-white px-4 text-base text-stone-950"
      />
      <div
        role="group"
        aria-label="Browse by brand"
        className="grid grid-cols-2 gap-2 sm:grid-cols-5"
      >
        {visible.map((b) => (
          <button
            type="button"
            key={b.id}
            aria-pressed={!term && b === current}
            onClick={() => {
              select(b.id);
              onBrand(b.id);
              filter("");
              search("");
            }}
            className="flex min-h-14 min-w-0 flex-col items-center justify-center rounded-xl border border-stone-300 bg-white p-2 text-sm font-bold aria-pressed:border-stone-950 aria-pressed:bg-amber-300"
          >
            <img
              src={logo(b.id)}
              width="72"
              height="42"
              className="h-11 object-contain"
              alt=""
            />
            {b.name}
          </button>
        ))}
      </div>
      {!term && (
        <label className="mt-4 block text-sm font-bold">
          {current?.name} categories
          <select
            className="mt-1 block min-h-11 w-full rounded-xl border border-stone-400 bg-white px-3 text-base text-stone-950"
            value={active}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">All categories</option>
            {sections.map((s) => (
              <option value={s.id} key={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <p role="status" className="mt-3 text-sm">
        {!term && category === "desserts" && !active && availabilityConfirmed && (
          <strong className="mb-1 block">
            Desserts are currently unavailable on this menu.
            {results.length > 0 && " Showing other items instead."}
          </strong>
        )}
        {results.length
          ? results.reduce((n, r) => n + r.items.length, 0) +
            (term ? " items across all menus" : " items on this menu")
          : term
            ? "No matches. Try another dish or choose a brand."
            : "No dishes to display. Try another brand."}
      </p>
      {results.map(({ b, s, items }) => (
        <section key={b.id + "/" + s.id} className="mt-5">
          <h3 className="text-lg font-extrabold">
            {term && b.name + " · "}
            {s.title}
          </h3>
          <ul className="mt-2 grid gap-2 md:grid-cols-2">
            {items.map((item) => (
              <li
                key={item.id}
                className="min-w-0 rounded-xl border border-stone-200 bg-white p-4"
              >
                <div className="flex flex-wrap justify-between gap-2 font-bold">
                  <span className="[overflow-wrap:anywhere]">
                    {dishTitle(item)}
                  </span>
                  <span className="tabular-nums">
                    {item.priceVariants?.length ? "From " : ""}
                    {formatLaunchMenuItemPrice(item)}
                  </span>
                </div>
                {item.description && (
                  <p className="mt-1 text-sm text-stone-700">
                    {item.description}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <a
        href="#order-options"
        className="mt-4 inline-flex min-h-11 items-center font-bold underline"
      >
        Back to service information ↑
      </a>
    </section>
  );
}

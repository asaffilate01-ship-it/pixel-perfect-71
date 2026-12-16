// Offline only. Generate an isolated Drizzle migration without touching a database.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const inputs = [
  "operations/20261129_smart_delivery_context.sql",
  "operations/20261129_external_courier_bookings.sql",
  "operations/20261129_courier_status_recovery.sql",
  "post-install-migrations/20261216120000_mealdeck_road_delivery.sql",
  "operations/20261216_road_delivery_report.sql",
];

export const ledger = {
  migrationsSchema: "drizzle",
  migrationsTable: "__mealdeck_road_delivery",
};

export function prepareRoadDelivery(folder) {
  const tag = "0000_luton_road_delivery";
  // Drizzle owns the transaction. Keep function bodies and quoted SQL intact.
  const blocks = inputs.map((path) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    if (
      source.match(/^begin;\s*$/gim)?.length !== 1 ||
      source.match(/^commit;\s*$/gim)?.length !== 1 ||
      !/\ncommit;\s*$/i.test(source) ||
      /\$md_(?:body|operation)\$|--> statement-breakpoint|^rollback;/im.test(
        source,
      )
    )
      throw new Error("Unexpected transaction structure in " + path);
    const body = source.replace(/^begin;$/im, "").replace(/\ncommit;\s*$/i, "");
    return (
      "-- " +
      path +
      "\ndo $md_operation$ begin execute $md_body$\n" +
      body +
      "\n$md_body$; end $md_operation$;"
    );
  });
  blocks.unshift(`do $preflight$ begin
    if to_regnamespace('dishbee_private') is not null or
       to_regclass('mealdeck_private.courier_booking_intents') is not null or
       to_regclass('mealdeck_private.courier_recovery_jobs') is not null or
       to_regprocedure('public.mealdeck_smart_delivery_context(uuid,uuid,uuid,uuid)') is not null or
       to_regprocedure('public.mealdeck_ops_courier_booking_board(uuid,uuid)') is not null or
       exists(select from information_schema.columns where table_schema='mealdeck_private'
         and table_name='checkout_quotes' and column_name in ('road_fee','road_snapshot'))
    then raise exception 'Unexpected or partially installed MealDeck delivery stack'; end if;
  end $preflight$;`);
  const sql = blocks.join("\n--> statement-breakpoint\n") + "\n";
  const journal = {
    version: "7",
    dialect: "postgresql",
    entries: [
      { idx: 0, version: "7", when: 1797422400000, tag, breakpoints: true },
    ],
  };
  mkdirSync(folder);
  mkdirSync(join(folder, "meta"));
  writeFileSync(join(folder, tag + ".sql"), sql, { flag: "wx" });
  writeFileSync(
    join(folder, "meta", "_journal.json"),
    JSON.stringify(journal, null, 2) + "\n",
    { flag: "wx" },
  );
  return {
    ...ledger,
    migrationsFolder: folder,
    sha256: createHash("sha256").update(sql).digest("hex"),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3)
    throw new Error("Supply a new output directory");
  console.log(JSON.stringify(prepareRoadDelivery(resolve(process.argv[2]))));
}

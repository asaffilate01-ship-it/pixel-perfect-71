import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { asActor, createDatabase, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import { buildPublicMenuSql } from "../../deploy/mealdeck/public-menu.mjs";
import { buildPublicMenuReadSql } from "../../deploy/mealdeck/public-menu-read.mjs";

// Real SQL in a disposable independent schema. Native mode requires the
// explicitly empty localhost database enforced by the shared harness.
const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let checks = 0;
const check = async (label, action) => {
  await action();
  console.log(`PASS food-review queue ${++checks}: ${label}`);
};
const operation = await readFile(
  new URL("../../deploy/mealdeck/operations/20261129_food_review_queue.sql", import.meta.url),
  "utf8",
);
const signature = "public.mealdeck_ops_food_review_queue(uuid,uuid,text,text,uuid,jsonb,integer)";
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await db.exec(
    "create table auth.mfa_factors(id uuid primary key default gen_random_uuid(),user_id uuid not null,status text not null)",
  );
  await db.exec(buildPublicMenuSql());
  await db.exec(buildPublicMenuReadSql());
  for (const name of ["product_food_information", "ingredient_provenance", "recipe_edit_guard"])
    await db.exec(
      await readFile(
        new URL(`../../deploy/mealdeck/operations/20261129_${name}.sql`, import.meta.url),
        "utf8",
      ),
    );
  const template = (
    await db.query(
      "select id,brand_id,category_id from public.menu_items where tenant_id=$1 and sku=$2",
      [f.tenantId, f.ace.id],
    )
  ).rows[0];
  const document = {
    serving: "Synthetic portion",
    ingredients: "Synthetic recipe declaration",
    contains: ["milk"],
    mayContain: [],
    crossContact: "Synthetic checked preparation assessment",
    evidence: "PRIVATE supplier fixture evidence",
  };
  const api = (name, args, actor = f.owner) =>
    asActor(db, actor, () =>
      scalar(`select public.${name}(${args.map((_, index) => "$" + (index + 1)).join(",")})`, args),
    );
  const read = (item) => api("mealdeck_ops_food_information", [f.tenantId, f.locationId, item]);
  const save = async (item, reviewed = true, legacy = false) => {
    const prior = await read(item);
    return api(
      legacy ? "mealdeck_ops_save_food_information" : "mealdeck_ops_save_food_information_checked",
      [
        f.tenantId,
        f.locationId,
        item,
        prior.revision,
        prior.basis,
        JSON.stringify(document),
        reviewed,
        reviewed,
      ],
    );
  };
  await save(template.id, true, true);
  const beforePublic = await scalar(
    "select pg_get_functiondef('public.mealdeck_public_menu_with_food_information()'::regprocedure)",
  );

  await check(
    "guarded repeatable install, history dependency and read-only API grants",
    async () => {
      await db.exec("create schema dishbee_private");
      await assert.rejects(() => db.exec(operation), /wrong_installation/);
      await db.exec("rollback; drop schema dishbee_private");
      await assert.rejects(() => db.exec(operation), /history_required/);
      await db.exec("rollback");
      await db.exec(
        await readFile(
          new URL(
            "../../deploy/mealdeck/operations/20261129_food_review_history.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      await db.exec(operation);
      await db.exec(operation);
      assert.equal(
        await scalar(
          "select pg_get_functiondef('public.mealdeck_public_menu_with_food_information()'::regprocedure)",
        ),
        beforePublic,
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
          role === "authenticated",
        );
        assert.equal(
          await scalar(
            "select has_function_privilege($1,'mealdeck_private.food_review_queue_assert_scope(uuid,uuid)','EXECUTE')",
            [role],
          ),
          false,
        );
      }
      assert.equal(
        await scalar(
          "select provolatile from pg_proc where oid='mealdeck_private.food_review_queue_assert_scope(uuid,uuid)'::regprocedure",
        ),
        "v",
      );
      await db.exec("set role authenticated");
      try {
        await assert.rejects(() => db.exec(operation), /database_owner_required/);
      } finally {
        await db.exec("rollback; reset role");
      }
    },
  );

  let next = 90000;
  const product = async (name, options = {}) => {
    const item = id(++next);
    await db.query(
      "insert into public.menu_items(id,tenant_id,brand_id,category_id,name,price_pence,active,sku) values($1,$2,$3,$4,$5,500,$6,$7)",
      [
        item,
        f.tenantId,
        options.brand ?? template.brand_id,
        options.category ?? template.category_id,
        name,
        options.active ?? true,
        "synthetic-queue-" + next,
      ],
    );
    return item;
  };
  const draft = await product("Synthetic queue draft");
  const reviewed = await product("Synthetic 100%_ queue reviewed");
  const stale = await product("Synthetic queue stale");
  const empty = await product("Synthetic queue empty", { active: false });
  await save(draft, false);
  await save(reviewed);
  await save(stale);
  await db.query(
    "update public.menu_items set description='Changed synthetic detail' where id=$1",
    [stale],
  );
  await db.query("update public.menu_items set description='Legacy source changed' where id=$1", [
    template.id,
  ]);
  await db.query(
    "insert into public.menu_item_channel_rules(tenant_id,location_id,channel_key,menu_item_id,visible) values($1,$2,'mealdeck',$3,false)",
    [f.tenantId, f.locationId, reviewed],
  );
  const queue = (changes = {}, actor = f.owner, role = "authenticated") =>
    asActor(
      db,
      actor,
      () =>
        scalar("select public.mealdeck_ops_food_review_queue($1,$2,$3,$4,$5,$6::jsonb,$7)", [
          changes.tenant ?? f.tenantId,
          changes.location ?? f.locationId,
          Object.hasOwn(changes, "state") ? changes.state : "all",
          Object.hasOwn(changes, "search") ? changes.search : "",
          changes.brand ?? null,
          changes.cursor == null ? null : JSON.stringify(changes.cursor),
          Object.hasOwn(changes, "limit") ? changes.limit : 25,
        ]),
      role,
    );
  const countProducts = () =>
    scalar("select count(*)::int from public.menu_items where tenant_id=$1", [f.tenantId]);

  await check(
    "complete current counts distinguish empty, draft, captured stale, legacy stale and reviewed",
    async () => {
      const result = await queue({ search: "Synthetic queue" });
      assert.equal(result.counts.total, await countProducts());
      assert.equal(result.counts.draft, 1);
      assert.equal(result.counts.stale, 2);
      assert.equal(result.counts.reviewed, 1);
      assert.equal(result.counts.empty, result.counts.total - 4);
      assert.equal(result.matchingCount, 3);
      const states = Object.fromEntries(result.rows.map((row) => [row.itemId, row.state]));
      assert.equal(states[empty], "empty");
      assert.equal(states[draft], "draft");
      assert.equal(states[stale], "stale");
      const staleRows = (await queue({ state: "stale" })).rows;
      assert.deepEqual(staleRows.find((row) => row.itemId === stale).comparison.reasons, [
        "product_details",
      ]);
      assert.deepEqual(staleRows.find((row) => row.itemId === template.id).comparison.reasons, [
        "legacy_source_unknown",
      ]);
      const current = (await queue({ state: "reviewed" })).rows.find(
        (row) => row.itemId === reviewed,
      );
      assert.equal(current.productActive, true);
      assert.equal(current.kitchenVisible, false);
      assert.equal(current.hasKitchenRoute, false);
      assert.equal(current.comparison.changed, false);
      assert.equal(result.tenantId, f.tenantId);
      assert.equal(result.locationId, f.locationId);
      assert.equal(result.actorId, f.owner);
      assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
    },
  );

  await check(
    "literal search/brand filters and current kitchen settings never claim public publication",
    async () => {
      const exact = await queue({ search: "100%_", brand: template.brand_id });
      assert.equal(exact.matchingCount, 1);
      assert.equal(exact.rows[0].itemId, reviewed);
      assert.equal((await queue({ search: "100x_" })).matchingCount, 0);
      assert.equal((await queue({ search: "100%_", brand: id(99999) })).matchingCount, 0);
      assert.equal((await queue({ search: "SYNTHETIC QUEUE DRAFT" })).rows[0].itemId, draft);
      const text = JSON.stringify(await queue({ limit: 50 }));
      for (const forbidden of [
        "PRIVATE",
        "evidence",
        "document",
        "changedIngredientIds",
        "published",
        "recipeSource",
        "reviewedBy",
      ])
        assert.equal(text.includes(forbidden), false, forbidden + " must not appear in queue");
      const publicMenu = await asActor(
        db,
        null,
        () => scalar("select public.mealdeck_public_menu_with_food_information()"),
        "anon",
      );
      assert.equal(
        publicMenu.items.some((row) => row.sku === "synthetic-queue-" + 90002),
        false,
      );
    },
  );

  await check(
    "current verified Auth, local visibility, active kitchen and enrolled MFA govern every page",
    async () => {
      await assert.rejects(() => queue({}, f.customer), /forbidden/);
      await assert.rejects(() => queue({}, f.unverified), /forbidden/);
      await assert.rejects(() => queue({ tenant: id(99999) }), /forbidden/);
      await assert.rejects(() => queue({ location: id(99999) }), /forbidden/);
      for (const role of ["anon", "service_role"])
        await assert.rejects(() => queue({}, f.owner, role), /permission denied/);
      await db.query(
        "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,location_id,role) values($1,$2,$3,'viewer')",
        [f.otherCustomer, f.tenantId, f.locationId],
      );
      let local = await queue({ search: "Synthetic" }, f.otherCustomer);
      assert.equal(
        local.rows.some((row) => row.itemId === draft),
        false,
      );
      assert.equal(
        local.rows.some((row) => row.itemId === reviewed),
        true,
        "an explicit hidden kitchen rule still makes its product inspectable",
      );
      await db.query(
        "insert into public.menu_item_station_routes(tenant_id,location_id,item_id,station_id) values($1,$2,$3,$4)",
        [f.tenantId, f.locationId, draft, f.stationId],
      );
      local = await queue({ search: "Synthetic queue draft" }, f.otherCustomer);
      assert.equal(local.rows[0].itemId, draft);
      assert.equal(local.rows[0].hasKitchenRoute, true);
      await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1", [
        f.owner,
      ]);
      await assert.rejects(() => queue(), /forbidden/);
      await db.query("update auth.users set banned_until=null where id=$1", [f.owner]);
      await db.query("update public.tenant_locations set active=false where id=$1", [f.locationId]);
      await assert.rejects(() => queue(), /forbidden/);
      await db.query("update public.tenant_locations set active=true where id=$1", [f.locationId]);
      await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
        f.owner,
      ]);
      await assert.rejects(() => queue(), /mfa_required/);
      await db.query("select set_config('request.jwt.claim.aal','aal2',false)");
      assert.ok((await queue()).counts.total > 0);
      await db.query("select set_config('request.jwt.claim.aal','',false)");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
    },
  );

  await check(
    "cursor binding rejects another filter, actor, page size or malformed cursor",
    async () => {
      const first = await queue({ limit: 1 });
      assert.ok(first.nextCursor);
      const otherKitchen = id(89000);
      await db.query(
        "insert into public.tenant_locations(id,tenant_id,name,slug) values($1,$2,'Synthetic other kitchen','synthetic-other-queue-kitchen')",
        [otherKitchen, f.tenantId],
      );
      await assert.rejects(
        () => queue({ limit: 1, cursor: first.nextCursor, location: otherKitchen }),
        /cursor_mismatch/,
      );
      for (const change of [
        { state: "stale" },
        { search: "new" },
        { brand: template.brand_id },
        { limit: 2 },
      ])
        await assert.rejects(
          () => queue({ limit: 1, cursor: first.nextCursor, ...change }),
          /cursor_mismatch/,
        );
      await assert.rejects(
        () => queue({ limit: 1, cursor: first.nextCursor }, f.otherCustomer),
        /cursor_mismatch/,
      );
      for (const cursor of [
        [],
        {},
        { ...first.nextCursor, extra: true },
        { ...first.nextCursor, afterId: "not-a-uuid" },
        { ...first.nextCursor, queryKey: "f".repeat(32) },
      ])
        await assert.rejects(() => queue({ limit: 1, cursor }), /cursor_mismatch/);
      for (const change of [
        { state: "unknown" },
        { state: null },
        { search: "x".repeat(101) },
        { search: "\u202ehidden" },
        { search: "line\nbreak" },
        { limit: 0 },
        { limit: 51 },
        { limit: null },
      ])
        await assert.rejects(() => queue(change), /food_queue_invalid/);
    },
  );

  await check(
    "UUID pages cover more than the legacy 750-row menu cap without omissions or duplicate IDs",
    async () => {
      await db.query(
        `insert into public.menu_items(id,tenant_id,brand_id,category_id,name,price_pence,active,sku)
      select ('00000000-0000-4000-8000-'||lpad(to_hex(100000+n),12,'0'))::uuid,$1,$2,$3,
        'Synthetic queue bulk '||n,500,true,'synthetic-queue-bulk-'||n from generate_series(1,805) n`,
        [f.tenantId, template.brand_id, template.category_id],
      );
      const all = [];
      let cursor = null;
      do {
        const result = await queue({ search: "Synthetic queue bulk", limit: 50, cursor });
        assert.equal(result.matchingCount, 805);
        assert.equal(result.counts.total, await countProducts());
        assert.ok(result.rows.length <= 50);
        if (cursor) assert.ok(result.rows.every((row) => row.itemId > cursor.afterId));
        all.push(...result.rows.map((row) => row.itemId));
        cursor = result.nextCursor;
      } while (cursor);
      assert.equal(all.length, 805);
      assert.equal(new Set(all).size, 805);
      assert.deepEqual([...all].sort(), all);
      assert.ok((await queue({ search: "Synthetic queue bulk 805" })).rows.length > 0);
    },
  );

  await check(
    "subsequent pages report live counts and changed states rather than a frozen snapshot",
    async () => {
      const first = await queue({ search: "Synthetic queue bulk", limit: 50 });
      const afterFirst = id(100051);
      await save(afterFirst, false);
      const second = await queue({
        search: "Synthetic queue bulk",
        limit: 50,
        cursor: first.nextCursor,
      });
      assert.equal(second.queryKey, first.queryKey);
      assert.equal(second.counts.draft, first.counts.draft + 1);
      assert.equal(second.counts.empty, first.counts.empty - 1);
      assert.equal(second.rows.find((row) => row.itemId === afterFirst).state, "draft");
      assert.ok(Date.parse(second.checkedAt) >= Date.parse(first.checkedAt));
      const late = await queue({
        search: "Synthetic queue bulk",
        limit: 50,
        cursor: { afterId: id(999999), queryKey: first.queryKey },
      });
      assert.deepEqual(late.rows, []);
      assert.equal(late.nextCursor, null);
      assert.equal(late.matchingCount, 805);
    },
  );

  await check(
    "bounded brand choices disclose full scoped coverage and reads leave operational records untouched",
    async () => {
      await db.query(
        `insert into public.tenant_brands(id,tenant_id,name,slug)
      select ('00000000-0000-4000-8000-'||lpad(to_hex(110000+n),12,'0'))::uuid,$1,'Synthetic queue brand '||n,'synthetic-queue-brand-'||n from generate_series(1,102) n`,
        [f.tenantId],
      );
      await db.query(
        `insert into public.menu_categories(id,tenant_id,brand_id,name,slug)
      select ('00000000-0000-4000-8000-'||lpad(to_hex(120000+n),12,'0'))::uuid,$1,
      ('00000000-0000-4000-8000-'||lpad(to_hex(110000+n),12,'0'))::uuid,'Synthetic category','synthetic-category' from generate_series(1,102) n`,
        [f.tenantId],
      );
      await db.query(
        `insert into public.menu_items(id,tenant_id,brand_id,category_id,name,price_pence)
      select ('00000000-0000-4000-8000-'||lpad(to_hex(130000+n),12,'0'))::uuid,$1,
      ('00000000-0000-4000-8000-'||lpad(to_hex(110000+n),12,'0'))::uuid,
      ('00000000-0000-4000-8000-'||lpad(to_hex(120000+n),12,'0'))::uuid,'Synthetic brand item',500 from generate_series(1,102) n`,
        [f.tenantId],
      );
      const before =
        await scalar(`select jsonb_build_object('orders',(select count(*) from public.orders),
      'audit',(select count(*) from public.mealdeck_ops_audit_log),'reviews',(select count(*) from mealdeck_private.food_review_revisions),
      'stock',(select count(*) from public.mealdeck_ops_stock_movements),'expenses',(select count(*) from public.mealdeck_ops_expenses))`);
      const result = await queue();
      assert.equal(result.brandOptions.length, 100);
      assert.ok(result.brandCount > 100);
      assert.equal(result.brandsTruncated, true);
      const local = await queue({}, f.otherCustomer);
      assert.equal(
        local.brandOptions.some((brand) => brand.brandName.startsWith("Synthetic queue brand")),
        false,
      );
      assert.equal(local.brandsTruncated, false);
      const after =
        await scalar(`select jsonb_build_object('orders',(select count(*) from public.orders),
      'audit',(select count(*) from public.mealdeck_ops_audit_log),'reviews',(select count(*) from mealdeck_private.food_review_revisions),
      'stock',(select count(*) from public.mealdeck_ops_stock_movements),'expenses',(select count(*) from public.mealdeck_ops_expenses))`);
      assert.deepEqual(after, before);
    },
  );

  if (db.native) {
    const blockedRead = async (actor, revoke, expected) => {
      const locker = new pg.Client(db.config),
        reader = new pg.Client(db.config);
      await locker.connect();
      await reader.connect();
      let pending;
      try {
        // The visible-product query has already started before a summary waits
        // on its history relation, so this exercises an older visibility view.
        await locker.query(
          "begin; lock table mealdeck_private.food_review_revisions in access exclusive mode",
        );
        await reader.query("set role authenticated");
        await reader.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
        const pid = (await reader.query("select pg_backend_pid() as pid")).rows[0].pid;
        pending = reader
          .query("select public.mealdeck_ops_food_review_queue($1,$2)", [f.tenantId, f.locationId])
          .then(
            (value) => ({ value, error: null }),
            (error) => ({ value: null, error }),
          );
        let waiting = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          waiting = await scalar(
            "select exists(select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock')",
            [pid],
          );
          if (waiting) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(waiting, true, "read must actually wait for the fixture lock");
        await revoke();
        await locker.query("commit");
        const outcome = await pending;
        assert.equal(outcome.value, null);
        assert.match(outcome.error?.message ?? "", expected);
      } finally {
        await locker.query("rollback").catch(() => {});
        if (pending) await pending;
        await Promise.all([locker.end(), reader.end()]);
      }
    };
    await check("revoked authority while a read waits prevents any returned queue", async () => {
      const access = (
        await db.query(
          "select id,deny_permissions from public.mealdeck_ops_staff_access where tenant_id=$1 and user_id=$2",
          [f.tenantId, f.owner],
        )
      ).rows;
      try {
        await blockedRead(
          f.owner,
          () =>
            db.query(
              "update public.mealdeck_ops_staff_access set deny_permissions=array['menu.read'] where tenant_id=$1 and user_id=$2",
              [f.tenantId, f.owner],
            ),
          /food_queue_forbidden/,
        );
      } finally {
        for (const row of access)
          await db.query(
            "update public.mealdeck_ops_staff_access set deny_permissions=$2 where id=$1",
            [row.id, row.deny_permissions],
          );
      }
    });
    await check(
      "global-to-local downgrade while waiting cannot disclose earlier global rows or counts",
      async () => {
        const access = await scalar(
          "insert into public.mealdeck_ops_staff_access(user_id,tenant_id,role) values($1,$2,'viewer') returning id",
          [f.otherCustomer, f.tenantId],
        );
        try {
          await blockedRead(
            f.otherCustomer,
            () =>
              db.query("update public.mealdeck_ops_staff_access set enabled=false where id=$1", [
                access,
              ]),
            /food_queue_scope_changed/,
          );
          assert.equal(
            (await queue({ search: "Synthetic queue bulk" }, f.otherCustomer)).matchingCount,
            0,
          );
        } finally {
          await db.query("delete from public.mealdeck_ops_staff_access where id=$1", [access]);
        }
      },
    );
    await check(
      "a removed local route while waiting invalidates the complete visible scope",
      async () => {
        const selected = await product("Synthetic removed route during read");
        await db.query(
          "insert into public.menu_item_station_routes(tenant_id,location_id,item_id,station_id) values($1,$2,$3,$4)",
          [f.tenantId, f.locationId, selected, f.stationId],
        );
        await blockedRead(
          f.otherCustomer,
          () =>
            db.query(
              "delete from public.menu_item_station_routes where tenant_id=$1 and location_id=$2 and item_id=$3",
              [f.tenantId, f.locationId, selected],
            ),
          /food_queue_scope_changed/,
        );
        assert.equal(
          (await queue({ search: "Synthetic removed route during read" }, f.otherCustomer))
            .matchingCount,
          0,
        );
      },
    );
    await check(
      "a removed local channel rule while waiting invalidates the complete visible scope",
      async () => {
        const selected = await product("Synthetic removed channel during read");
        await db.query(
          "insert into public.menu_item_channel_rules(tenant_id,location_id,channel_key,menu_item_id,visible) values($1,$2,'mealdeck',$3,false)",
          [f.tenantId, f.locationId, selected],
        );
        await blockedRead(
          f.otherCustomer,
          () =>
            db.query(
              "delete from public.menu_item_channel_rules where tenant_id=$1 and location_id=$2 and menu_item_id=$3",
              [f.tenantId, f.locationId, selected],
            ),
          /food_queue_scope_changed/,
        );
        assert.equal(
          (await queue({ search: "Synthetic removed channel during read" }, f.otherCustomer))
            .matchingCount,
          0,
        );
      },
    );
  }
  console.log(
    `Food-review queue: ${checks} groups passed (${db.native ? "native PostgreSQL" : "PGlite; wait/revocation case requires --native"}).`,
  );
} finally {
  await db.close();
}

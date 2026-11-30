import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { createDatabase, asActor, id } from "./harness.mjs";
import { setupStripeCheckoutFixture } from "./stripe-checkout-fixture.mjs";
import {
  installSimpleMenuPublicationDependencies,
  createPublishedSimpleProduct,
  simplePublicationOperation,
} from "./simple-menu-publication-fixture.mjs";
import { simpleMenuPublicationConcurrency } from "./simple-menu-publication-concurrency.mjs";

const db = await createDatabase(process.argv.includes("--native"), { uuid_ossp });
const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0];
let checks = 0;
const check = async (label, action) => {
  try {
    await action();
    console.log(`PASS simple menu publication ${++checks}: ${label}`);
  } catch (error) {
    console.error(`FAIL simple menu publication: ${label}`, error.where ?? "");
    throw error;
  }
};
try {
  await db.exec('create schema extensions; create extension "uuid-ossp" with schema extensions');
  const f = await setupStripeCheckoutFixture(db);
  await installSimpleMenuPublicationDependencies(db);
  const p = await createPublishedSimpleProduct(db, f);
  const publicMenu = () =>
    asActor(
      db,
      null,
      () => scalar("select public.mealdeck_public_menu_with_publications()"),
      "anon",
    );
  const status = (requestId, close = false) =>
    p.call("select public.mealdeck_ops_menu_create_request($1,$2,$3,$4)", [
      f.tenantId,
      f.locationId,
      requestId,
      close,
    ]);
  const create = (requestId, document = p.document) =>
    p.call("select public.mealdeck_ops_menu_create_checked($1,$2,$3,$4::jsonb)", [
      f.tenantId,
      f.locationId,
      requestId,
      JSON.stringify(document),
    ]);
  const registry = (skus, actor = null, role = "service_role") =>
    asActor(
      db,
      actor,
      () =>
        scalar("select public.mealdeck_checkout_simple_products($1,$2,$3::text[])", [
          f.tenantId,
          f.locationId,
          skus,
        ]),
      role,
    );
  await check(
    "checked draft, route, food review and explicit publication return an independent public identity",
    async () => {
      const context = await p.context();
      assert.equal(context.classification, "simple");
      assert.equal(context.publication.eligible, true);
      assert.notEqual(p.sku, "md-simple-" + p.itemId);
      assert.equal(context.preview.pricePence, 450);
      assert.deepEqual(context.blockers, []);
      const menu = await asActor(
        db,
        null,
        () => scalar("select public.mealdeck_public_menu_with_publications()"),
        "anon",
      );
      assert.equal(menu.items.filter((entry) => entry.sku === p.sku).length, 1);
      assert.equal(JSON.stringify(menu).includes("PRIVATE synthetic evidence"), false);
      assert.equal(JSON.stringify(menu).includes(p.itemId), false);
      const quote = await f.quote({ lines: [p.line] });
      assert.ok(quote.quoteId);
    },
  );
  await check(
    "verified global authority, enrolled MFA, independent scope and private ACLs are enforced",
    async () => {
      for (const actor of [f.customer, f.unverified]) {
        await assert.rejects(
          asActor(db, actor, () =>
            scalar("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
              f.tenantId,
              f.locationId,
              p.itemId,
            ]),
          ),
          /forbidden/,
        );
        await assert.rejects(
          asActor(db, actor, () =>
            scalar("select public.mealdeck_ops_menu_create_checked($1,$2,$3,$4::jsonb)", [
              f.tenantId,
              f.locationId,
              id(99510),
              JSON.stringify(p.document),
            ]),
          ),
          /forbidden/,
        );
      }
      await db.query(
        "insert into public.mealdeck_ops_staff_access(tenant_id,location_id,user_id,role) values($1,$2,$3,'menu')",
        [f.tenantId, f.locationId, f.otherCustomer],
      );
      await asActor(db, f.otherCustomer, () =>
        scalar("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
          f.tenantId,
          f.locationId,
          p.itemId,
        ]),
      );
      await assert.rejects(
        asActor(db, f.otherCustomer, () =>
          scalar("select public.mealdeck_ops_menu_create_checked($1,$2,$3,$4::jsonb)", [
            f.tenantId,
            f.locationId,
            id(99510),
            JSON.stringify(p.document),
          ]),
        ),
        /forbidden/,
      );
      await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
        f.owner,
      ]);
      await assert.rejects(p.context(), /mfa_required/);
      await db.query("select set_config('request.jwt.claims','{\"aal\":\"aal2\"}',false)");
      assert.equal((await p.context()).publication.member, true);
      await db.query("select set_config('request.jwt.claims','{}',false)");
      await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      for (const signature of [
        "public.mealdeck_ops_create_menu_item(uuid,uuid,uuid,text,text,integer)",
        "public.mealdeck_ops_set_menu_visibility(uuid,uuid,uuid,boolean)",
        "public.mealdeck_ops_set_station_route(uuid,uuid,uuid,uuid,boolean)",
        "public.mealdeck_ops_update_menu_item(uuid,uuid,text,text,integer,boolean)",
      ])
        for (const role of ["anon", "authenticated", "service_role"])
          assert.equal(
            await scalar("select has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
            false,
          );
      await assert.rejects(registry([p.sku], f.owner, "authenticated"), /permission denied/);
      await assert.rejects(
        asActor(db, f.owner, () => scalar("select * from mealdeck_private.menu_simple_identities")),
        /permission denied/,
      );
      await assert.rejects(
        p.call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
          f.tenantId,
          id(99511),
          p.itemId,
        ]),
        /forbidden/,
      );
    },
  );
  await check(
    "kitchen-scoped menu writers retain availability and routes without global publication authority",
    async () => {
      const local = (sql, args) => asActor(db, f.otherCustomer, () => scalar(sql, args));
      let before = await p.context();
      const hidden = await local(
        "select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,false)",
        [f.tenantId, f.locationId, p.itemId, before.basis],
      );
      assert.equal(hidden.item.visible, false);
      before = await local("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,true)", [
        f.tenantId,
        f.locationId,
        p.itemId,
        hidden.basis,
      ]);
      assert.equal(before.item.visible, true);
      const routed = await local(
        "select public.mealdeck_ops_menu_route_checked($1,$2,$3,$4,$5,true)",
        [
          f.tenantId,
          f.locationId,
          p.itemId,
          before.basis,
          before.stations.find((row) => row.active).stationId,
        ],
      );
      assert.ok(routed.stations.some((row) => row.routed));
      await assert.rejects(
        local("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,false)", [
          f.tenantId,
          id(99800),
          p.itemId,
          routed.basis,
        ]),
        /forbidden/,
      );
      await assert.rejects(
        local("select public.mealdeck_ops_menu_publication_change($1,$2,$3,$4,$5,'withdraw')", [
          f.tenantId,
          f.locationId,
          p.itemId,
          routed.publication.revision,
          routed.basis,
        ]),
        /forbidden/,
      );
    },
  );
  await check(
    "durable creation records one exact draft; status and close cannot duplicate or erase it",
    async () => {
      const replay = await create(p.requestId);
      assert.deepEqual(replay, p.created);
      assert.deepEqual(await status(p.requestId), replay);
      assert.deepEqual(await status(p.requestId, true), replay);
      await assert.rejects(
        create(p.requestId, { ...p.document, name: "Another draft" }),
        /create_conflict/,
      );
      assert.equal((await status(id(99512))).status, "unrecorded");
      assert.equal((await status(id(99512), true)).status, "closed");
      await assert.rejects(create(id(99512)), /create_closed/);
      for (const document of [
        { ...p.document, pricePence: -1 },
        { ...p.document, brandId: "bad" },
        { ...p.document, hidden: true },
        { ...p.document, pricePence: 1.25 },
        { ...p.document, name: " " },
      ])
        await assert.rejects(create(id(99513), document), /invalid_create/);
      assert.equal((await status(id(99513))).status, "unrecorded");
      const draft = await create(id(99514));
      const detail = await p.call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
        f.tenantId,
        f.locationId,
        draft.receipt.itemId,
      ]);
      assert.equal(detail.classification, "internal");
      assert.equal(detail.publication.member, false);
      assert.equal(detail.publication.sku, null);
      assert.equal(detail.item.active, false);
      assert.equal(detail.item.visible, false);
      assert.equal(detail.blockers.includes("identity_not_prepared"), false);
      assert.equal(
        await scalar("select sku from public.menu_items where id=$1", [draft.receipt.itemId]),
        null,
      );
      await assert.rejects(
        p.call("select public.mealdeck_ops_menu_publication_change($1,$2,$3,0,$4,'publish')", [
          f.tenantId,
          f.locationId,
          draft.receipt.itemId,
          detail.basis,
        ]),
        /not_ready/,
      );
    },
  );
  await check(
    "old drafts require explicit identity preparation and existing source SKUs cannot be adopted",
    async () => {
      const itemId = await scalar(
        "insert into public.menu_items(tenant_id,brand_id,category_id,name,price_pence,active) values($1,$2,$3,'Synthetic old draft',100,false) returning id",
        [f.tenantId, p.document.brandId, p.document.categoryId],
      );
      const context = () =>
        p.call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
          f.tenantId,
          f.locationId,
          itemId,
        ]);
      const before = await context();
      assert.ok(before.blockers.includes("identity_not_prepared"));
      const prepared = await p.call(
        "select public.mealdeck_ops_menu_prepare_publication($1,$2,$3,$4)",
        [f.tenantId, f.locationId, itemId, before.basis],
      );
      assert.equal(prepared.publication.member, false);
      assert.equal(prepared.blockers.includes("identity_not_prepared"), false);
      assert.notEqual(
        await scalar("select sku from mealdeck_private.menu_simple_identities where item_id=$1", [
          itemId,
        ]),
        "md-simple-" + itemId,
      );
      const source = await scalar(
        "select id from public.menu_items where tenant_id=$1 and sku=$2",
        [f.tenantId, f.ace.id],
      );
      const legacy = await p.call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
        f.tenantId,
        f.locationId,
        source,
      ]);
      assert.equal(legacy.classification, "legacy");
      await assert.rejects(
        p.call("select public.mealdeck_ops_menu_prepare_publication($1,$2,$3,$4)", [
          f.tenantId,
          f.locationId,
          source,
          legacy.basis,
        ]),
        /invalid_target/,
      );
      await assert.rejects(
        db.query("update public.menu_items set sku=$1 where id=$2", [
          "md-simple-" + id(99515),
          itemId,
        ]),
        /identity_immutable/,
      );
      await assert.rejects(
        db.query("update public.menu_items set sku=null where id=$1", [p.itemId]),
        /identity_immutable/,
      );
    },
  );
  await check(
    "preview binds prices, food, route and visibility; stale actions cannot overwrite current state",
    async () => {
      const before = await p.context();
      await db.query("update public.menu_items set price_pence=499 where id=$1", [p.itemId]);
      await assert.rejects(p.change(before, "withdraw"), /publication_conflict/);
      const priced = await p.context();
      assert.equal(priced.publication.eligible, true);
      assert.equal(priced.preview.pricePence, 499);
      await assert.rejects(
        p.call("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,false)", [
          f.tenantId,
          f.locationId,
          p.itemId,
          before.basis,
        ]),
        /publication_conflict/,
      );
      const hidden = await p.call(
        "select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,false)",
        [f.tenantId, f.locationId, p.itemId, priced.basis],
      );
      assert.equal(hidden.publication.member, true);
      assert.equal(hidden.publication.eligible, false);
      await assert.rejects(f.quote({ lines: [p.line] }), /item_unavailable/);
      await p.call("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,true)", [
        f.tenantId,
        f.locationId,
        p.itemId,
        hidden.basis,
      ]);
      const current = await p.context();
      await assert.rejects(
        p.call("select public.mealdeck_ops_menu_route_checked($1,$2,$3,$4,$5,false)", [
          f.tenantId,
          f.locationId,
          p.itemId,
          current.basis,
          current.stations.find((row) => row.routed).stationId,
        ]),
        /station_route_required/,
      );
      await db.query("update public.menu_items set name=name||' changed' where id=$1", [p.itemId]);
      const stale = await p.context();
      assert.equal(stale.publication.member, true);
      assert.equal(stale.food.status, "needs_review");
      assert.equal(
        (await publicMenu()).items.some((row) => row.sku === p.sku),
        false,
      );
      await assert.rejects(registry([p.sku]), /item_unavailable/);
      await p.review();
      assert.equal((await p.context()).publication.eligible, true);
    },
  );
  await check(
    "structural changes suspend eligibility without losing membership or immutable history",
    async () => {
      const group = await scalar(
        "select id from public.modifier_groups where tenant_id=$1 order by id limit 1",
        [f.tenantId],
      );
      await db.query(
        "insert into public.menu_item_modifier_groups(tenant_id,item_id,group_id) values($1,$2,$3)",
        [f.tenantId, p.itemId, group],
      );
      assert.ok((await p.context()).blockers.includes("modifier_links"));
      await assert.rejects(f.quote({ lines: [p.line] }), /item_unavailable/);
      await db.query(
        "delete from public.menu_item_modifier_groups where tenant_id=$1 and item_id=$2 and group_id=$3",
        [f.tenantId, p.itemId, group],
      );
      const category = await scalar(
        "select id from public.menu_categories where tenant_id=$1 and brand_id=$2 and id<>$3 order by id limit 1",
        [f.tenantId, p.document.brandId, p.document.categoryId],
      );
      await db.query("update public.menu_items set category_id=$1 where id=$2", [
        category,
        p.itemId,
      ]);
      assert.ok((await p.context()).blockers.includes("structural_change"));
      await assert.rejects(f.quote({ lines: [p.line] }), /item_unavailable/);
      await db.query("update public.menu_items set category_id=$1 where id=$2", [
        p.document.categoryId,
        p.itemId,
      ]);
      assert.equal((await p.context()).publication.eligible, true);
    },
  );
  await check(
    "reserved products cannot bypass membership or act as modifiers, child extras or cross replacements",
    async () => {
      const registered = await registry([p.sku]);
      assert.deepEqual(Object.keys(registered).sort(), [
        "locationId",
        "products",
        "tenantId",
        "version",
      ]);
      assert.deepEqual(registered.products, [
        { sku: p.sku, brandId: "loadd", sectionId: "sides", revision: 1 },
      ]);
      for (const skus of [[p.sku, p.sku], ["md-simple-invalid"], [], ["md-simple-" + id(99599)]])
        await assert.rejects(registry(skus), /registry_invalid|item_unavailable/);
      for (const line of [
        { ...p.line, modifiers: [{ kind: "source", optionId: id(1), groupId: id(2) }] },
        { ...p.line, parentLineId: "line-2" },
        { ...p.line, attachment: "Replacement side" },
        {
          ...f.line,
          modifiers: [{ kind: "cross", targetSku: p.sku, optionId: id(1), groupId: id(2) }],
        },
      ])
        await assert.rejects(
          scalar("select mealdeck_private.price_checkout_lines($1,$2,$3::jsonb)", [
            f.tenantId,
            f.locationId,
            JSON.stringify([line]),
          ]),
          /invalid_selection|invalid_modifier/,
        );
      const before = await p.context();
      const withdrawal = await p.change(before, "withdraw");
      assert.equal(withdrawal.revision, 2);
      await assert.rejects(f.quote({ lines: [p.line] }), /item_unavailable/);
      await assert.rejects(registry([p.sku]), /item_unavailable/);
      assert.equal(
        (await publicMenu()).items.some((row) => row.sku === p.sku),
        false,
      );
      assert.deepEqual(await p.change(before, "withdraw"), withdrawal);
      await p.change(await p.context());
      assert.deepEqual(
        await p.change(before, "withdraw"),
        withdrawal,
        "receipt replay never withdraws a newer publication",
      );
      assert.equal((await p.context()).publication.member, true);
    },
  );
  await check(
    "publication history is immutable, paged and exact; failures append neither membership nor audit",
    async () => {
      const history = (before = null, limit = 2) =>
        p.call("select public.mealdeck_ops_menu_publication_history($1,$2,$3,$4,$5)", [
          f.tenantId,
          f.locationId,
          p.itemId,
          before,
          limit,
        ]);
      const page = await history();
      assert.equal(page.historyCount, 3);
      assert.deepEqual(
        page.entries.map((entry) => entry.revision),
        [3, 2],
      );
      assert.equal(page.nextBeforeRevision, 2);
      const second = await history(2);
      assert.deepEqual(
        second.entries.map((entry) => entry.revision),
        [1],
      );
      assert.equal(second.entries[0].preview.name, p.document.name);
      assert.equal(second.historyTruncated, false);
      await assert.rejects(history(999), /history_invalid/);
      await assert.rejects(history(null, 51), /history_invalid/);
      await assert.rejects(
        db.query("delete from mealdeck_private.menu_publication_history where item_id=$1", [
          p.itemId,
        ]),
        /history_immutable/,
      );
      await db.exec(
        "create function mealdeck_private.fixture_publication_append_fail() returns trigger language plpgsql as $$begin raise exception 'synthetic_append_failure'; end$$; create trigger fixture_publication_append_fail before insert on mealdeck_private.menu_publication_history for each row execute function mealdeck_private.fixture_publication_append_fail()",
      );
      const before = await p.context();
      await assert.rejects(p.change(before, "withdraw"), /synthetic_append_failure/);
      assert.deepEqual(await p.context(), before);
      assert.equal((await history()).historyCount, 3);
      await db.exec(
        "drop trigger fixture_publication_append_fail on mealdeck_private.menu_publication_history; drop function mealdeck_private.fixture_publication_append_fail()",
      );
    },
  );
  await check(
    "prepared purchases retain frozen amounts and original recovery after withdrawal",
    async () => {
      const quote = await f.quote({ lines: [p.line] });
      const prepared = await f.prepare(quote.quoteId, { attemptId: id(99600) });
      const before = await scalar(
        "select jsonb_agg(to_jsonb(i) order by i.id) from public.order_items i where order_id=$1",
        [prepared.orderId],
      );
      await p.change(await p.context(), "withdraw");
      const replay = await f.prepare(quote.quoteId, { attemptId: id(99600) });
      assert.equal(replay.orderId, prepared.orderId);
      assert.deepEqual(
        await scalar(
          "select jsonb_agg(to_jsonb(i) order by i.id) from public.order_items i where order_id=$1",
          [prepared.orderId],
        ),
        before,
      );
      await p.change(await p.context());
    },
  );
  await check(
    "durable closure ends stale uncertainty, rejects delayed copies and enables a fresh preview",
    async () => {
      const close = (before, action = "withdraw") =>
        p.call("select public.mealdeck_ops_menu_publication_close($1,$2,$3,$4,$5,$6)", [
          f.tenantId,
          f.locationId,
          p.itemId,
          before.publication.revision,
          before.basis,
          action,
        ]);
      const before = await p.context();
      await db.query("update public.menu_items set price_pence=price_pence+1 where id=$1", [
        p.itemId,
      ]);
      await assert.rejects(p.change(before, "withdraw"), /publication_conflict/);
      const closed = await close(before);
      assert.equal(closed.status, "closed");
      assert.equal(closed.receipt, null);
      assert.ok(closed.closedAt);
      assert.equal(closed.actorId, f.owner);
      assert.deepEqual(await close(before), closed);
      await db.query("update public.menu_items set price_pence=$1 where id=$2", [
        before.item.price_pence,
        p.itemId,
      ]);
      const current = await p.context();
      assert.equal(current.publication.revision, before.publication.revision);
      assert.equal(current.publication.member, true);
      assert.notEqual(
        current.basis,
        before.basis,
        "the closure generation cannot revert with visible source values",
      );
      assert.deepEqual(current.preview, before.preview);
      await assert.rejects(p.change(before, "withdraw"), /request_closed/);
      const receipt = await p.change(current, "withdraw");
      await p.change(await p.context());
      const beforeRecovery = await p.context();
      const recorded = await close(current);
      assert.equal(recorded.status, "recorded");
      assert.deepEqual(recorded.receipt, receipt);
      assert.equal(recorded.closedAt, null);
      assert.deepEqual(
        await p.context(),
        beforeRecovery,
        "receipt recovery never closes or changes a later publication",
      );
      assert.deepEqual(await close(before), closed);
      await assert.rejects(
        db.query("delete from mealdeck_private.menu_publication_closed_attempts where item_id=$1", [
          p.itemId,
        ]),
        /history_immutable/,
      );
    },
  );
  await check(
    "an explicit hundred-member limit counts temporarily ineligible members without truncation",
    async () => {
      const seeded = await scalar(
        `with created as (
      insert into public.menu_items(tenant_id,brand_id,category_id,name,price_pence,active)
      select $1,$2,$3,'Synthetic capacity fixture',1,false from generate_series(1,99) returning id,tenant_id,brand_id,category_id
    ), identities as (
      insert into mealdeck_private.menu_simple_identities(tenant_id,item_id,sku,brand_id,category_id,brand_slug,section_slug,created_by)
      select tenant_id,id,'md-simple-'||gen_random_uuid(),brand_id,category_id,'loadd','sides',$4 from created returning item_id,tenant_id
    ), memberships as (
      insert into mealdeck_private.menu_publications(tenant_id,location_id,item_id,revision,member,updated_by,updated_at)
      select tenant_id,$5,item_id,1,true,$4,clock_timestamp() from identities returning item_id
    ) select jsonb_agg(item_id) from memberships`,
        [f.tenantId, p.document.brandId, p.document.categoryId, f.owner, f.locationId],
      );
      assert.equal((await p.context()).activePublicationCount, 100);
      const draft = await create(id(99601));
      const ctx = await p.call("select public.mealdeck_ops_menu_publication_context($1,$2,$3)", [
        f.tenantId,
        f.locationId,
        draft.receipt.itemId,
      ]);
      assert.ok(ctx.blockers.includes("publication_limit"));
      assert.equal(
        (await publicMenu()).items.filter((row) => row.publication?.kind === "simple").length,
        1,
      );
      await db.query(
        "update mealdeck_private.menu_publications set member=false where item_id=any($1::uuid[])",
        [seeded],
      );
    },
  );
  await check(
    "the preserved pricing chain still binds included drinks to their exact stock identities",
    async () => {
      const option = f.mkOption(
        "skorch-burgers-included-meal-drink",
        "skorch-burgers-included-meal-drink-coke",
      );
      const sourceLine = { ...f.line, modifiers: [option] };
      await f.quote({ lines: [sourceLine] });
      const target = await scalar(
        "select target_sku from mealdeck_private.included_drink_stock_bindings($1) where option_id=$2",
        [f.tenantId, option.optionId],
      );
      await db.query(
        "update public.menu_item_channel_rules set visible=false where tenant_id=$1 and location_id=$2 and menu_item_id=(select id from public.menu_items where tenant_id=$1 and sku=$3) and channel_key='mealdeck'",
        [f.tenantId, f.locationId, target],
      );
      await assert.rejects(f.quote({ lines: [sourceLine] }), /modifier_unavailable/);
      await db.query(
        "update public.menu_item_channel_rules set visible=true where tenant_id=$1 and location_id=$2 and menu_item_id=(select id from public.menu_items where tenant_id=$1 and sku=$3) and channel_key='mealdeck'",
        [f.tenantId, f.locationId, target],
      );
      await f.quote({ lines: [sourceLine, { ...p.line, lineId: "line-2" }] });
    },
  );
  await check(
    "disabled prerequisite source guards are refused without partial installation",
    async () => {
      await db.exec(
        "alter table public.mealdeck_ops_ingredients disable trigger mealdeck_ingredient_canonical_guard",
      );
      try {
        await assert.rejects(
          db.exec(await readFile(simplePublicationOperation, "utf8")),
          /source_guards_required/,
        );
      } finally {
        await db.exec("rollback");
        await db.exec(
          "alter table public.mealdeck_ops_ingredients enable trigger mealdeck_ingredient_canonical_guard",
        );
      }
      assert.equal((await p.context()).publication.member, true);
    },
  );
  await check(
    "idempotent install preserves exact prior pricing and current validator OID",
    async () => {
      const before = await scalar(
        "select jsonb_build_object('oid',oid,'body',md5(prosrc)) from pg_proc where oid='mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)'::regprocedure",
      );
      const preserved = await scalar(
        "select pg_get_functiondef('mealdeck_private.price_checkout_lines_before_simple_publication(uuid,uuid,jsonb)'::regprocedure)",
      );
      await db.exec(await readFile(simplePublicationOperation, "utf8"));
      assert.deepEqual(
        await scalar(
          "select jsonb_build_object('oid',oid,'body',md5(prosrc)) from pg_proc where oid='mealdeck_private.price_checkout_lines(uuid,uuid,jsonb)'::regprocedure",
        ),
        before,
      );
      assert.equal(
        await scalar(
          "select pg_get_functiondef('mealdeck_private.price_checkout_lines_before_simple_publication(uuid,uuid,jsonb)'::regprocedure)",
        ),
        preserved,
      );
    },
  );
  if (process.argv.includes("--native")) await simpleMenuPublicationConcurrency(db, f, p, check);
  console.log(`PASS ${checks} simple menu publication SQL checks`);
} finally {
  await db.close();
}

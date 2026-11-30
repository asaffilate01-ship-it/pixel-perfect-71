import assert from "node:assert/strict";
import pg from "pg";
import { id } from "./harness.mjs";
import { createPublishedSimpleProduct } from "./simple-menu-publication-fixture.mjs";

/** Native PostgreSQL only: every race observes actual lock blocking before release. */
export async function simpleMenuPublicationConcurrency(db, f, p, check) {
  const settle = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const rejected = (result, pattern) => {
    assert.equal(result.ok, false);
    assert.match(result.error.message, pattern);
  };
  const clients = async () => {
    const first = new pg.Client({ ...db.config, application_name: "mealdeck_publication_first" });
    const second = new pg.Client({ ...db.config, application_name: "mealdeck_publication_second" });
    await Promise.all([first.connect(), second.connect()]);
    const firstPid = (await first.query("select pg_backend_pid() pid")).rows[0].pid;
    const secondPid = (await second.query("select pg_backend_pid() pid")).rows[0].pid;
    const begin = async (client, authenticated = true, actor = f.owner) => {
      await client.query("begin");
      if (authenticated) {
        await client.query("set local role authenticated");
        await client.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
        await client.query("select set_config('request.jwt.claims','{}',true)");
      }
    };
    const blocked = async () => {
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        if (
          (
            await db.query("select $2::int=any(pg_blocking_pids($1)) blocked", [
              secondPid,
              firstPid,
            ])
          ).rows[0].blocked
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail("The contender must wait on the real request/product/publication/source lock");
    };
    const close = async () => {
      await Promise.allSettled([first.query("rollback"), second.query("rollback")]);
      await Promise.allSettled([first.end(), second.end()]);
    };
    return { first, second, begin, blocked, close };
  };
  const changeSql = "select public.mealdeck_ops_menu_publication_change($1,$2,$3,$4,$5,$6) result";
  const closeSql = "select public.mealdeck_ops_menu_publication_close($1,$2,$3,$4,$5,$6) result";
  const changeArgs = (context, action = "withdraw") => [
    f.tenantId,
    f.locationId,
    p.itemId,
    context.publication.revision,
    context.basis,
    action,
  ];
  const priceSql = "select mealdeck_private.price_checkout_lines($1,$2,$3::jsonb) result";
  const priceArgs = [f.tenantId, f.locationId, JSON.stringify([p.line])];
  const ensurePublished = async () => {
    await p.review();
    const context = await p.context();
    if (!context.publication.member) await p.change(context);
  };
  const createSql = "select public.mealdeck_ops_menu_create_checked($1,$2,$3,$4::jsonb) result";

  await check(
    "native: simultaneous exact draft retries create one canonical product and one durable receipt",
    async () => {
      const c = await clients();
      const args = [f.tenantId, f.locationId, id(99701), JSON.stringify(p.document)];
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        const first = (await c.first.query(createSql, args)).rows[0].result;
        const waiting = settle(c.second.query(createSql, args));
        await c.blocked();
        await c.first.query("commit");
        const result = await waiting;
        assert.equal(result.ok, true);
        assert.deepEqual(result.value.rows[0].result, first);
        await c.second.query("commit");
        assert.equal(
          (
            await db.query(
              "select count(*)::integer count from public.mealdeck_ops_audit_log where entity_id=$1 and action='menu.create.checked'",
              [first.receipt.itemId],
            )
          ).rows[0].count,
          1,
        );
      } finally {
        await c.close();
      }
    },
  );
  await check(
    "native: explicit creation closure wins a late create without an orphan product",
    async () => {
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query("select public.mealdeck_ops_menu_create_request($1,$2,$3,true)", [
          f.tenantId,
          f.locationId,
          id(99702),
        ]);
        const waiting = settle(
          c.second.query(createSql, [
            f.tenantId,
            f.locationId,
            id(99702),
            JSON.stringify(p.document),
          ]),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /create_closed/);
      } finally {
        await c.close();
      }
    },
  );
  await check(
    "native: concurrent identical publication retries append one history revision",
    async () => {
      await ensurePublished();
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        const receipt = (await c.first.query(changeSql, changeArgs(before))).rows[0].result;
        const waiting = settle(c.second.query(changeSql, changeArgs(before)));
        await c.blocked();
        await c.first.query("commit");
        const result = await waiting;
        assert.equal(result.ok, true);
        assert.deepEqual(result.value.rows[0].result, receipt);
        await c.second.query("commit");
        assert.equal((await p.context()).publication.revision, before.publication.revision + 1);
      } finally {
        await c.close();
      }
    },
  );
  await check(
    "native: source changes committed while publish waits invalidate the reviewed preview",
    async () => {
      const ingredient = id(99703);
      await db.query(
        "insert into public.mealdeck_ops_ingredients(id,tenant_id,name,base_unit) values($1,$2,'Synthetic publication source','g')",
        [ingredient, f.tenantId],
      );
      const recipe = (
        await db.query(
          "insert into public.mealdeck_ops_recipes(tenant_id,menu_item_id,yield_units,prep_minutes,instructions,updated_by) values($1,$2,1,1,'Synthetic method',$3) returning id",
          [f.tenantId, p.itemId, f.owner],
        )
      ).rows[0].id;
      await db.query(
        "insert into public.mealdeck_ops_recipe_lines(tenant_id,recipe_id,ingredient_id,quantity,waste_pct) values($1,$2,$3,10,0)",
        [f.tenantId, recipe, ingredient],
      );
      await p.review();
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query(
          "update public.mealdeck_ops_ingredients set name='Synthetic changed source' where id=$1",
          [ingredient],
        );
        const waiting = settle(c.second.query(changeSql, changeArgs(before, "publish")));
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /publication_conflict/);
        assert.equal((await p.context()).publication.revision, before.publication.revision);
        assert.equal((await p.context()).food.status, "needs_review");
      } finally {
        await c.close();
      }
    },
  );
  for (const target of ["product", "ingredient"])
    await check(
      `native: authority revoked during the ${target} wait prevents publication mutation`,
      async () => {
        await ensurePublished();
        const before = await p.context();
        const c = await clients();
        try {
          await c.begin(c.first, false);
          await c.begin(c.second);
          await c.first.query(
            target === "product"
              ? "select id from public.menu_items where id=$1 for update"
              : "select id from public.mealdeck_ops_ingredients where id=$1 for update",
            [target === "product" ? p.itemId : id(99703)],
          );
          const waiting = settle(c.second.query(changeSql, changeArgs(before)));
          await c.blocked();
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where tenant_id=$1 and user_id=$2",
            [f.tenantId, f.owner],
          );
          await c.first.query("commit");
          rejected(await waiting, /forbidden/);
          const actual = (
            await db.query(
              "select revision::integer revision from mealdeck_private.menu_publications where item_id=$1 and location_id=$2",
              [p.itemId, f.locationId],
            )
          ).rows[0].revision;
          assert.equal(actual, before.publication.revision);
        } finally {
          await c.close();
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=true where tenant_id=$1 and user_id=$2",
            [f.tenantId, f.owner],
          );
        }
      },
    );
  await check(
    "native: enrolling MFA during a product wait cannot use the old assurance snapshot",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query("select id from public.menu_items where id=$1 for update", [p.itemId]);
        const waiting = settle(c.second.query(changeSql, changeArgs(before)));
        await c.blocked();
        await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
          f.owner,
        ]);
        await c.first.query("commit");
        rejected(await waiting, /mfa_required/);
      } finally {
        await c.close();
        await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      }
    },
  );
  await check(
    "native: committed withdrawal wins against new canonical pricing waiting for the product",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second, false);
        await c.first.query(changeSql, changeArgs(before));
        const waiting = settle(c.second.query(priceSql, priceArgs));
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /item_unavailable/);
      } finally {
        await c.close();
      }
    },
  );
  await check(
    "native: canonical pricing holds membership and sources until its transaction finishes",
    async () => {
      await ensurePublished();
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        const price = (await c.first.query(priceSql, priceArgs)).rows[0].result;
        assert.equal(price.lines[0].sku, p.sku);
        const waiting = settle(c.second.query(changeSql, changeArgs(before)));
        await c.blocked();
        await c.first.query("commit");
        assert.equal((await waiting).ok, true);
        await c.second.query("commit");
        assert.equal((await p.context()).publication.member, false);
      } finally {
        await c.close();
      }
    },
  );
  await ensurePublished();
  await check(
    "native: a revoked local kitchen writer cannot change availability after waiting",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second, true, f.otherCustomer);
        await c.first.query("select id from public.menu_items where id=$1 for update", [p.itemId]);
        const waiting = settle(
          c.second.query("select public.mealdeck_ops_menu_visibility_checked($1,$2,$3,$4,false)", [
            f.tenantId,
            f.locationId,
            p.itemId,
            before.basis,
          ]),
        );
        await c.blocked();
        await db.query(
          "update public.mealdeck_ops_staff_access set deny_permissions=array['menu.write'] where tenant_id=$1 and location_id=$2 and user_id=$3",
          [f.tenantId, f.locationId, f.otherCustomer],
        );
        await c.first.query("commit");
        rejected(await waiting, /forbidden/);
        assert.equal((await p.context()).item.visible, true);
      } finally {
        await c.close();
        await db.query(
          "update public.mealdeck_ops_staff_access set deny_permissions='{}' where tenant_id=$1 and location_id=$2 and user_id=$3",
          [f.tenantId, f.locationId, f.otherCustomer],
        );
      }
    },
  );
  await check(
    "native: closure committed first permanently refuses the delayed original action",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        const closed = (await c.first.query(closeSql, changeArgs(before))).rows[0].result;
        assert.equal(closed.status, "closed");
        const waiting = settle(c.second.query(changeSql, changeArgs(before)));
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /request_closed/);
        assert.equal((await p.context()).publication.revision, before.publication.revision);
        assert.equal((await p.context()).publication.member, true);
      } finally {
        await c.close();
      }
    },
  );
  await check(
    "native: an original publication committed first wins against closure with its exact receipt",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        const receipt = (await c.first.query(changeSql, changeArgs(before))).rows[0].result;
        const waiting = settle(c.second.query(closeSql, changeArgs(before)));
        await c.blocked();
        await c.first.query("commit");
        const result = await waiting;
        assert.equal(result.ok, true);
        assert.equal(result.value.rows[0].result.status, "recorded");
        assert.deepEqual(result.value.rows[0].result.receipt, receipt);
        await c.second.query("commit");
        assert.equal((await p.context()).publication.member, false);
      } finally {
        await c.close();
      }
      await ensurePublished();
    },
  );
  await check(
    "native: closure rechecks current authority after waiting on the original product",
    async () => {
      const before = await p.context();
      const c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query("select id from public.menu_items where id=$1 for update", [p.itemId]);
        const waiting = settle(c.second.query(closeSql, changeArgs(before)));
        await c.blocked();
        await db.query(
          "update public.mealdeck_ops_staff_access set enabled=false where tenant_id=$1 and user_id=$2",
          [f.tenantId, f.owner],
        );
        await c.first.query("commit");
        rejected(await waiting, /forbidden/);
      } finally {
        await c.close();
        await db.query(
          "update public.mealdeck_ops_staff_access set enabled=true where tenant_id=$1 and user_id=$2",
          [f.tenantId, f.owner],
        );
      }
      assert.equal((await p.context()).basis, before.basis);
    },
  );
  await check(
    "native: two distinct products competing for the last membership slot cannot exceed one hundred",
    async () => {
      const a = await createPublishedSimpleProduct(db, f, {
        name: "Synthetic capacity contender A",
      });
      const b = await createPublishedSimpleProduct(db, f, {
        name: "Synthetic capacity contender B",
      });
      await a.change(await a.context(), "withdraw");
      await b.change(await b.context(), "withdraw");
      const seeded = (
        await db.query(
          `with created as (
      insert into public.menu_items(tenant_id,brand_id,category_id,name,price_pence,active)
      select $1,$2,$3,'Synthetic native capacity fixture',1,false from generate_series(1,98) returning id,tenant_id,brand_id,category_id
    ), identities as (
      insert into mealdeck_private.menu_simple_identities(tenant_id,item_id,sku,brand_id,category_id,brand_slug,section_slug,created_by)
      select tenant_id,id,'md-simple-'||gen_random_uuid(),brand_id,category_id,'loadd','sides',$4 from created returning item_id,tenant_id
    ), memberships as (
      insert into mealdeck_private.menu_publications(tenant_id,location_id,item_id,revision,member,updated_by,updated_at)
      select tenant_id,$5,item_id,1,true,$4,clock_timestamp() from identities returning item_id
    ) select array_agg(item_id) ids from memberships`,
          [f.tenantId, p.document.brandId, p.document.categoryId, f.owner, f.locationId],
        )
      ).rows[0].ids;
      const aBefore = await a.context(),
        bBefore = await b.context();
      assert.equal(aBefore.activePublicationCount, 99);
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query(changeSql, [
          f.tenantId,
          f.locationId,
          a.itemId,
          aBefore.publication.revision,
          aBefore.basis,
          "publish",
        ]);
        const waiting = settle(
          c.second.query(changeSql, [
            f.tenantId,
            f.locationId,
            b.itemId,
            bBefore.publication.revision,
            bBefore.basis,
            "publish",
          ]),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /not_ready/);
        assert.equal((await a.context()).activePublicationCount, 100);
        assert.equal((await b.context()).publication.member, false);
      } finally {
        await c.close();
        await db.query(
          "update mealdeck_private.menu_publications set member=false where item_id=any($1::uuid[])",
          [seeded],
        );
      }
    },
  );
}

import assert from "node:assert/strict";
import pg from "pg";

export async function menuMasterEditConcurrency(db, f, check) {
  const clients = async () => {
    const first = new pg.Client({ ...db.config, application_name: "mealdeck_menu_master_first" });
    const second = new pg.Client({ ...db.config, application_name: "mealdeck_menu_master_second" });
    await Promise.all([first.connect(), second.connect()]);
    const firstPid = (await first.query("select pg_backend_pid() pid")).rows[0].pid;
    const secondPid = (await second.query("select pg_backend_pid() pid")).rows[0].pid;
    const begin = async (client, authenticated = true) => {
      await client.query("begin");
      if (authenticated) {
        await client.query("set local role authenticated");
        await client.query("select set_config('request.jwt.claim.sub',$1,true)", [f.owner]);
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
      assert.fail("The competing edit must wait on the actual menu row lock");
    };
    const close = async () => {
      await Promise.allSettled([first.query("rollback"), second.query("rollback")]);
      await Promise.allSettled([first.end(), second.end()]);
    };
    return { first, second, begin, blocked, close };
  };
  const settle = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const update = (client, before, next) =>
    client.query(
      "select public.mealdeck_ops_update_menu_item_checked($1,$2,$3,$4,$5,$6,$7::jsonb) result",
      [
        f.tenantId,
        f.itemId,
        next.name,
        next.description,
        next.price_pence,
        next.active,
        JSON.stringify(before),
      ],
    );

  await check(
    "native: simultaneous editors cannot overwrite the winner using the same reviewed baseline",
    async () => {
      const before = await f.current();
      const audit = await f.auditCount();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await update(c.first, before, { ...before, name: "Concurrent winning edit" });
        const pending = settle(
          update(c.second, before, { ...before, price_pence: before.price_pence + 1 }),
        );
        await c.blocked();
        await c.first.query("commit");
        const result = await pending;
        assert.equal(result.ok, false);
        assert.match(result.error.message, /menu_item_conflict/);
        assert.equal((await f.current()).name, "Concurrent winning edit");
        assert.equal((await f.current()).price_pence, before.price_pence);
        assert.equal(await f.auditCount(), audit + 1);
      } finally {
        await c.close();
      }
    },
  );

  await check(
    "native: legacy writes between review and save are caught after waiting",
    async () => {
      const before = await f.current();
      const c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query("select public.mealdeck_ops_update_menu_item($1,$2,$3,$4,$5,$6)", [
          f.tenantId,
          f.itemId,
          before.name,
          "Committed concurrent description",
          before.price_pence,
          before.active,
        ]);
        const pending = settle(update(c.second, before, { ...before, active: false }));
        await c.blocked();
        await c.first.query("commit");
        const result = await pending;
        assert.equal(result.ok, false);
        assert.match(result.error.message, /menu_item_conflict/);
        assert.equal((await f.current()).description, "Committed concurrent description");
        assert.equal((await f.current()).active, before.active);
      } finally {
        await c.close();
      }
    },
  );

  await check("native: permission revocation while waiting prevents the queued edit", async () => {
    const before = await f.current();
    const audit = await f.auditCount();
    const c = await clients();
    try {
      await c.begin(c.first, false);
      await c.begin(c.second);
      await c.first.query("select id from public.menu_items where id=$1 for update", [f.itemId]);
      const pending = settle(
        update(c.second, before, { ...before, price_pence: before.price_pence + 1 }),
      );
      await c.blocked();
      await db.query(
        "update public.mealdeck_ops_staff_access set enabled=false where tenant_id=$1 and user_id=$2",
        [f.tenantId, f.owner],
      );
      await c.first.query("commit");
      const result = await pending;
      assert.equal(result.ok, false);
      assert.match(result.error.message, /forbidden/);
      assert.deepEqual(await f.current(), before);
      assert.equal(await f.auditCount(), audit);
    } finally {
      await c.close();
      await db.query(
        "update public.mealdeck_ops_staff_access set enabled=true where tenant_id=$1 and user_id=$2",
        [f.tenantId, f.owner],
      );
    }
  });
}

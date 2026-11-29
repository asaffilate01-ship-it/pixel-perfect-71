import assert from "node:assert/strict";
import pg from "pg";

export async function foodReviewHistoryConcurrency(db, f, check) {
  const settle = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const clients = async () => {
    const first = new pg.Client({ ...db.config, application_name: "mealdeck_food_review_first" });
    const second = new pg.Client({ ...db.config, application_name: "mealdeck_food_review_second" });
    await Promise.all([first.connect(), second.connect()]);
    const firstPid = (await first.query("select pg_backend_pid() pid")).rows[0].pid;
    const secondPid = (await second.query("select pg_backend_pid() pid")).rows[0].pid;
    const begin = async (client, auth = true) => {
      await client.query("begin");
      if (auth) {
        await client.query("set local role authenticated");
        await client.query("select set_config('request.jwt.claim.sub',$1,true)", [f.owner]);
        await client.query("select set_config('request.jwt.claims','{}',true)");
      }
    };
    const blocked = async () => {
      const until = Date.now() + 2500;
      while (Date.now() < until) {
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
      assert.fail("The contender must wait on the real canonical/source row lock");
    };
    const close = async () => {
      await Promise.allSettled([first.query("rollback"), second.query("rollback")]);
      await Promise.allSettled([first.end(), second.end()]);
    };
    return { first, second, begin, blocked, close };
  };
  const rejected = (result, pattern) => {
    assert.equal(result.ok, false);
    assert.match(result.error.message, pattern);
  };

  await check(
    "native: concurrent reviews produce one revision, one immutable source capture and one audit",
    async () => {
      const before = await f.context(),
        prior = await f.counts(),
        c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query(
          f.writeSql,
          f.input(before.record, { serving: "Synthetic concurrent winner" }),
        );
        const waiting = settle(
          c.second.query(f.writeSql, f.input(before.record, { serving: "Synthetic stale loser" })),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /food_information_conflict/);
        assert.equal((await f.context()).record.revision, before.record.revision + 1);
        assert.deepEqual(await f.counts(), { history: prior.history + 1, audit: prior.audit + 1 });
      } finally {
        await c.close();
      }
    },
  );

  for (const source of ["ingredient", "recipe", "product"])
    await check(
      `native: ${source} changes committed while review waits invalidate the expected source`,
      async () => {
        const before = await f.context(),
          prior = await f.counts(),
          c = await clients();
        try {
          await c.begin(c.first, false);
          await c.begin(c.second);
          if (source === "ingredient")
            await c.first.query(
              "update public.mealdeck_ops_ingredients set name='Synthetic ingredient changed during wait' where id=$1",
              [f.ingredient],
            );
          else if (source === "recipe")
            await c.first.query(
              "update public.mealdeck_ops_recipes set version=version+1,updated_at=clock_timestamp() where id=$1",
              [f.recipe],
            );
          else
            await c.first.query(
              "update public.menu_items set description='Synthetic description changed during wait' where id=$1",
              [f.itemId],
            );
          const waiting = settle(c.second.query(f.writeSql, f.input(before.record)));
          await c.blocked();
          await c.first.query("commit");
          rejected(await waiting, /food_information_conflict/);
          assert.deepEqual(await f.counts(), prior);
          assert.equal((await f.context()).record.revision, before.record.revision);
        } finally {
          await c.close();
        }
      },
    );

  await check(
    "native: captured ingredient source is locked until review commit and remains immutable after later edits",
    async () => {
      const before = await f.context(),
        c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second, false);
        await c.first.query(f.writeSql, f.input(before.record));
        const waiting = settle(
          c.second.query(
            "update public.mealdeck_ops_ingredients set name='Synthetic later ingredient' where id=$1",
            [f.ingredient],
          ),
        );
        await c.blocked();
        await c.first.query("commit");
        assert.equal((await waiting).ok, true);
        await c.second.query("commit");
        assert.deepEqual((await f.history()).entries[0].source, before.currentSource);
        assert.equal((await f.context()).record.status, "needs_review");
      } finally {
        await c.close();
      }
    },
  );

  for (const lock of ["product", "ingredient"])
    await check(
      `native: authority revoked while waiting for the ${lock} lock cannot approve or append history`,
      async () => {
        const before = await f.context(),
          prior = await f.counts(),
          c = await clients();
        try {
          await c.begin(c.first, false);
          await c.begin(c.second);
          await c.first.query(
            lock === "product"
              ? "select id from public.menu_items where id=$1 for update"
              : "select id from public.mealdeck_ops_ingredients where id=$1 for update",
            [lock === "product" ? f.itemId : f.ingredient],
          );
          const waiting = settle(c.second.query(f.writeSql, f.input(before.record)));
          await c.blocked();
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where tenant_id=$1 and user_id=$2",
            [f.tenantId, f.owner],
          );
          await c.first.query("commit");
          rejected(await waiting, /forbidden/);
          assert.deepEqual(await f.counts(), prior);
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
    "native: MFA enrolled while a source lock waits requires a fresh AAL2 session",
    async () => {
      const before = await f.context(),
        prior = await f.counts(),
        c = await clients();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query(
          "select id from public.mealdeck_ops_ingredients where id=$1 for update",
          [f.ingredient],
        );
        const waiting = settle(c.second.query(f.writeSql, f.input(before.record)));
        await c.blocked();
        await db.query("insert into auth.mfa_factors(user_id,status) values($1,'verified')", [
          f.owner,
        ]);
        await c.first.query("commit");
        rejected(await waiting, /mfa_required/);
        assert.deepEqual(await f.counts(), prior);
      } finally {
        await c.close();
        await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      }
    },
  );

  for (const read of ["context", "history"])
    await check(
      `native: ${read} read refuses permission revoked during a relation wait`,
      async () => {
        const c = await clients();
        try {
          await c.begin(c.first, false);
          await c.begin(c.second);
          await c.first.query(
            "lock table mealdeck_private.food_review_revisions in access exclusive mode",
          );
          const waiting = settle(
            c.second.query(`select public.mealdeck_ops_food_review_${read}($1,$2,$3)`, [
              f.tenantId,
              f.locationId,
              f.itemId,
            ]),
          );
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
      },
    );
}

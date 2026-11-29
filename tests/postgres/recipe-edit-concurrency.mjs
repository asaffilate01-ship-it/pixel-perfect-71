import assert from "node:assert/strict";
import pg from "pg";

export async function recipeEditConcurrency(db, f, check) {
  const settle = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const clients = async () => {
    const first = new pg.Client({ ...db.config, application_name: "mealdeck_recipe_first" });
    const second = new pg.Client({ ...db.config, application_name: "mealdeck_recipe_second" });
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
      assert.fail("The competing operation must wait on the actual row lock");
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
    "native: simultaneous first saves serialize on the product and create exactly one version",
    async () => {
      const before = await f.detail(f.newItem),
        c = await clients();
      const prior = await f.counts();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query(f.writeSql, f.input(before, { instructions: "First creation winner" }));
        const waiting = settle(
          c.second.query(
            f.writeSql,
            f.input(before, { instructions: "Must not replace new recipe" }),
          ),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /recipe_edit_conflict/);
        const saved = await f.detail(f.newItem);
        assert.equal(saved.recipe.recipeVersion, 1);
        assert.equal(saved.recipe.instructions, "First creation winner");
        const after = await f.counts();
        assert.equal(after.snapshots, prior.snapshots + 1);
        assert.equal(after.history, prior.history);
      } finally {
        await c.close();
      }
    },
  );

  await check(
    "native: simultaneous existing editors cannot overwrite the winning version",
    async () => {
      const before = await f.detail(),
        c = await clients();
      const prior = await f.counts();
      try {
        await c.begin(c.first);
        await c.begin(c.second);
        await c.first.query(
          f.writeSql,
          f.input(before, { instructions: "Concurrent recipe winner" }),
        );
        const waiting = settle(
          c.second.query(f.writeSql, f.input(before, { instructions: "Stale recipe loser" })),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /recipe_edit_conflict/);
        assert.equal((await f.detail()).recipe.instructions, "Concurrent recipe winner");
        assert.equal((await f.counts()).snapshots, prior.snapshots + 1);
      } finally {
        await c.close();
      }
    },
  );

  await check(
    "native: a source edit committed while recipe save waits invalidates its reviewed basis",
    async () => {
      const before = await f.detail(),
        c = await clients();
      const prior = await f.counts();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query(
          "update public.mealdeck_ops_ingredients set name='Concurrent changed milk',updated_at=clock_timestamp() where id=$1",
          [f.milk],
        );
        const waiting = settle(
          c.second.query(
            f.writeSql,
            f.input(before, { instructions: "Must reject changed source" }),
          ),
        );
        await c.blocked();
        await c.first.query("commit");
        rejected(await waiting, /recipe_edit_conflict/);
        assert.equal((await f.detail()).recipe.recipeVersion, before.recipe.recipeVersion);
        assert.deepEqual(await f.counts(), prior);
      } finally {
        await c.close();
      }
    },
  );

  await check(
    "native: recipe capture holds source rows until commit and future edits leave its snapshot unchanged",
    async () => {
      const before = await f.detail(),
        c = await clients();
      try {
        await c.begin(c.first);
        await c.begin(c.second, false);
        await c.first.query(
          f.writeSql,
          f.input(before, { instructions: "Capture before later source edit" }),
        );
        const waiting = settle(
          c.second.query(
            "update public.mealdeck_ops_ingredients set name='Later milk source',updated_at=clock_timestamp() where id=$1",
            [f.milk],
          ),
        );
        await c.blocked();
        await c.first.query("commit");
        assert.equal((await waiting).ok, true);
        await c.second.query("commit");
        const captured = (await f.history()).entries[0];
        assert.equal(captured.snapshot.ingredients[0].name, before.recipe.ingredients[0].name);
        assert.equal((await f.detail()).recipe.ingredients[0].name, "Later milk source");
      } finally {
        await c.close();
      }
    },
  );

  await check(
    "native: authority revoked while a recipe writer waits rejects the queued save",
    async () => {
      const before = await f.detail(),
        c = await clients();
      const prior = await f.counts();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query("select id from public.menu_items where id=$1 for update", [f.itemId]);
        const waiting = settle(
          c.second.query(f.writeSql, f.input(before, { instructions: "No authority after wait" })),
        );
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
    "native: MFA enrolled while waiting requires a fresh AAL2 session before save",
    async () => {
      const before = await f.detail(),
        c = await clients();
      const prior = await f.counts();
      try {
        await c.begin(c.first, false);
        await c.begin(c.second);
        await c.first.query("select id from public.menu_items where id=$1 for update", [f.itemId]);
        const waiting = settle(
          c.second.query(
            f.writeSql,
            f.input(before, { instructions: "Missing newly required MFA" }),
          ),
        );
        await c.blocked();
        await db.query(
          "insert into auth.mfa_factors(id,user_id,status) values(gen_random_uuid(),$1,'verified')",
          [f.owner],
        );
        await c.first.query("commit");
        rejected(await waiting, /mfa_required/);
        assert.deepEqual(await f.counts(), prior);
      } finally {
        await c.close();
        await db.query("delete from auth.mfa_factors where user_id=$1", [f.owner]);
      }
    },
  );
}

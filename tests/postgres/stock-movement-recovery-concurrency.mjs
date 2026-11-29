import assert from "node:assert/strict";
import pg from "pg";

// Used only by the explicitly empty-localhost stock recovery harness.

const adapted = (client) => ({
  exec: (sql) => client.query(sql),
  query: (sql, values) => client.query(sql, values),
});
async function waitForLock(db, pid) {
  for (let index = 0; index < 100; index++) {
    if (
      (
        await db.query("select wait_event_type='Lock' blocked from pg_stat_activity where pid=$1", [
          pid,
        ])
      ).rows[0]?.blocked === true
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("The stock writer must be waiting on the deliberately held lock");
}
export async function stockMovementConcurrency(db, f, check) {
  const clients = [new pg.Client(db.config), new pg.Client(db.config)];
  await Promise.all(clients.map((client) => client.connect()));
  const [first, second] = clients.map(adapted);
  try {
    await check(
      "independent simultaneous retries record one original movement and audit",
      async () => {
        const request = f.next(),
          source = await f.source();
        const [a, b] = await Promise.all([
          f.record(request, { source }, f.owner, first),
          f.record(request, { source }, f.owner, second),
        ]);
        assert.deepEqual(a, b);
        assert.equal(await f.auditCount(a.movement.movementId), 1);
        const outcomes = await Promise.allSettled([
          f.record(request, { source }, f.owner, first),
          f.record(request, { source, delta: "126" }, f.owner, second),
        ]);
        assert.equal(outcomes[0].status, "fulfilled");
        assert.equal(outcomes[1].status, "rejected");
        assert.match(outcomes[1].reason.message, /request_conflict/);
      },
    );

    await check(
      "close-versus-save races retain one outcome and reject a delayed closed request",
      async () => {
        const request = f.next(),
          source = await f.source();
        const outcomes = await Promise.allSettled([
          f.record(request, { source }, f.owner, first),
          f.status(request, true, f.owner, second),
        ]);
        assert.equal(outcomes[1].status, "fulfilled");
        const final = await f.status(request);
        if (final.state === "recorded") {
          assert.equal(outcomes[0].status, "fulfilled");
          assert.equal(await f.auditCount(final.movement.movementId), 1);
        } else {
          assert.equal(final.state, "closed");
          assert.equal(outcomes[0].status, "rejected");
          await assert.rejects(() => f.record(request, { source }), /request_conflict/);
          assert.equal(await f.auditCount(request), 1);
        }
      },
    );

    await check("revoking authority during a request-lock wait prevents every write", async () => {
      const request = f.next(),
        source = await f.source();
      await clients[0].query("begin");
      await clients[0].query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
        `mealdeck-stock:${f.tenantId}:${f.locationId}:${f.owner}:${request}`,
      ]);
      const pid = (await clients[1].query("select pg_backend_pid() pid")).rows[0].pid;
      const outcome = f.record(request, { source }, f.owner, second).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      try {
        await waitForLock(db, pid);
        await db.query(
          "update public.mealdeck_ops_staff_access set enabled=false where user_id=$1",
          [f.owner],
        );
        await clients[0].query("commit");
        const finished = await outcome;
        assert.match(finished.error?.message ?? "", /stock_forbidden/);
        assert.equal(finished.error?.code, "42501");
        assert.equal(
          await f.scalar(
            "select count(*)::int from mealdeck_private.stock_movement_requests where request_id=$1",
            [request],
          ),
          0,
        );
      } finally {
        await clients[0].query("rollback").catch(() => {});
        await db.query(
          "update public.mealdeck_ops_staff_access set enabled=true where user_id=$1",
          [f.owner],
        );
      }
    });

    await check(
      "ingredient changes while a writer waits cannot reinterpret the original unit or archive state",
      async () => {
        for (const archive of [false, true]) {
          const ingredient = await f.ingredient(
            "Synthetic concurrent " + (archive ? "archive" : "unit"),
          );
          const source = await f.source(ingredient),
            request = f.next();
          await clients[0].query("begin");
          await clients[0].query(
            archive
              ? "update public.mealdeck_ops_ingredients set active=false,updated_at=clock_timestamp() where id=$1"
              : "update public.mealdeck_ops_ingredients set base_unit='ml',updated_at=clock_timestamp() where id=$1",
            [ingredient],
          );
          const pid = (await clients[1].query("select pg_backend_pid() pid")).rows[0].pid;
          const outcome = f.record(request, { source, ingredient }, f.owner, second).then(
            (value) => ({ value }),
            (error) => ({ error }),
          );
          try {
            await waitForLock(db, pid);
            await clients[0].query("commit");
            const finished = await outcome;
            assert.match(
              finished.error?.message ?? "",
              archive ? /ingredient_unavailable/ : /ingredient_changed/,
            );
            assert.equal(
              await f.scalar(
                "select count(*)::int from public.mealdeck_ops_stock_movements where ingredient_id=$1",
                [ingredient],
              ),
              0,
            );
            assert.equal(
              await f.scalar(
                "select count(*)::int from mealdeck_private.stock_movement_requests where request_id=$1",
                [request],
              ),
              0,
            );
          } finally {
            await clients[0].query("rollback").catch(() => {});
          }
        }
      },
    );

    await check(
      "authority revoked during the ingredient-row wait is checked after the parent lock",
      async () => {
        const source = await f.source(),
          request = f.next();
        await clients[0].query("begin");
        await clients[0].query(
          "select id from public.mealdeck_ops_ingredients where id=$1 for update",
          [f.ingredientId],
        );
        const pid = (await clients[1].query("select pg_backend_pid() pid")).rows[0].pid;
        const outcome = f.record(request, { source }, f.owner, second).then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
        try {
          await waitForLock(db, pid);
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=false where user_id=$1",
            [f.owner],
          );
          await clients[0].query("commit");
          const finished = await outcome;
          assert.match(finished.error?.message ?? "", /stock_forbidden/);
          assert.equal(
            await f.scalar(
              "select count(*)::int from mealdeck_private.stock_movement_requests where request_id=$1",
              [request],
            ),
            0,
          );
        } finally {
          await clients[0].query("rollback").catch(() => {});
          await db.query(
            "update public.mealdeck_ops_staff_access set enabled=true where user_id=$1",
            [f.owner],
          );
        }
      },
    );
  } finally {
    await clients[0].query("rollback").catch(() => {});
    await Promise.all(clients.map((client) => client.end()));
  }
}

import {
  createAgentRuntime,
  agentRuntimePostgresSchemaSql,
  createDrizzleAgentRuntimeStore,
} from "../src/runtime.ts";
import { drizzle } from "drizzle-orm/bun-sql";
import {
  createAgentRuntimeEffectExecutor,
  executionPostgresMigrations,
  createDrizzleEffectStore,
  createEffectWorker,
} from "../src/execution.ts";
import { SQL } from "bun";
import assert from "node:assert/strict";
import { createAgentControlConsoleHandler } from "../src/control.ts";
import {
  createPostgresToolLedger,
  TOOL_LEDGER_SCHEMA_SQL,
} from "@absolutejs/reliability";
assert.equal(new URL(process.env.AGENT_TEST_DATABASE_URL).hostname, "127.0.0.1");
const pg = new SQL(process.env.AGENT_TEST_DATABASE_URL);
try {
  await pg.unsafe(TOOL_LEDGER_SCHEMA_SQL).simple();
  await pg.unsafe(agentRuntimePostgresSchemaSql()).simple();
  for (const migration of executionPostgresMigrations())
    await pg.unsafe(migration.sql).simple();
  const db = drizzle({ client: pg }),
    effects = createDrizzleEffectStore(db);
  let clock = Date.now();
  const scope = { tenantId: "tenant", userId: "user" };
  const runtime = createAgentRuntime({
    now: () => clock,
    driverSpend: () => ({ kind: "no-cost" }),
    driver: {
      next: async () => ({
        type: "effect",
        name: "mail",
        input: { synthetic: true },
        idempotencyKey: "example",
      }),
    },
    effects: createAgentRuntimeEffectExecutor({
      authorize: async () => ({
        actionId: "approved",
        inputDigest: "synthetic",
      }),
      now: () => clock,
      store: effects,
    }),
    store: createDrizzleAgentRuntimeStore(db),
  });
  const run = await runtime.start({
    actor: { ...scope, agentId: "agent" },
    agent: {
      descriptorDigest: "sha256:synthetic",
      descriptorId: "https://example.com/descriptor",
      descriptorVersion: "1.0.0",
    },
    goal: "Test",
    input: {},
  });
  assert.equal((await runtime.workOne("worker")).status, "waiting");
  const saved = new Map();
  let calls = 0;
  const consoleFor = () => {
    const ledger = createPostgresToolLedger({
      tenant: "tenant",
      account: "operator",
      results: {
        async save(k, v) {
          saved.set(k, v);
        },
        async load(k) {
          return saved.get(k);
        },
      },
      runner: {
        transaction: (fn) =>
          pg.begin((tx) =>
            fn({
              query: async (q, v = []) => ({
                rows: await tx.unsafe(q, [...v]),
              }),
            }),
          ),
      },
    });
    return createAgentControlConsoleHandler({
      authorize: () => ({
        tenantId: "tenant",
        id: "operator",
        scopes: ["agents:cancel"],
      }),
      authorizeMutation: async (op) => ({
        approval: {
          tenant: "tenant",
          account: "operator",
          businessKey: op.operationId,
          authorizationId: crypto.randomUUID(),
          expiresAt: Date.now() + 30000,
        },
        ledger,
      }),
      data: {
        async decideRun({ runId, operator }) {
          assert.equal(runId, run.id);
          assert.equal(operator.tenantId, scope.tenantId);
          await runtime.cancel(runId, scope);
          calls++;
          await Bun.sleep(30);
          return { status: "pending" };
        },
      },
    });
  };
  const send = (reason = "stop") =>
    consoleFor()(
      new Request("https://host/agent-control/api/runs/" + run.id + "/cancel", {
        method: "POST",
        headers: {
          origin: "https://host",
          "x-agent-control-intent": "mutate",
          "idempotency-key": "cancel-r",
        },
        body: JSON.stringify({ reason, evidence: "case" }),
      }),
    );
  const pair = await Promise.all([send(), send()]);
  assert(pair.some((r) => r.status === 200));
  assert.equal((await send()).status, 200);
  assert.equal((await send("different")).status, 409);
  assert.equal(calls, 1);
  let sends = 0;
  await createEffectWorker({
    workerId: "worker",
    store: effects,
    now: () => clock,
    authorizeDispatch: async () => ({
      kind: "no-cost",
      authorizationId: "test",
      expiresAt: clock + 5000,
      check: async () => true,
    }),
    handlers: {
      mail: {
        execute: async () => {
          sends++;
        },
      },
    },
  }).runOnce();
  assert.equal(sends, 0);
  clock += 2000;
  await runtime.workOne("after-cancel");
  assert.equal((await runtime.inspect(run.id, scope)).run.status, "cancelled");
  console.log(
    "Concurrent cancellation, replay and conflict passed with PostgreSQL",
  );
} finally {
  await pg.close();
}

import {
  applyAgentPostgresMigrations,
  agentPostgresMigrations,
} from "../src/migrations.ts";
import { createHash } from "node:crypto";
import { agentInboxPostgresSchemaSql } from "@absolutejs/agent-inbox";
import { SQL } from "bun";
import assert from "node:assert/strict";
const url = new URL(process.env.AGENT_TEST_DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
const admin = new SQL(url.toString());
try {
  const modules = ["agent-inbox"];
  const [plan] = agentPostgresMigrations(modules);
  assert.equal(plan.sql, agentInboxPostgresSchemaSql());
  assert.equal(plan.id, "agent-inbox@0.5.0");
  const old =
    "CREATE SCHEMA IF NOT EXISTS agent_inbox; CREATE TABLE IF NOT EXISTS agent_inbox.subscriptions (id text PRIMARY KEY, tenant_id text NOT NULL, source text NOT NULL, kinds text[] NOT NULL, enabled boolean NOT NULL, document jsonb NOT NULL); CREATE INDEX IF NOT EXISTS agent_inbox_subscription_idx ON agent_inbox.subscriptions (tenant_id,source) WHERE enabled; CREATE TABLE IF NOT EXISTS agent_inbox.messages (id text PRIMARY KEY, subscription_id text NOT NULL, source text NOT NULL, source_event_id text NOT NULL, status text NOT NULL, not_before timestamptz NOT NULL, expires_at timestamptz, lease_owner text, lease_expires_at timestamptz, document jsonb NOT NULL, UNIQUE(subscription_id,source,source_event_id)); CREATE INDEX IF NOT EXISTS agent_inbox_due_idx ON agent_inbox.messages (status,not_before,lease_expires_at); CREATE TABLE IF NOT EXISTS agent_inbox.schedules (id text PRIMARY KEY, enabled boolean NOT NULL, next_at timestamptz NOT NULL, document jsonb NOT NULL); CREATE INDEX IF NOT EXISTS agent_inbox_schedules_due_idx ON agent_inbox.schedules (next_at) WHERE enabled;";
  for (const [db, sql] of [
    ["legacy_inbox", old],
    ["fresh_inbox", null],
  ]) {
    await admin.unsafe("CREATE DATABASE " + db).simple();
    url.pathname = "/" + db;
    const pg = new SQL({ url: url.toString(), max: 1 });
    try {
      const client = {
        async query(q, args) {
          return {
            rows: await (args ? pg.unsafe(q, args) : pg.unsafe(q).simple()),
          };
        },
      };
      if (sql) {
        await applyAgentPostgresMigrations(client, { modules: [] });
        await pg.unsafe(sql).simple();
        const digest = createHash("sha256").update(sql).digest("hex");
        await pg.unsafe(
          "INSERT INTO absolutejs_agent_migrations(id,package_name,package_version,digest) VALUES('agent-inbox@0.1.0','@absolutejs/agent-inbox','0.1.0',$1)",
          [digest],
        );
      }
      assert.deepEqual(
        (await applyAgentPostgresMigrations(client, { modules })).applied,
        [plan.id],
      );
      assert.deepEqual(
        (await applyAgentPostgresMigrations(client, { modules })).skipped,
        [plan.id],
      );
      assert.equal(
        (
          await pg.unsafe(
            "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='agent_inbox_v5'",
          )
        )[0].n,
        7,
      );
      if (sql)
        assert.equal(
          (
            await pg.unsafe(
              "SELECT digest FROM absolutejs_agent_migrations WHERE id='agent-inbox@0.1.0'",
            )
          )[0].digest,
          createHash("sha256").update(sql).digest("hex"),
        );
    } finally {
      await pg.close();
    }
  }
  console.log("Fresh and legacy Inbox journals passed with PostgreSQL");
} finally {
  await admin.close();
}

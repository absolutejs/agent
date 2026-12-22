import {
  applyAgentPostgresMigrations,
  agentPostgresMigrations,
} from "../src/migrations.ts";
import { createHash } from "node:crypto";
import { agentMemoryPostgresSchemaSql } from "@absolutejs/agent-memory";
import { SQL } from "bun";
import assert from "node:assert/strict";
const url = new URL(process.env.AGENT_TEST_DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
const admin = new SQL(url.toString());
try {
  const modules = ["agent-memory"];
  const [plan] = agentPostgresMigrations(modules);
  assert.equal(plan.sql, agentMemoryPostgresSchemaSql());
  assert.equal(plan.id, "agent-memory@0.3.0");
  const old =
    "CREATE SCHEMA IF NOT EXISTS agent_memory; CREATE TABLE IF NOT EXISTS agent_memory.records (id text PRIMARY KEY, tenant_id text NOT NULL, namespace text NOT NULL, user_id text NOT NULL DEFAULT '', agent_id text NOT NULL DEFAULT '', run_id text NOT NULL DEFAULT '', memory_key text NOT NULL, version integer NOT NULL, expires_at timestamptz, document jsonb NOT NULL, updated_at timestamptz NOT NULL, UNIQUE (tenant_id,namespace,user_id,agent_id,run_id,memory_key)); CREATE INDEX IF NOT EXISTS agent_memory_expiry_idx ON agent_memory.records (expires_at) WHERE expires_at IS NOT NULL; CREATE INDEX IF NOT EXISTS agent_memory_subject_idx ON agent_memory.records (tenant_id,user_id); CREATE TABLE IF NOT EXISTS agent_memory.requests (request_id text PRIMARY KEY, record_id text NOT NULL REFERENCES agent_memory.records(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now());";
  for (const [db, sql] of [
    ["legacy", old],
    ["interim", plan.sql],
    ["fresh", null],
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
          "INSERT INTO absolutejs_agent_migrations(id,package_name,package_version,digest) VALUES('agent-memory@0.1.0','@absolutejs/agent-memory','0.1.0',$1)",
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
            "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='agent_memory_v3'",
          )
        )[0].n,
        6,
      );
      if (sql)
        assert.equal(
          (
            await pg.unsafe(
              "SELECT digest FROM absolutejs_agent_migrations WHERE id='agent-memory@0.1.0'",
            )
          )[0].digest,
          createHash("sha256").update(sql).digest("hex"),
        );
    } finally {
      await pg.close();
    }
  }
  console.log(
    "Fresh, legacy and 0.48.0 Memory journals passed with PostgreSQL",
  );
} finally {
  await admin.close();
}

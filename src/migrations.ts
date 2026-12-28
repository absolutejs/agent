import { createHash } from "node:crypto";
import { a2aPostgresSchemaSql } from "@absolutejs/a2a";
import { agencyPostgresMigrations } from "@absolutejs/agency";
import { agentControlPostgresSchemaSql } from "@absolutejs/agent-control";
import { agentInboxPostgresSchemaSql } from "@absolutejs/agent-inbox";
import { agentMemoryPostgresSchemaSql } from "@absolutejs/agent-memory";
import { agentRuntimePostgresSchemaSql } from "@absolutejs/agent-runtime";
import { executionPostgresMigrations } from "@absolutejs/execution";
import { mcpPostgresMigrations } from "@absolutejs/mcp";
import {
  walletAgentTenantInventoryPostgresSchemaSql,
  walletPostgresSchemaSql,
} from "@absolutejs/wallet";
import { agentPurchaseIntentsPostgresSchemaSql } from "./commerce";

/**
 * The subsystems whose schema this runner can apply. A host selects the ones it
 * actually uses; anything it leaves out is never created.
 *
 * Applying the whole stack unconditionally means an app that only wants, say,
 * agency approvals still gets wallet's six tables, its balance-assertion
 * function, and a constraint trigger — inert schema in a production database
 * that nothing reads, that every schema audit has to explain, and that shows up
 * in any drift or catalog check as unaccounted-for objects.
 */
export type AgentPostgresModule =
  | "a2a"
  | "agency"
  | "agent-control"
  | "agent-inbox"
  | "agent-memory"
  | "agent-runtime"
  | "commerce"
  | "execution"
  | "mcp"
  | "wallet";

export type AgentPostgresMigration = {
  digest: string;
  id: string;
  module: AgentPostgresModule;
  packageName: string;
  packageVersion: string;
  sql: string;
};

export type AgentPostgresMigrationClient = {
  query: <Row = Record<string, unknown>>(
    text: string,
    values?: ReadonlyArray<unknown>,
  ) => Promise<{ rows: ReadonlyArray<Row> }>;
};

export type AgentPostgresMigrationResult = {
  applied: string[];
  skipped: string[];
};

const LOCK_KEY = "absolutejs:agent:migrations";
const JOURNAL_TABLE = "absolutejs_agent_migrations";
const JOURNAL_SQL = `CREATE TABLE IF NOT EXISTS ${JOURNAL_TABLE} (
  id text PRIMARY KEY,
  package_name text NOT NULL,
  package_version text NOT NULL,
  digest text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

const definitions = [
  ...agencyPostgresMigrations().map((migration) => ({
    ...migration,
    module: "agency" as const,
    packageName: "@absolutejs/agency",
    packageVersion: migration.id.split("@").at(-1) ?? "unknown",
  })),
  {
    id: "agent-runtime@0.1.0",
    module: "agent-runtime",
    packageName: "@absolutejs/agent-runtime",
    packageVersion: "0.1.0",
    sql: agentRuntimePostgresSchemaSql(),
  },
  {
    id: "agent-memory@0.3.0",
    module: "agent-memory",
    packageName: "@absolutejs/agent-memory",
    packageVersion: "0.3.0",
    // Freeze the journal entry. Never derive an applied migration from a newer dependency.
    sql: "CREATE SCHEMA IF NOT EXISTS agent_memory_v3;\n DO $$ BEGIN IF to_regclass('agent_memory_v3.records') IS NOT NULL AND to_regclass('agent_memory_v3.policies') IS NULL THEN RAISE EXCEPTION 'Use a fresh reviewed memory schema'; END IF; END $$;\n CREATE TABLE IF NOT EXISTS agent_memory_v3.policies(tenant_id text PRIMARY KEY,epoch text NOT NULL,destination text NOT NULL,generation int NOT NULL DEFAULT 0);\n CREATE TABLE IF NOT EXISTS agent_memory_v3.records(id text PRIMARY KEY,tenant_id text NOT NULL,namespace text NOT NULL,user_id text NOT NULL DEFAULT '',agent_id text NOT NULL DEFAULT '',run_id text NOT NULL DEFAULT '',memory_key text NOT NULL,version integer NOT NULL,expires_at timestamptz,document jsonb NOT NULL,updated_at timestamptz NOT NULL,authors jsonb NOT NULL, UNIQUE (tenant_id,namespace,user_id,agent_id,run_id,memory_key));\n CREATE INDEX IF NOT EXISTS agent_memory_expiry_idx ON agent_memory_v3.records(expires_at) WHERE expires_at IS NOT NULL;\n CREATE INDEX IF NOT EXISTS agent_memory_subject_idx ON agent_memory_v3.records(tenant_id,user_id);\n CREATE TABLE IF NOT EXISTS agent_memory_v3.requests(tenant_id text NOT NULL,request_id text NOT NULL,binding text,record_id text,version int,PRIMARY KEY(tenant_id,request_id));\n CREATE INDEX IF NOT EXISTS memory_request_record_idx ON agent_memory_v3.requests(record_id);\n CREATE TABLE IF NOT EXISTS agent_memory_v3.identities(digest text PRIMARY KEY);\n CREATE TABLE IF NOT EXISTS agent_memory_v3.outbox(tenant_id text NOT NULL,id text PRIMARY KEY,version int NOT NULL,operation text NOT NULL,queued_at timestamptz NOT NULL DEFAULT clock_timestamp());\n CREATE INDEX IF NOT EXISTS memory_outbox_idx ON agent_memory_v3.outbox(tenant_id,queued_at);\n CREATE TABLE IF NOT EXISTS agent_memory_v3.quarantine(digest text PRIMARY KEY);",
  },
  {
    id: "agent-inbox@0.5.0",
    module: "agent-inbox",
    packageName: "@absolutejs/agent-inbox",
    packageVersion: "0.5.0",
    sql: "CREATE SCHEMA IF NOT EXISTS agent_inbox_v5;\n DO $$ BEGIN IF to_regclass('agent_inbox_v5.messages') IS NOT NULL AND to_regclass('agent_inbox_v5.events') IS NULL THEN RAISE EXCEPTION 'Use a fresh Inbox schema'; END IF; END $$;\n CREATE TABLE IF NOT EXISTS agent_inbox_v5.locks(tenant_id text PRIMARY KEY, generation bigint NOT NULL DEFAULT 0);\n CREATE TABLE IF NOT EXISTS agent_inbox_v5.subscriptions(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\nCREATE TABLE IF NOT EXISTS agent_inbox_v5.schedules(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\nCREATE TABLE IF NOT EXISTS agent_inbox_v5.messages(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\nCREATE TABLE IF NOT EXISTS agent_inbox_v5.events(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\nCREATE TABLE IF NOT EXISTS agent_inbox_v5.reviews(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\nCREATE TABLE IF NOT EXISTS agent_inbox_v5.quarantine(tenant_id text NOT NULL,id text NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));\n CREATE INDEX IF NOT EXISTS inbox_message_due ON agent_inbox_v5.messages(tenant_id,(document->>'status'),(document->>'notBefore'));\n CREATE INDEX IF NOT EXISTS inbox_message_origin ON agent_inbox_v5.messages(tenant_id,(document->>'origin'),(document->>'subscriptionId'));\n CREATE INDEX IF NOT EXISTS inbox_schedule_due ON agent_inbox_v5.schedules(tenant_id,(document->>'nextAt'));\n CREATE INDEX IF NOT EXISTS inbox_stream ON agent_inbox_v5.subscriptions(tenant_id,(document->>'source'),(document->>'stream'));",
  },
  ...mcpPostgresMigrations().map((migration) => ({
    ...migration,
    module: "mcp" as const,
    packageName: "@absolutejs/mcp",
    packageVersion: migration.id.split("@").at(-1) ?? "unknown",
  })),
  {
    id: "a2a@0.2.2",
    module: "a2a",
    packageName: "@absolutejs/a2a",
    packageVersion: "0.2.2",
    // Never regenerate a journaled migration from a newer dependency.
    sql: `CREATE SCHEMA IF NOT EXISTS a2a;
CREATE TABLE IF NOT EXISTS a2a.tasks (
  task_id text PRIMARY KEY,
  authorization_key text NOT NULL,
  context_id text NOT NULL,
  state text NOT NULL,
  labels jsonb NOT NULL DEFAULT '{}'::jsonb,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE a2a.tasks ADD COLUMN IF NOT EXISTS labels jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS a2a_tasks_owner_idx ON a2a.tasks (authorization_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS a2a_tasks_context_idx ON a2a.tasks (authorization_key, context_id);
CREATE INDEX IF NOT EXISTS a2a_tasks_labels_idx ON a2a.tasks USING gin (labels);`,
  },
  {
    id: "a2a@0.5.0",
    module: "a2a",
    packageName: "@absolutejs/a2a",
    packageVersion: "0.5.0",
    sql: a2aPostgresSchemaSql(),
  },
  {
    id: "wallet@0.3.0",
    module: "wallet",
    packageName: "@absolutejs/wallet",
    packageVersion: "0.3.0",
    sql: walletPostgresSchemaSql(),
  },
  {
    id: "wallet-agent-tenant-inventory@0.5.0",
    module: "wallet",
    packageName: "@absolutejs/wallet",
    packageVersion: "0.5.0",
    sql: walletAgentTenantInventoryPostgresSchemaSql(),
  },
  {
    id: "agent-control@0.4.0",
    module: "agent-control",
    packageName: "@absolutejs/agent-control",
    packageVersion: "0.4.0",
    sql: agentControlPostgresSchemaSql(),
  },
  ...executionPostgresMigrations().map((migration) => ({
    ...migration,
    module: "execution" as const,
  })),
  {
    id: "agent-commerce-purchase-intents@0.23.1",
    module: "commerce",
    packageName: "@absolutejs/agent",
    packageVersion: "0.23.1",
    sql: agentPurchaseIntentsPostgresSchemaSql(),
  },
] as const;

/** Where each module's tables go for an app that may not create schemas: under
 *  this prefix in the connection's own schema. Pass the same value to the
 *  module's stores. */
export const agentPostgresPrefixes = {
  a2a: { prefix: "a2a" },
  agency: { prefix: "agency" },
  "agent-control": { prefix: "agent_control" },
  "agent-inbox": { prefix: "agent_inbox" },
  "agent-memory": { prefix: "agent_memory" },
  "agent-runtime": { prefix: "agent_runtime" },
  commerce: { prefix: "agent_commerce" },
  execution: { prefix: "execution" },
  mcp: { prefix: "mcp" },
  wallet: { prefix: "wallet" },
} as const satisfies Record<AgentPostgresModule, { prefix: string }>;

/** Ids of their own, so an app can't mix the two forms in one journal entry. */
const prefixedDefinitions = [
  ...agencyPostgresMigrations(agentPostgresPrefixes.agency).map(
    (migration) => ({
      ...migration,
      module: "agency" as const,
      packageName: "@absolutejs/agency",
      packageVersion: migration.id.split("@").at(-1) ?? "unknown",
    }),
  ),
  {
    id: "agent-runtime@0.1.0",
    module: "agent-runtime",
    packageName: "@absolutejs/agent-runtime",
    packageVersion: "0.1.0",
    sql: agentRuntimePostgresSchemaSql(agentPostgresPrefixes["agent-runtime"]),
  },
  {
    id: "agent-memory@0.3.0",
    module: "agent-memory",
    packageName: "@absolutejs/agent-memory",
    packageVersion: "0.3.0",
    sql: agentMemoryPostgresSchemaSql(agentPostgresPrefixes["agent-memory"]),
  },
  {
    id: "agent-inbox@0.5.0",
    module: "agent-inbox",
    packageName: "@absolutejs/agent-inbox",
    packageVersion: "0.5.0",
    sql: agentInboxPostgresSchemaSql(agentPostgresPrefixes["agent-inbox"]),
  },
  ...mcpPostgresMigrations(agentPostgresPrefixes.mcp).map((migration) => ({
    ...migration,
    module: "mcp" as const,
    packageName: "@absolutejs/mcp",
    packageVersion: migration.id.split("@").at(-1) ?? "unknown",
  })),
  {
    id: "a2a@0.5.0",
    module: "a2a",
    packageName: "@absolutejs/a2a",
    packageVersion: "0.5.0",
    sql: a2aPostgresSchemaSql(agentPostgresPrefixes.a2a),
  },
  {
    id: "wallet@0.3.0",
    module: "wallet",
    packageName: "@absolutejs/wallet",
    packageVersion: "0.3.0",
    sql: walletPostgresSchemaSql(agentPostgresPrefixes.wallet),
  },
  {
    id: "wallet-agent-tenant-inventory@0.5.0",
    module: "wallet",
    packageName: "@absolutejs/wallet",
    packageVersion: "0.5.0",
    sql: walletAgentTenantInventoryPostgresSchemaSql(
      agentPostgresPrefixes.wallet,
    ),
  },
  {
    id: "agent-control@0.4.0",
    module: "agent-control",
    packageName: "@absolutejs/agent-control",
    packageVersion: "0.4.0",
    sql: agentControlPostgresSchemaSql(agentPostgresPrefixes["agent-control"]),
  },
  ...executionPostgresMigrations(agentPostgresPrefixes.execution).map(
    (migration) => ({ ...migration, module: "execution" as const }),
  ),
  {
    id: "agent-commerce-purchase-intents@0.23.1",
    module: "commerce",
    packageName: "@absolutejs/agent",
    packageVersion: "0.23.1",
    sql: agentPurchaseIntentsPostgresSchemaSql(agentPostgresPrefixes.commerce),
  },
].map((migration) => ({
  ...migration,
  id: `${migration.id}-prefixed`,
  module: migration.module as AgentPostgresModule,
}));

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Ordered database contract for the AbsoluteJS agent stack.
 *
 * Pass `modules` to get only the subsystems the host actually uses; omit it for
 * the complete stack, which is the historical behaviour. Narrowing later is
 * safe: already-applied migrations stay recorded in the journal and are simply
 * not revisited, and widening again applies the rest on the next run.
 */
export const agentPostgresMigrations = (
  modules?: readonly AgentPostgresModule[],
  options: { prefixed?: boolean } = {},
): AgentPostgresMigration[] => {
  const selected = modules === undefined ? null : new Set(modules);

  const chosen: readonly Omit<AgentPostgresMigration, "digest">[] =
    options.prefixed ? prefixedDefinitions : definitions;

  return chosen
    .filter((migration) => selected === null || selected.has(migration.module))
    .map((migration) => ({ ...migration, digest: digest(migration.sql) }));
};

const rollback = async (client: AgentPostgresMigrationClient) => {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the migration failure when the connection itself was lost.
  }
};

const migrationDisposition = async (
  client: AgentPostgresMigrationClient,
  migration: AgentPostgresMigration,
) => {
  // The retired 0.1.0 ID was emitted with the original SQL through Agent
  // 0.47, then with v3 SQL in 0.48.0. Preserve both historical journals.
  // Always apply the separately recorded v3 migration, even on 0.48.0.
  if (migration.id === "agent-memory@0.3.0") {
    const prior = await client.query<{ digest: string }>(
      `SELECT digest FROM ${JOURNAL_TABLE} WHERE id = $1 FOR UPDATE`,
      ["agent-memory@0.1.0"],
    );
    if (
      prior.rows.some(
        (row) =>
          ![
            "60612bf6a53e3be57f0676117f03ad92544885c7b68ddd3d36bcd2251d1db58a",
            "7fb369d742f7225e1139ec4bb05bf69655b28da5451fc78a5ce7f4ba7ba22090",
          ].includes(row.digest),
      )
    )
      throw new Error(
        "Agent migration agent-memory@0.1.0 changed after it was applied",
      );
  }
  if (migration.id === "agent-inbox@0.5.0") {
    const prior = await client.query<{ digest: string }>(
      `SELECT digest FROM ${JOURNAL_TABLE} WHERE id = $1 FOR UPDATE`,
      ["agent-inbox@0.1.0"],
    );
    if (
      prior.rows.some(
        (row) =>
          row.digest !==
          "edebac2c292e171a0e4e81427b8aee3a5fcc1d3510035787bf6ad5ca14e15761",
      )
    )
      throw new Error(
        "Agent migration agent-inbox@0.1.0 changed after it was applied",
      );
  }
  const existing = await client.query<{ digest: string }>(
    `SELECT digest FROM ${JOURNAL_TABLE} WHERE id = $1 FOR UPDATE`,
    [migration.id],
  );
  const [recorded] = existing.rows;
  if (!recorded) return "applied" as const;
  if (recorded.digest !== migration.digest) {
    throw new Error(
      `Agent migration ${migration.id} changed after it was applied`,
    );
  }

  return "skipped" as const;
};

const recordMigration = async (
  client: AgentPostgresMigrationClient,
  migration: AgentPostgresMigration,
) => {
  await client.query(migration.sql);
  await client.query(
    `INSERT INTO ${JOURNAL_TABLE}
      (id, package_name, package_version, digest)
     VALUES ($1, $2, $3, $4)`,
    [
      migration.id,
      migration.packageName,
      migration.packageVersion,
      migration.digest,
    ],
  );
};

const migrateOne = async (
  client: AgentPostgresMigrationClient,
  migration: AgentPostgresMigration,
  result: AgentPostgresMigrationResult,
) => {
  await client.query("BEGIN");
  try {
    const disposition = await migrationDisposition(client, migration);
    if (disposition === "applied") await recordMigration(client, migration);
    result[disposition].push(migration.id);
    await client.query("COMMIT");
  } catch (error) {
    await rollback(client);
    throw error;
  }
};

export type ApplyAgentPostgresMigrationsOptions = {
  /** Subsystems to apply. Omit for the complete stack. Passing only what the
   *  host uses keeps unused schema — wallet's tables, function, and constraint
   *  trigger being the usual culprits — out of its database entirely. */
  modules?: readonly AgentPostgresModule[];
  /** Put every table in the connection's own schema, under the names in
   *  `agentPostgresPrefixes`, for an app that may not create schemas. */
  prefixed?: boolean;
};

/** Apply the selected package-owned agent migrations once under a
 *  cross-replica lock. */
export const applyAgentPostgresMigrations = async (
  client: AgentPostgresMigrationClient,
  options: ApplyAgentPostgresMigrationsOptions = {},
) => {
  const result: AgentPostgresMigrationResult = { applied: [], skipped: [] };
  await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
    LOCK_KEY,
  ]);
  try {
    await client.query(JOURNAL_SQL);
    for (const migration of agentPostgresMigrations(options.modules, {
      prefixed: options.prefixed,
    })) {
      await migrateOne(client, migration, result);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
      LOCK_KEY,
    ]);
  }

  return result;
};

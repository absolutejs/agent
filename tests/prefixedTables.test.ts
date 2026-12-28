import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sql";
import {
  agentPurchaseIntentsPostgresSchemaSql,
  createDrizzleAgentPurchaseIntentStore,
  createPostgresAgentPurchaseIntentStore,
} from "../src/commerce";
import {
  agentPostgresMigrations,
  agentPostgresPrefixes,
  applyAgentPostgresMigrations,
} from "../src/migrations";
import { queryClientOf, withTenantDatabase } from "./tenantDatabase";

const databaseUrl = process.env.DATABASE_URL;
const namespace = { prefix: "agent_commerce" };

test.skipIf(!databaseUrl)(
  "an app that may not create schemas keeps purchases under a prefix",
  () =>
    withTenantDatabase(databaseUrl!, async (sql) => {
      const schema = agentPurchaseIntentsPostgresSchemaSql(namespace);
      expect(schema).not.toContain("CREATE SCHEMA");
      await sql.unsafe(schema);
      await sql.unsafe(schema);
      const stores = [
        createPostgresAgentPurchaseIntentStore({
          client: queryClientOf(sql),
          namespace,
        }),
        createDrizzleAgentPurchaseIntentStore(drizzle({ client: sql }), {
          namespace,
        }),
      ];
      for (const store of stores) {
        expect(await store.get("tenant", "none")).toBeUndefined();
        expect(await store.list({ limit: 10, tenantId: "tenant" })).toEqual([]);
      }
    }),
);

test("the schema form of every migration is unchanged", () => {
  for (const { id, sql } of agentPostgresMigrations()) {
    expect(id).not.toContain("prefixed");
    expect(sql).not.toContain("agent_memory_records");
  }
  for (const { sql } of agentPostgresMigrations(undefined, { prefixed: true }))
    expect(sql).not.toContain("CREATE SCHEMA");
});

test.skipIf(!databaseUrl)(
  "the whole stack installs without the right to create schemas",
  () =>
    withTenantDatabase(databaseUrl!, async (sql, own) => {
      const session = await sql.reserve();
      const client = queryClientOf(session);
      const ids = agentPostgresMigrations(undefined, { prefixed: true }).map(
        ({ id }) => id,
      );
      const apply = () =>
        applyAgentPostgresMigrations(client, { prefixed: true });
      expect(await apply()).toEqual({ applied: ids, skipped: [] });
      expect(await apply()).toEqual({ applied: [], skipped: ids });
      session.release();
      const made =
        await sql`select table_name as name from information_schema.tables where table_schema = ${own}`;
      for (const { prefix } of Object.values(agentPostgresPrefixes))
        expect(
          made.some(({ name }: { name: string }) =>
            name.startsWith(`${prefix}_`),
          ),
        ).toBe(true);
    }),
);

import { expect, test } from "bun:test";
import type { PgTable } from "drizzle-orm/pg-core";
import { a2aDrizzleSchema } from "../src/a2a";
import {
  agentDelegationsBunSqlTable,
  agentDelegationsTable,
  agentIdentityRegistrationsBunSqlTable,
  agentIdentityRegistrationsTable,
  agentRegistrationsBunSqlTable,
  agentRegistrationsTable,
} from "../src/auth";
import { agentPurchaseIntentDrizzleSchema } from "../src/commerce";
import { agentControlDrizzleSchema } from "../src/control";
import { executionDrizzleSchema } from "../src/execution";
import { agentInboxDrizzleSchema } from "../src/inbox";
import { agentMemoryDrizzleSchema } from "../src/memory";
import { agentRuntimeDrizzleSchema } from "../src/runtime";
import { walletDrizzleSchema } from "../src/wallet";

// Every table the agent facade declares or re-exports must be a PgTable under
// the drizzle-orm release it peers on (1.0.0-rc.6 added the isAlias table
// config field). These assignments fail typecheck when a declaration was built
// against an older drizzle-orm.
const tables: Record<string, PgTable> = {
  agentDelegationsBunSqlTable,
  agentDelegationsTable,
  agentIdentityRegistrationsBunSqlTable,
  agentIdentityRegistrationsTable,
  agentRegistrationsBunSqlTable,
  agentRegistrationsTable,
  ...a2aDrizzleSchema(),
  ...agentPurchaseIntentDrizzleSchema(),
  ...agentControlDrizzleSchema(),
  ...agentInboxDrizzleSchema(),
  ...agentMemoryDrizzleSchema(),
  ...agentRuntimeDrizzleSchema(),
};
const executionTables: Record<string, PgTable> = {
  ...executionDrizzleSchema(),
};
const walletTables: Record<string, PgTable> = { ...walletDrizzleSchema() };

test("exported Drizzle tables are PgTables under drizzle-orm 1.0.0-rc.6", () => {
  expect(Object.keys(tables)).toEqual(
    expect.arrayContaining([
      "tasks",
      "purchaseIntents",
      "operations",
      "messages",
      "records",
      "runs",
    ]),
  );
  expect(Object.keys(executionTables)).toContain("effects");
  expect(Object.keys(walletTables)).toContain("accounts");
});

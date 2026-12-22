import { describe, expect, test } from "bun:test";
import {
  agentPostgresMigrations,
  applyAgentPostgresMigrations,
  type AgentPostgresMigrationClient,
} from "../src/migrations";

const memoryClient = (preset: ReadonlyMap<string, string> = new Map()) => {
  const applied = new Map(preset);
  const statements: string[] = [];
  const client: AgentPostgresMigrationClient = {
    query: async <Row>(text: string, values: ReadonlyArray<unknown> = []) => {
      statements.push(text);
      if (text.startsWith("SELECT digest FROM")) {
        const recorded = applied.get(String(values[0]));

        return {
          rows: (recorded === undefined ? [] : [{ digest: recorded }]) as Row[],
        };
      }
      if (text.startsWith("INSERT INTO absolutejs_agent_migrations")) {
        applied.set(String(values[0]), String(values[3]));
      }

      return { rows: [] };
    },
  };

  return { applied, client, statements };
};

describe("agent PostgreSQL migrations", () => {
  test("includes the complete Execution manifest in dependency order", () => {
    const plan = agentPostgresMigrations();
    const ids = plan.map(({ id }) => id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("execution@0.2.0");
    expect(ids).toContain("execution-tenant-inventory@0.3.0");
    expect(ids.indexOf("execution-tenant-inventory@0.3.0")).toBeGreaterThan(
      ids.indexOf("execution@0.2.0"),
    );
    expect(plan.at(-1)?.id).toBe("agent-commerce-purchase-intents@0.23.1");
    for (const migration of plan) {
      expect(migration.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(migration.sql).toMatch(/CREATE|ALTER/);
    }
  });

  test("applies once and skips the exact recorded digest thereafter", async () => {
    const database = memoryClient();
    const first = await applyAgentPostgresMigrations(database.client);
    const second = await applyAgentPostgresMigrations(database.client);
    const ids = agentPostgresMigrations().map(({ id }) => id);

    expect(first.applied).toEqual(ids);
    expect(second).toEqual({ applied: [], skipped: ids });
    expect(database.statements).toContain("COMMIT");
  });

  test("fails closed if published migration SQL changes in place", async () => {
    const [first] = agentPostgresMigrations();
    if (!first) throw new Error("Expected an agent migration");
    const database = memoryClient(new Map([[first.id, "wrong-digest"]]));

    await expect(applyAgentPostgresMigrations(database.client)).rejects.toThrow(
      `${first.id} changed after it was applied`,
    );
    expect(database.statements).toContain("ROLLBACK");
  });
});

describe("module selection", () => {
  test("omitting modules keeps the whole stack — the historical behaviour", () => {
    const all = agentPostgresMigrations();
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all.map((m) => m.module)).has("wallet")).toBe(true);
  });

  test("selecting modules excludes everything else", () => {
    const picked = agentPostgresMigrations(["agency", "mcp"]);
    expect(new Set(picked.map((m) => m.module))).toEqual(
      new Set(["agency", "mcp"]),
    );
    expect(picked.length).toBeLessThan(agentPostgresMigrations().length);
  });

  test("a host that skips wallet never creates its schema", async () => {
    const harness = memoryClient();
    await applyAgentPostgresMigrations(harness.client, {
      modules: ["agency", "execution", "mcp"],
    });
    const sql = harness.statements.join("\n");

    // The two objects that put a function and a constraint trigger into a
    // database that never reads them.
    expect(sql).not.toContain("assert_transaction_balanced");
    expect(sql).not.toContain("wallet_entries_balanced");
    expect(
      [...harness.applied.keys()].some((id) => id.startsWith("wallet")),
    ).toBe(false);
  });

  test("narrowing after a full apply leaves the journal intact", async () => {
    const first = memoryClient();
    await applyAgentPostgresMigrations(first.client);
    const walletIds = [...first.applied.keys()].filter((id) =>
      id.startsWith("wallet"),
    );
    expect(walletIds.length).toBeGreaterThan(0);

    const second = memoryClient(first.applied);
    const result = await applyAgentPostgresMigrations(second.client, {
      modules: ["agency"],
    });
    expect(result.applied).toEqual([]);
    for (const id of walletIds) expect(second.applied.has(id)).toBe(true);
  });
});

test("existing MCP journal entries upgrade without changing their published digest", async () => {
  const database = memoryClient(
    new Map([
      [
        "mcp@0.10.1",
        "1e1fc160ab7c5cf2747b963ae5d12198db5175300f6f89160d3d468f3a495280",
      ],
    ]),
  );
  expect(
    await applyAgentPostgresMigrations(database.client, { modules: ["mcp"] }),
  ).toEqual({ applied: ["mcp@0.17.0"], skipped: ["mcp@0.10.1"] });
});

test("preserve the A2A journal and add scope review without inferring owners", async () => {
  const db = memoryClient(
    new Map([
      [
        "a2a@0.2.2",
        "cbec340e3d48dc4e8f31b8a56aa68e96e3a2813ee8b4331d9e239c3a25d4755c",
      ],
    ]),
  );
  expect(
    await applyAgentPostgresMigrations(db.client, { modules: ["a2a"] }),
  ).toEqual({ applied: ["a2a@0.5.0"], skipped: ["a2a@0.2.2"] });
});

test("retired memory checksums remain pinned and mismatches fail closed", async () => {
  const modules = ["agent-memory"] as const;
  const [migration] = agentPostgresMigrations(modules);
  expect(migration?.id).toBe("agent-memory@0.3.0");
  expect(migration?.digest).toBe(
    "7fb369d742f7225e1139ec4bb05bf69655b28da5451fc78a5ce7f4ba7ba22090",
  );
  for (const id of ["agent-memory@0.1.0", "agent-memory@0.3.0"]) {
    const db = memoryClient(new Map([[id, "wrong"]]));
    await expect(
      applyAgentPostgresMigrations(db.client, { modules }),
    ).rejects.toThrow("changed after it was applied");
    expect(db.statements).toContain("ROLLBACK");
  }
});

test("retired Inbox checksums remain pinned and mismatches fail closed", async () => {
  const modules = ["agent-inbox"] as const;
  const [migration] = agentPostgresMigrations(modules);
  expect(migration?.id).toBe("agent-inbox@0.5.0");
  expect(migration?.digest).toBe(
    "662a0bfc5a85d5bc342ace4a3db6060bf1af2b17a1f384c566618a45e2d9b452",
  );
  for (const id of ["agent-inbox@0.1.0", "agent-inbox@0.5.0"]) {
    const db = memoryClient(new Map([[id, "wrong"]]));
    await expect(
      applyAgentPostgresMigrations(db.client, { modules }),
    ).rejects.toThrow("changed after it was applied");
    expect(db.statements).toContain("ROLLBACK");
  }
});

import { describe, expect, test } from "bun:test";

type PackageContract = {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

const packageContract = (await Bun.file(
  new URL("../package.json", import.meta.url),
).json()) as PackageContract;
const lock = await Bun.file(new URL("../bun.lock", import.meta.url)).text();

describe("Agent dependency ownership", () => {
  test("owns one Agency version for every peer-based extension", () => {
    expect(packageContract.dependencies["@absolutejs/agent-conformance"]).toBe(
      "^0.17.0",
    );
    expect(packageContract.dependencies["@absolutejs/agency"]).toBe("^0.9.0");
    expect(packageContract.dependencies["@absolutejs/a2a"]).toBe("^0.6.0");
    expect(packageContract.dependencies["@absolutejs/agent-control"]).toBe(
      "^0.8.1",
    );
    expect(packageContract.dependencies["@absolutejs/manifest"]).toBe(
      "^0.10.0",
    );
    expect(packageContract.dependencies["@absolutejs/mcp"]).toBe("^0.38.0");
    expect(packageContract.dependencies["@absolutejs/policy"]).toBe("^0.6.0");
    expect(packageContract.dependencies["@absolutejs/wallet"]).toBe("^0.14.0");

    const versions = new Set(
      [...lock.matchAll(/@absolutejs\/agency@(\d+\.\d+\.\d+)/g)].map(
        (match) => match[1],
      ),
    );
    expect([...versions]).toEqual(["0.9.0"]);
    expect(lock).not.toMatch(/"[^"]+\/@absolutejs\/agency":/);
  });

  test("shares the nominal Execution and Auth runtimes with facade consumers", () => {
    expect(
      packageContract.dependencies["@absolutejs/execution"],
    ).toBeUndefined();
    expect(packageContract.devDependencies["@absolutejs/execution"]).toBe(
      "0.18.0",
    );
    expect(packageContract.peerDependencies["@absolutejs/execution"]).toBe(
      ">=0.18.0 <0.19.0",
    );
    expect(lock).not.toMatch(/"[^"]+\/@absolutejs\/execution":/);

    expect(packageContract.dependencies["@absolutejs/auth"]).toBeUndefined();
    expect(packageContract.devDependencies["@absolutejs/auth"]).toBe("0.113.0");
    expect(packageContract.peerDependencies["@absolutejs/auth"]).toBe(
      ">=0.111.0 <0.114.0",
    );
    expect(lock).not.toMatch(/"[^"]+\/@absolutejs\/auth":/);
  });
});

test("MCP facade exports checkout factories from the installed artifact", async () => {
  const mcp = await import("../src/mcp");
  expect(typeof mcp.createCheckoutHandoffTool).toBe("function");
  expect(typeof mcp.createPurchaseStatusTool).toBe("function");
});

test("MCP facade exports billing factories from the installed artifact", async () => {
  const mcp = await import("../src/mcp");
  expect(typeof mcp.createBillingReportTools).toBe("function");
  expect(typeof mcp.createBillingManagementTool).toBe("function");
});

test("MCP facade includes bundled billing Apps and immutable migrations", async () => {
  const mcp = await import("../src/mcp");
  const apps = mcp.createBillingApps();
  expect(Object.keys(apps.resources)).toHaveLength(3);
  expect(apps.resources["ui://absolute-billing/status.html"]?.html).toContain(
    '<script type="module">',
  );
  expect(mcp.mcpPostgresMigrations().map((row) => row.id)).toEqual([
    "mcp@0.10.1",
    "mcp@0.17.0",
  ]);
});

test("MCP facade exposes workflow tools and selection confirmation resources", async () => {
  const mcp = await import("../src/mcp");
  expect(typeof mcp.createWorkflowTools).toBe("function");
  expect(typeof mcp.createSetupSelectionTools).toBe("function");
  expect(typeof mcp.createActionWorkflowTools).toBe("function");
  expect(Object.keys(mcp.createWorkflowApps().resources)).toEqual([
    "ui://absolute-workflow/setup.html",
    "ui://absolute-workflow/action.html",
    "ui://absolute-workflow/selection.html",
    "ui://absolute-workflow/preview.html",
  ]);
});

test("facades expose durable background work from published packages", async () => {
  const mcp = await import("../src/mcp");
  const execution = await import("../src/execution");
  expect(typeof mcp.createBackgroundWorkTools).toBe("function");
  expect(typeof mcp.createBackgroundWorkResult).toBe("function");
  expect(typeof execution.runCheckpointedSteps).toBe("function");
});

test("the Agent facade exposes the complete adapter profile", async () => {
  const conformance = await import("../src/conformance");
  const execution = await import("../src/execution");
  expect(typeof execution.createEffectAdapterRegistry).toBe("function");
  expect(conformance.currentAgentCertification).toBeFunction();
  expect(conformance.executionAdapterSuites).toHaveLength(5);
  expect(conformance.passesExecutionAdapterConformance([])).toBe(false);
  expect(() => conformance.inspectAgentConformance([])).toThrow();
});

test("Agent exposes scoped recovery through the supported subpaths", async () => {
  expect(
    packageContract.dependencies["@absolutejs/agent-runtime"],
  ).toBeUndefined();
  expect(packageContract.devDependencies["@absolutejs/agent-runtime"]).toBe(
    "0.4.0",
  );
  expect(packageContract.peerDependencies["@absolutejs/agent-runtime"]).toBe(
    ">=0.4.0 <0.5.0",
  );
  expect(lock).not.toContain('/@absolutejs/agent-runtime"');
  const runtime = await import("../src/runtime");
  const execution = await import("../src/execution");
  const control = await import("../src/control");
  expect(runtime.migrateAgentRunOwner).toBeFunction();
  expect(execution.reviewCompensation).toBeFunction();
  expect(control.createAgentControlConsoleHandler).toBeFunction();
  expect(() =>
    execution.createAgentRuntimeEffectExecutor({
      authorize: async () => ({ actionId: "a", inputDigest: "d" }),
      store: execution.createMemoryEffectStore(),
    }),
  ).toThrow();
});

test("Sandbox facade requires scoped durable wiring and exposes Linux adapters", async () => {
  expect(packageContract.dependencies["@absolutejs/agent-sandbox"]).toBe(
    "^0.4.0",
  );
  const sandbox = await import("../src/sandbox");
  expect(sandbox.createManagedSandboxRuntime).toBeFunction();
  expect(sandbox.inspectSandboxHost).toBeFunction();
  expect(sandbox.createLinuxWorkspaceAdapter).toBeFunction();
  expect(sandbox.createLinuxProcessAdapter).toBeFunction();
  expect(sandbox.sandboxBinding).toBeFunction();
  expect(() =>
    sandbox.createAgentSandbox(
      {} as Parameters<typeof sandbox.createAgentSandbox>[0],
    ),
  ).toThrow();
});

test("Memory facade exposes reviewed cutover and versioned delivery", async () => {
  expect(packageContract.dependencies["@absolutejs/agent-memory"]).toBe(
    "^0.3.0",
  );
  const memory = await import("../src/memory");
  expect(memory.agentMemoryQuarantineSql()).toContain("quarantine");
  const service = memory.createAgentMemory({
    mode: "synthetic",
    epoch: "fixture3",
    verifyActor: () => true,
    authorize: () => true,
    store: memory.createMemoryAgentMemoryStore(),
  });
  expect(service.migrate).toBeFunction();
  await expect(
    service.sync({ tenantId: "t", agentId: "a", userId: "u" }),
  ).rejects.toThrow();
});

test("Inbox uses durable scoped delivery", async () => {
  expect(packageContract.dependencies["@absolutejs/agent-inbox"]).toBe(
    "^0.5.0",
  );
  const inbox = await import("../src/inbox");
  expect(inbox.agentInboxQuarantineSql()).toContain("quarantine");
  expect(
    inbox.createAgentInbox({
      actor: { tenantId: "t", userId: "u", agentId: "a" },
      mode: "synthetic",
      verifyActor: () => true,
      authorize: () => true,
      verifiers: {},
      store: inbox.createMemoryAgentInboxStore(),
    }).reconcile,
  ).toBeFunction();
});

test("Discovery and Trust expose live authorization and scoped evidence", async () => {
  expect(packageContract.dependencies["@absolutejs/agent-discovery"]).toBe(
    "^0.3.0",
  );
  expect(packageContract.dependencies["@absolutejs/agent-trust"]).toBe(
    "^0.3.0",
  );
  const discovery = await import("../src/discovery");
  const trust = await import("../src/trust");
  const registry = discovery.createAgentRegistry({
    store: discovery.createMemoryAgentRegistry(),
    authorize: () => false,
    verifier: { verify: async () => false },
    maxSignatureAgeMs: 5000,
  });
  expect(discovery.migrateAgentDiscovery).toBeFunction();
  await expect(
    registry.resolveDelegation({
      id: "unknown",
      scope: { tenantId: "t", userId: "u", agentId: "a", runId: "r" },
      capability: "read",
      type: "http",
      endpoint: "https://example.org",
      digest: "digest",
      version: "1",
    }),
  ).rejects.toThrow();
  expect(trust.agentProofBinding).toBeFunction();
  expect(trust.AGENT_ACTION_POLICY.requireVerifiedProof).toBe(true);
});

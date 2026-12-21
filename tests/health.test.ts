import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createMemoryEffectStore } from "@absolutejs/execution";
import type { SpendMandate } from "@absolutejs/wallet";
import {
  createAgentPurchaseOrchestrator,
  createMemoryAgentPurchaseIntentStore,
  type AgentPurchaseIntentStore,
} from "../src/commerce";
import {
  clearAgentHealthLog,
  createAgentHealthChecks,
  type AgentHealthSuiteOptions,
} from "../src/health";

beforeEach(() => clearAgentHealthLog());
afterEach(() => clearAgentHealthLog());

const input = (purchaseId = "purchase-1") => ({
  actionId: "action-1",
  adapterId: "commerce.test",
  agentId: "agent-1",
  allowanceId: "allowance-1",
  amountMinor: 1299,
  currency: "USD",
  effect: "purchase.create",
  expiresAt: "2030-01-01T00:00:00.000Z",
  handler: "adapter:commerce.test",
  idempotencyKey: `checkout-${purchaseId}`,
  installationId: `installation-${purchaseId}`,
  merchantId: "merchant-1",
  ownerId: "owner-1",
  payload: { sku: "sku-1" },
  purchaseId,
  tenantId: "tenant-1",
});

type Orchestrator = Parameters<typeof createAgentPurchaseOrchestrator>[0];

const setup = (overrides: Partial<Orchestrator> = {}) => {
  const effects = createMemoryEffectStore();
  const store = createMemoryAgentPurchaseIntentStore();
  const wallet: Orchestrator["wallet"] = {
    cancelSpend: async () => ({}),
    requestSpend: async (request, options) => {
      const mandate: SpendMandate = {
        ...request,
        bindingDigest: "binding",
        createdAt: "2026-01-01T00:00:00.000Z",
        mandateId: options?.mandateId ?? "generated",
        reservationId: "reservation-1",
        signature: "signature",
        status: "active",
      };
      return { mandate };
    },
  };
  const orchestrator = createAgentPurchaseOrchestrator({
    effects: {
      enqueue: effects.enqueue,
      getByIdempotencyKey: effects.getByIdempotencyKey,
    },
    installations: {
      disable: async () => {},
      enable: async () => {},
      put: async () => ({}) as never,
    },
    store,
    wallet,
    ...overrides,
  });
  return { orchestrator, store };
};

const run = async (name: string, options: AgentHealthSuiteOptions = {}) => {
  const check = createAgentHealthChecks({
    a2a: false,
    exchange: false,
    graceMs: 0,
    mcp: false,
    wallet: false,
    webmcp: false,
    ...options,
  }).find((entry) => entry.name === name);
  if (!check) throw new Error(`no check ${name}`);
  return check.check();
};

describe("agent health", () => {
  test("one call carries agent's checks and the composed packages'", () => {
    const names = createAgentHealthChecks({
      purchases: createMemoryAgentPurchaseIntentStore(),
    }).map((check) => check.name);
    expect(names.slice(0, 5)).toEqual([
      "agent_purchase_store",
      "agent_purchase_wallet",
      "agent_purchase_installations",
      "agent_purchase_effects",
      "agent_purchases_stranded",
    ]);
    for (const prefix of [
      "mcp_",
      "wallet_",
      "a2a_",
      "webmcp_",
      "agent_exchange_",
    ])
      expect(names.some((name) => name.startsWith(prefix))).toBe(true);
    const own = createAgentHealthChecks({
      a2a: false,
      exchange: false,
      mcp: false,
      wallet: false,
      webmcp: false,
    }).map((check) => check.name);
    expect(own).toEqual([
      "agent_purchase_store",
      "agent_purchase_wallet",
      "agent_purchase_installations",
      "agent_purchase_effects",
    ]);
    expect(new Set(names).size).toBe(names.length);
  });

  test("a purchase records the store, wallet, installations and queue", async () => {
    const { orchestrator } = setup();
    await orchestrator.submit(input());
    for (const name of [
      "agent_purchase_store",
      "agent_purchase_wallet",
      "agent_purchase_installations",
      "agent_purchase_effects",
    ])
      expect(await run(name)).toMatchObject({ status: "pass" });
    expect((await run("agent_purchase_effects")).observed).toMatchObject({
      failures: 0,
    });
  });

  test("a wallet refusal isn't an outage; a wallet that can't be reached is", async () => {
    const refusing = setup({
      wallet: {
        cancelSpend: async () => ({}),
        requestSpend: async () => {
          throw new Error("wallet: allowance not found");
        },
      },
    });
    await expect(refusing.orchestrator.submit(input())).rejects.toThrow();
    expect((await run("agent_purchase_wallet")).observed).toMatchObject({
      failures: 0,
    });
    const down = setup({
      wallet: {
        cancelSpend: async () => ({}),
        requestSpend: async () => {
          throw Object.assign(new Error("connect failed"), {
            code: "ECONNREFUSED",
          });
        },
      },
    });
    for (const id of ["a", "b", "c"])
      await expect(down.orchestrator.submit(input(id))).rejects.toThrow();
    expect(await run("agent_purchase_wallet")).toMatchObject({
      message: expect.stringContaining("it can't be reached"),
      status: "fail",
    });
  });

  test("missing purchase tables fail the store at once", async () => {
    const memory = createMemoryAgentPurchaseIntentStore();
    const store: AgentPurchaseIntentStore = {
      ...memory,
      get: async () => {
        throw Object.assign(new Error('relation "purchases" does not exist'), {
          code: "42P01",
        });
      },
    };
    await expect(
      setup({ store }).orchestrator.submit(input()),
    ).rejects.toThrow();
    expect((await run("agent_purchase_store")).status).toBe("fail");
  });

  test("works with frozen dependencies", async () => {
    const { orchestrator } = setup({
      store: Object.freeze(createMemoryAgentPurchaseIntentStore()),
      installations: Object.freeze({
        disable: async () => {},
        enable: async () => {},
        put: async () => ({}) as never,
      }),
    });
    await expect(orchestrator.submit(input())).resolves.toMatchObject({
      status: "enqueued",
    });
  });

  test("a purchase stopped after approval is stranded once it sits", async () => {
    let clock = 1_000_000;
    const failing = setup({
      installations: {
        disable: async () => {},
        enable: async () => {},
        put: async () => {
          throw new Error("adapter registry unavailable");
        },
      },
      now: () => clock,
    });
    await expect(failing.orchestrator.submit(input())).rejects.toThrow();
    const options = { now: () => clock, purchases: failing.store };
    expect(await run("agent_purchases_stranded", options)).toMatchObject({
      status: "pass",
    });
    clock += 16 * 60_000;
    expect(await run("agent_purchases_stranded", options)).toMatchObject({
      message:
        "1 purchase stopped after its spend was approved and has sat unfinished for over 15 min",
      observed: { mandate_ready: 1, stranded: 1 },
      status: "warn",
    });
  });

  test("an unreadable purchase store warns instead of passing", async () => {
    expect(
      await run("agent_purchases_stranded", {
        purchases: {
          list: async () => {
            throw new Error("down");
          },
        },
      }),
    ).toMatchObject({ status: "warn" });
  });
});

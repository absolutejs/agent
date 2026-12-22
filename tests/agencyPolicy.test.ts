import { expect, test } from "bun:test";
import {
  allowAllPolicy,
  createAgency,
  createMemoryAgencyResults,
  createMemoryAgencyStore,
} from "../src/actions";
import { createMemoryPolicyStore, createPolicyEngine } from "../src/policy";
test("a reviewed policy change invalidates a lease even if both versions allow the action", async () => {
  const tenantId = "tenant";
  const engine = createPolicyEngine({
    tenantId,
    authorize: () => true,
    store: createMemoryPolicyStore(),
    adapters: { local: { evaluate: async () => ({ allowed: true }) } },
  });
  const activate = async (expectedRevision: number) => {
    const draft = await engine.draft({
      policyId: "send",
      createdBy: "owner",
      provider: "local",
      source: { version: expectedRevision + 1 },
    });
    expect(
      await engine.activate("send", draft.version, {
        expectedRevision,
        digest: draft.digest,
        operator: "reviewer",
        reason: "reviewed",
        evidence: "audit",
      }),
    ).toBe(true);
  };
  await activate(0);
  const agency = createAgency({
    tenantId,
    authorize: () => true,
    results: createMemoryAgencyResults(),
    store: createMemoryAgencyStore(),
    policy: allowAllPolicy(),
    policyRevision: () => engine.revision("send"),
  });
  const {
    action: { actionId },
  } = await agency.request({
    actor: { userId: "owner", agentId: "agent", scopes: ["send"] },
    idempotencyKey: "message-1",
    resource: { type: "message", id: "one" },
    action: "send",
    effects: ["send"],
  });
  const stale = await agency.issueLease(actionId);
  await activate(1);
  let calls = 0;
  const dispatch = { executor: "worker", run: () => ({ sent: ++calls }) };
  await expect(agency.execute({ ...stale, ...dispatch })).rejects.toThrow();
  await expect(agency.issueLease(actionId)).rejects.toThrow();
  expect(calls).toBe(0);
  await agency.approve({
    actionId,
    approvedBy: "owner",
    approvedUntil: Date.now() + 60000,
  });
  for (let i = 0; i < 2; i++)
    expect(
      (
        await agency.execute({
          ...(await agency.issueLease(actionId)),
          ...dispatch,
        })
      ).result,
    ).toEqual({ sent: 1 });
  expect(calls).toBe(1);
});

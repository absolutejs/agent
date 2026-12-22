import { test, expect } from "bun:test";
import {
  createAgentReputation,
  createMemoryAgentReputationStore,
  createReputationGate,
} from "@absolutejs/agent-reputation";
import {
  createAgentCertification,
  executionAdapterSuites,
  conformanceSuites,
} from "../src/conformance";
import {
  createEffectAdapterExecutionHandler,
  createEffectAdapterRegistry,
  createMemoryEffectAdapterRegistryStore,
  createEffectAdapterInstallationRegistry,
  createMemoryEffectAdapterInstallationStore,
  effectAdapterExecutionInputDigest,
  type EffectAdapterDescriptor,
} from "../src/execution";

test("current certification and reputation are independent requirements", async () => {
  const adapterId = "simulation",
    version = "1.0.0",
    tenantId = "tenant",
    effect = "simulation.complete",
    installationId = "simulation-one";
  const descriptor: EffectAdapterDescriptor = {
    adapterId,
    version,
    title: "Simulation",
    compensation: { supported: false },
    credentialBindings: [],
    destinations: [],
    effects: [effect],
    idempotency: { scope: "tenant-effect", supported: true },
    reconciliation: { mode: "manual" },
    spendAuthority: { canSpend: false, currencies: [], requiresMandate: false },
  };
  let approved = true,
    sends = 0;
  let expected = "";
  const adapters = createEffectAdapterRegistry({
    store: createMemoryEffectAdapterRegistryStore(),
    verifyEvidence: async (c) => approved && c.certificate.digest === expected,
  });
  const descriptorDigest = await adapters.register(descriptor);
  const evidenceReference = "drill:fixture",
    expiresAt = new Date(Date.now() + 60000).toISOString();
  const reports = executionAdapterSuites.map((suite) => {
    const results = conformanceSuites[suite]!.map((name) => ({
      name,
      passed: true,
    }));
    return {
      suite,
      results,
      passed: results.length,
      failed: 0,
      observedAt: Date.now(),
    };
  });
  const certificate = await createAgentCertification({
    reports,
    expiresAt,
    subject: { name: adapterId, version, descriptorDigest },
    issuer: "fixture",
    evidenceReference,
  });
  expected = certificate.digest;
  await adapters.certify({
    adapterId,
    adapterVersion: version,
    certificate,
    descriptorDigest,
    evidenceReference,
  });
  await adapters.activate(adapterId);
  const installations = createEffectAdapterInstallationRegistry({
    adapters,
    store: createMemoryEffectAdapterInstallationStore(),
    verifyCredentialAlias: async () => false,
    verifyMandate: async () => false,
  });
  await installations.put({
    tenantId,
    installationId,
    adapterId,
    policy: {
      credentials: [],
      destinations: [],
      effects: [effect],
      spend: { currency: null, mandateId: null, maxMinorPerEffect: 0 },
    },
  });
  await installations.enable(tenantId, installationId);
  const ratings = createAgentReputation({
    tenantId,
    store: createMemoryAgentReputationStore(),
    authorize: () => true,
    verifyEvidence: () => true,
    maxAgeMs: 60000,
  });
  const reputation = createReputationGate({
    assess: ratings.assess,
    minimumScore: 60,
    minimumConfidence: 0.25,
    minimumIssuers: 1,
    minimumEvidence: 1,
    maxAssessmentAgeMs: 5000,
  });
  const handler = createEffectAdapterExecutionHandler({
    installations,
    reputation,
    driver: {
      adapterId,
      version,
      capabilities: {
        compensation: false,
        idempotency: true,
        reconciliation: "manual",
      },
      execute: async () => {
        sends++;
        return { ok: true };
      },
    },
    resolveCredential: async () => null,
  });
  const input = { installationId, effect, payload: {} },
    inputDigest = await effectAdapterExecutionInputDigest(input);
  const send = () =>
    handler.execute(input, {
      tenantId,
      inputDigest,
      idempotencyKey: crypto.randomUUID(),
      actionId: "action",
      effectId: "effect",
      signal: new AbortController().signal,
    });
  await expect(send()).rejects.toThrow("reputation");
  await ratings.record({
    tenantId,
    subject: adapterId,
    version,
    descriptorDigest,
    scope: effect,
    issuer: "fixture",
    issuedAt: new Date().toISOString(),
    expiresAt,
    source: "events",
    eventId: "one",
    receiptDigest: "sha256:" + "a".repeat(64),
    kind: "receipt",
    evidenceId: "example",
    confidence: 1,
    value: 1,
  });
  await send();
  const review = {
    operator: "reviewer",
    reason: "manual check",
    evidence: "ticket",
  };
  await ratings.dispute("example", review);
  await expect(send()).rejects.toThrow("reputation");
  await ratings.restore("example", review);
  approved = false;
  await expect(send()).rejects.toThrow();
  expect(sends).toBe(1);
});

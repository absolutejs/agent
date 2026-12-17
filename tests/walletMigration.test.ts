import { test, expect } from "bun:test";
import {
  createMemoryWalletStore,
  createWallet,
  inspectWalletFundingPolicy,
  inspectWalletFunding,
  type WalletStore,
} from "../src/wallet";
test("Agent rejects legacy funding and uses the migrated transaction boundary for replay", async () => {
  const native = createMemoryWalletStore();
  for (const id of ["buyer", "clearing"]) {
    await native.createAccount({
      id,
      currency: "USD",
      ownerId: id,
      status: "active",
      createdAt: new Date().toISOString(),
      allowNegative: id === "clearing",
    });
  }
  const legacy: WalletStore = { ...native, atomicFundingPolicy: undefined };
  const input = {
    accountId: "buyer",
    clearingAccountId: "clearing",
    amountCents: 1000,
    idempotencyKey: "event-1",
    paymentRef: "payment-1",
    kind: "funding" as const,
  };
  const before = createWallet(legacy);
  expect(inspectWalletFundingPolicy(legacy).outcome).toBe("unsupported");
  await expect(before.fund(input)).rejects.toThrow("atomic funding required");
  await expect(before.applyFundingEvent(input)).rejects.toThrow(
    "atomic funding required",
  );
  expect(await native.history("buyer")).toHaveLength(0);
  // Test adapter for sequential calls only. Database implementations must also lock and roll back.
  let calls = 0;
  const migrated: WalletStore = {
    ...legacy,
    withFundingTransaction: async (scope, run) => {
      calls++;
      expect(scope).toEqual({
        accountId: "buyer",
        clearingAccountId: "clearing",
        idempotencyKey: "event-1",
      });
      return run(native);
    },
  };
  const wallet = createWallet(migrated);
  expect(inspectWalletFundingPolicy(migrated).outcome).toBe("transaction");
  const first = await wallet.applyFundingEvent(input);
  expect((await wallet.applyFundingEvent(input)).transaction.id).toBe(
    first.transaction.id,
  );
  await expect(
    wallet.applyFundingEvent({ ...input, amountCents: 2000 }),
  ).rejects.toThrow();
  expect(calls).toBe(3);
  expect((await inspectWalletFunding(migrated, input)).outcome).toBe("matched");
  expect(await native.history("buyer")).toHaveLength(1);
  expect((await native.snapshot("buyer"))?.balanceCents).toBe(1000);
  expect((await native.snapshot("clearing"))?.balanceCents).toBe(-1000);
});

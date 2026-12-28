# @absolutejs/agent

The production-grade, provider-neutral agent stack for AbsoluteJS.

This is the cohesive entry point, not another agent runtime. Each engine remains
independently installable and replaceable; this package provides one documented
golden path, typed subpath exports, production-readiness checks, and an
AbsoluteJS manifest that lets coding agents discover the whole stack.

The facade is the single Agency runtime owner. A2A, MCP, Agent Control, Wallet,
and other extensions declare Agency as a required peer, externalize it from
their builds, and test a conservative compatibility window. The facade installs
the matching real Agency dependency, so one application cannot silently create
parallel action types or ledgers.

```ts
import { assertProductionReady, defineAgentStack } from "@absolutejs/agent";
import { createAgentRuntime } from "@absolutejs/agent/runtime";
import { createAgency } from "@absolutejs/agent/actions";

const stack = defineAgentStack([
  { capability: "durability", instance: runtime, name: "runtime" },
  { capability: "authorization", instance: agency, name: "actions" },
] as const);

await assertProductionReady(stack); // fails until every production concern is wired
```

## Stable subpaths

- `@absolutejs/agent/auth` — native auth.md registration, ID-JAG, scoped delegation
- `@absolutejs/agent/actions` — terminal approvals/rejections, leases, receipts,
  kill switches, handoffs
- `@absolutejs/agent/runtime` — durable runs, checkpoints, budgets, effects
- `@absolutejs/agent/sandbox` — deny-by-default HTTP, filesystem, and process grants
- `@absolutejs/agent/trust` — provenance, taint propagation, safe context and sinks
- `@absolutejs/agent/memory` — scoped, authorized, erasable durable memory
- `@absolutejs/agent/inbox` — verified webhooks, schedules, retries, dead letters
- `@absolutejs/agent/discovery` — signed well-known documents, cards, text, sitemaps, registry
- `@absolutejs/agent/execution` — certified tenant adapter installations, transactional outbox, retries, signed provider evidence ingestion, reconciliation, compensation
- `@absolutejs/agent/exchange` — experimental, model-blind sensitive-value exchange with explicit one-time or signed standing-mandate approval, single-use leases, authenticated E2EE, replay defense, revocation, and redacted receipts
- `@absolutejs/agent/mcp`, `/a2a`, `/arazzo`, and `/webmcp` — open interoperability, workflow, and browser transports
- `@absolutejs/agent/policy` — versioned policy and AuthZEN adapters
- `@absolutejs/agent/wallet` — reservations, idempotent settlement, spending policy
- `@absolutejs/agent/control` — operator inventory, revoke, restore, kill switches
- `@absolutejs/agent/conformance` — adversarial protocol and action suites
- `@absolutejs/agent/health` — health checks for Agent and the packages it composes

The package deliberately does not introduce an Absolute-only wire protocol.
Applications expose standard MCP, A2A, OAuth, RFC 9728/RFC 8414, auth.md, and
AuthZEN surfaces while Absolute supplies provider-neutral implementation seams.

`/auth.md` is the open auth.md registration profile's conventional discovery
route. Absolute Auth generates it from the application's authoritative OAuth
metadata and implements the flow natively; it is not a WorkOS adapter and does
not require a WorkOS service.

## One authenticated delegation

`createAuthAgencyDelegationAuthority()` bridges the delegation already verified
by Absolute Auth directly into Agency. Put an
`authAgencyAuthorizationDetail()` in the Auth grant to bind its audience,
canonical actions, effects, resource types, and optional resource IDs. Agency
then re-reads that same grant before an action request, lease, and execution;
there is no second grant ID or shadow state to synchronize.

## Doctor readiness

Run `absolute doctor --agent --production` for offline checks. In trusted application code, call `inspectAgentReadiness(stack)` from `@absolutejs/agent` and write its JSON to a private file. Run `absolute doctor --agent --evidence agent.json` within one minute. The helper uses the same evaluator as `stack.readiness()`. It calls each configured readiness hook once and propagates errors to the caller. Hooks may access live services. Only a literal true from a hook explicitly verifies a capability. Components without a hook still satisfy the existing stack readiness contract and appear as unchecked in Doctor unless another hook verifies the capability.

## Health checks

`@absolutejs/agent/health` gives one list of checks for `@absolutejs/health`
(an optional peer): Agent's own plus those of MCP, Wallet, A2A, WebMCP and
Agent Exchange.

```ts
import { createHealthChecker } from "@absolutejs/health";
import { createAgentHealthChecks } from "@absolutejs/agent/health";

const checker = createHealthChecker({
  checks: createAgentHealthChecks({
    purchases: purchaseStore, // finds purchases stranded after approval
    webmcp: false, // leave out packages the app doesn't use
  }),
});
```

| Check                          | Fails when                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `agent_purchase_store`         | The purchase store keeps failing. Missing tables fail at once.                                                      |
| `agent_purchase_wallet`        | Requesting or cancelling spend keeps failing. A wallet refusal (`wallet: ...`) doesn't count.                       |
| `agent_purchase_installations` | Installing or enabling a purchase's effect adapter keeps failing.                                                   |
| `agent_purchase_effects`       | Queueing approved purchases keeps failing.                                                                          |
| `agent_purchases_stranded`     | Warns when purchases whose spend was approved have sat unqueued past `strandedAfterMs` (15 min). Needs `purchases`. |

`createAgentPurchaseOrchestrator` records its calls; nothing to wire. A
stranded purchase finishes when the same purchase is submitted again, or is
released by cancelling its spend. Each composed package takes its own options
(`mcp`, `wallet`, `a2a`, `webmcp`, `exchange`) or `false`. Options for Agent's
own checks: `windowMs`, `failAfter`, `graceMs`, `exclude`, `describe`,
`group`; `group` and `now` pass through to the composed packages.

## Migrating to 0.40

Upgrade the Execution peer to 0.16.x before enabling new workers. Use Agent Conformance 0.16.x to rerun all five adapter suites and reissue signed evidence. Review registry inventory in staging first. Existing active adapters with partial reports lose authorization until recertified. Drain workers running older versions before resuming traffic.

## Migrating wallet funding to Agent 0.41

Agent now re-exports Wallet 0.12. Upgrade direct Wallet dependencies together and inspect custom stores with inspectWalletFundingPolicy before enabling funding. Existing built-in stores supply atomic funding. For a custom store implement withFundingTransaction using one database transaction, locking both accounts and the idempotency key. Roll back if the callback throws. Use postgresFundingTransaction with a transaction-bound store where appropriate. Only declare atomicFundingPolicy when the store itself enforces policy, replay checks and journal writes atomically.

Exercise direct funding and signed provider delivery in staging. Verify that replay returns the original transaction, conflicting input fails and failed writes leave both account balances unchanged. Keep funding paused on unsupported stores. The capability report alone cannot prove database isolation.

## Migrating to Agent 0.43

The MCP entry point now re-exports MCP 0.37. Classify each tool and supply trusted authorizeWrite on servers and authorizeTool on clients. Provision Reliability 0.2.3 TOOL_LEDGER_SCHEMA_SQL and protected result storage before accepting writes. Keep Agency policies in place. Drain older task workers before adopting atomic claims and cancellation requests. See the [MCP migration guide](https://github.com/absolutejs/mcp#migrating-to-037).

## Migrating to 0.44

The a2a and webmcp subpaths now expose A2A 0.5 and WebMCP 0.4. Configure explicit classification, authenticated tenant and caller scope, approved A2A origins and separate durable write grants on both sides. Use the WebMCP server for passkey-approved external writes. Restrict local UI handlers to transient display changes. See the migration sections in [A2A](https://github.com/absolutejs/a2a#migrating-to-05) and [WebMCP](https://github.com/absolutejs/webmcp#migrating-to-04).

The migration journal preserves a2a@0.2.2 and adds a2a@0.5.0. Apply Reliability TOOL_LEDGER_SCHEMA_SQL separately. Review and migrate existing task owners explicitly before restarting workers. Retain original Agent Exchange messages and business keys across delivery retries.

## Migrating to 0.45

Install @absolutejs/agent-runtime 0.4.x as a shared peer so Agent and Execution recognize the same cancellation and deferral errors. Upgrade the Execution peer to 0.17.1 or later in 0.17. Reconcile any cancellations that reached an unknown effect on 0.17.0. Stop older workers and reconcile legacy in-flight effects, compensation and operation keys against provider evidence. Keep historical migration checksums intact. Verify tenant and user ownership and use migrateAgentRunOwner on incomplete Runtime rows before resuming. Never infer ownership from a run ID.

Runtime 0.4 requires driverSpend for each step and a durable executor with submit, lookup and cancel. Bind paid steps to durable Billing policies using the supplied billingRunId. Verify missing transitions through recoverDriver. Pass the verified tenantId and userId to list, inspect and cancel. Execution workers and compensation require authorizeDispatch, live revocation checks and a fresh grant following verified non-application.

Control 0.8 requires authorizeMutation on every live surface. Bind the grant to the verified operator, tenant and stable business intent. Use Reliability's PostgreSQL tool ledger and protected result storage. Verify target ownership and evidence in data.decideRun. A cancellation request only signals active work. Resolve unknown effects and compensations against the exact attempt before closing the run. See the individual packages for migration and recovery examples.

## Migrating to 0.46

The sandbox subpath now re-exports [Sandbox 0.3](https://github.com/absolutejs/agent-modules/tree/main/sandbox). Fence older workers, retire grants and reconcile all open keys before applying the Sandbox PostgreSQL schema. Supply authenticated scope, protected results, a host authorization, a live revocation check and an explicit JSON output projector. Standalone paid calls use Billing. Under a paid Execution handler, approve the exact sandbox action digest and share its permit using the execution classification.

Use the pinned Egress adapter for HTTPS. For Linux, build the workspace helper from the Sandbox package and configure an audited image by digest for isolated process jobs. Keep process containers separate from tenant files and schedule expired-container cleanup. The memory store and fixture transports require synthetic mode. Run Doctor 0.69 with --agent --production and review the operator recovery procedure before rollout.

## Migrating to 0.47

The sandbox entry now exports Sandbox 0.4. Use inspectSandboxHost and
createManagedSandboxRuntime from @absolutejs/agent/sandbox. Run the host
probe under the supervisor account before enabling traffic. Provision a
fresh private state directory, verify old ownership before offline import,
bind grants to runtime.image and await runtime.close() at shutdown. Docker
requires the configured runtime and native architecture. KVM requires a
separately pinned Linux kernel. Continue using durable operation receipts.

## Migrating to 0.48

The memory entry now re-exports Agent Memory 0.3. Follow the
[offline cutover guide](https://github.com/absolutejs/agent-modules/tree/main/memory)
before enabling writes. Use a fresh request epoch, verify the actor and scope,
configure live encryption and bounded expiry, and authorize administration
separately. Supply both expectedId and expectedVersion on updates. Drain
versioned index changes via sync and verify cleanup after erasure.

### Memory journal correction in 0.48.1

Use 0.48.1 or later for database cutover. Version 0.48.0 reused the retired
agent-memory@0.1.0 journal ID with the new SQL. The runner now verifies both
known historical checksums, preserves the original journal and records
agent-memory@0.3.0 separately. Unknown digests still block migration.
The schema step never imports data. Review and quarantine prior requests
and complete the offline import before enabling readers or writers.

## Upgrading Inbox in Agent 0.49

Stop old workers and intake. The migration runner verifies the original journal and creates the separate Inbox 0.5 schema. It leaves earlier data untouched. Review ownership and outstanding deliveries, then run `agentInboxQuarantineSql()` from `@absolutejs/agent/inbox` offline before enabling traffic. Re-register approved triggers with verified streams and future schedule times. Configure live authorization, a protected codec, regular expiry sweeps and reviewed recovery. Use Runtime lookup for uncertain starts. Follow the [Inbox migration guide](https://github.com/absolutejs/agent-modules/tree/main/inbox) for custom schemas and missing history.

## Agent 0.50 migration

The discovery and trust subpaths now require 0.3. Stop registry writers and run the [reviewed offline cutover](https://github.com/absolutejs/agent-modules/tree/main/discovery). Publish approved descriptors with fresh signatures. Check the exact descriptor, endpoint, capability and caller with resolveDelegation before dispatch. The public registry moved to [v2 snapshots](https://absolutejs.github.io/agents/v2/agents/index.json).

Use [scoped Trust evidence](https://github.com/absolutejs/agent-modules/tree/main/trust) for every policy check. Reissue reviewed proofs bound to the content digest, labels, sink and authenticated scope. Consume the returned snapshot. Keep external and model-derived text in data segments.

## Upgrade to 0.51

Use Execution 0.18.x with Agent Conformance 0.17.x. This replaces earlier adapter upgrade instructions. Stop older writers first. Retain historical effects for lookup and review. Custom registry and installation stores must compare updatedAt on each save, accept null only on insert and reject stale writes. Rerun every required suite against the exact installed descriptor and independently verify the original test times, issuer, reference, expiry and revocation on each authorization.

For optional reputation gating install @absolutejs/agent-reputation 0.5 directly. Review 0.4 evidence offline and import only independently verified events. Pass createReputationGate as reputation to createEffectAdapterExecutionHandler from @absolutejs/agent/execution. This gates new effects and compensation. Keep read-only reconciliation available during review.

## Migration to 0.52.0

Use Agency 0.9 with a tenant-bound instance, operation authorization, trusted live policy revision and protected results. Review legacy pending actions offline and reissue approvals. Reuse a stable business key and exact inputs. Never automatically resubmit uncertain work. Upgrade Policy to 0.6, review tenant sources and activate by expected revision. Provide businessKey callbacks to A2A, MCP and WebMCP.

## Migration to 0.53.0

Upgrade Exchange to 0.8 and migrate all adapters. Configure verified tenant and caller guards, exact preparation, protected ledgers and live revocation checks. Quarantine historical receipts, reissue approvals and review uncertain operations before enabling traffic. The synthetic mode is only for offline tests. See the Agent Exchange 0.8 migration guide for review and recovery.

## Apps that may not create schemas

On a shared database an app usually owns one schema and may not make more. Put
the whole stack in the connection's own schema instead, and give each store the
same prefix:

```ts
import {
  agentPostgresPrefixes,
  applyAgentPostgresMigrations,
} from "@absolutejs/agent/migrations";

await applyAgentPostgresMigrations(client, { prefixed: true });
// and `namespace: agentPostgresPrefixes.agency` when you create Agency's store
```

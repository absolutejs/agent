/**
 * `@absolutejs/agent/health` — the health checks of Agent and of the
 * packages it composes, for `@absolutejs/health`. Each check is described, so
 * a status page can import it.
 *
 *   const checker = createHealthChecker({
 *     checks: createAgentHealthChecks({
 *       purchases: purchaseStore, // finds purchases stranded after approval
 *       webmcp: false, // leave out packages the app doesn't use
 *     }),
 *   });
 *
 * One call gives Agent's own checks (the purchase orchestrator's store,
 * wallet, installation and effect-queue calls, and purchases stranded after
 * their spend was approved) plus the checks of MCP, Wallet, A2A, WebMCP and
 * Agent Exchange, each with its own options or `false` to leave it out.
 * Nothing to wire: `createAgentPurchaseOrchestrator` records each call.
 * Messages name dependencies, methods and outcome kinds only: never a
 * purchase, tenant, merchant or amount.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
  HealthStatus,
} from "@absolutejs/health";
import {
  createA2aHealthChecks,
  type A2aHealthOptions,
} from "@absolutejs/a2a/health";
import {
  createAgentExchangeHealthChecks,
  type AgentExchangeHealthOptions,
} from "@absolutejs/agent-exchange/health";
import {
  createMcpHealthChecks,
  type McpHealthOptions,
} from "@absolutejs/mcp/health";
import {
  createWalletHealthChecks,
  type WalletHealthOptions,
} from "@absolutejs/wallet/health";
import {
  createWebMcpHealthChecks,
  type WebMcpHealthOptions,
} from "@absolutejs/webmcp/health";
import type {
  AgentPurchaseIntentStatus,
  AgentPurchaseIntentStore,
} from "./commerce";
import {
  agentCounts,
  agentHealthEvents,
  type AgentFailureKind,
  type AgentHealthEvent,
  type AgentHealthSeries,
} from "./healthLog";

export { clearAgentHealthLog, type AgentHealthEvent } from "./healthLog";

export type AgentHealthCheckName =
  | "agent_purchase_store"
  | "agent_purchase_wallet"
  | "agent_purchase_installations"
  | "agent_purchase_effects"
  | "agent_purchases_stranded";

export type AgentHealthOptions = {
  /** Suggested status page heading, for checks you make public. */
  group?: string;
  /** The window failures are counted over. Default 15 min. */
  windowMs?: number;
  /** Failures in a row, with no success between, that fail a check. Default 3. */
  failAfter?: number;
  /** After the checks are created, how long a failing check passes (with
   *  `observed.wouldBe`). Default 2 min. */
  graceMs?: number;
  /** The purchase store, to find purchases stranded after their spend was
   *  approved. Without it, agent_purchases_stranded is left out. */
  purchases?: Pick<AgentPurchaseIntentStore, "list">;
  /** How long an approved purchase may sit unfinished before it counts as
   *  stranded. Default 15 min. */
  strandedAfterMs?: number;
  /** Leave out checks for parts the app doesn't use. */
  exclude?: readonly AgentHealthCheckName[];
  /** Per check: change its title, impact, audience, group or summary. */
  describe?: Partial<Record<AgentHealthCheckName, Partial<HealthDescription>>>;
  /** Clock, for tests. */
  now?: () => number;
};

export type AgentHealthSuiteOptions = AgentHealthOptions & {
  /** MCP's checks: its options, or `false` to leave them out. */
  mcp?: McpHealthOptions | false;
  /** Wallet's checks: its options, or `false` to leave them out. */
  wallet?: WalletHealthOptions | false;
  /** A2A's checks: its options, or `false` to leave them out. */
  a2a?: A2aHealthOptions | false;
  /** WebMCP's checks: its options, or `false` to leave them out. */
  webmcp?: WebMcpHealthOptions | false;
  /** Agent Exchange's checks: its options, or `false` to leave them out. */
  exchange?: AgentExchangeHealthOptions | false;
};

const SOURCE = "@absolutejs/agent";
/* Approved and unfinished: the spend mandate is active, nothing will run. */
const STRANDED: readonly AgentPurchaseIntentStatus[] = [
  "mandate_ready",
  "installation_ready",
];
const STRANDED_LIMIT = 100;
const MINUTE = 60_000;
const DEFAULT_WINDOW_MS = 15 * MINUTE;
const DEFAULT_GRACE_MS = 2 * MINUTE;
const DEFAULT_FAIL_AFTER = 3;
/* Half of them failing is broken, even when others get through. */
const BROKEN_SHARE = 0.5;
const ATTEMPTS_TO_JUDGE = 5;

/* Refused credentials or missing tables stop everything until fixed. */
const LASTING: readonly AgentHealthEvent["kind"][] = ["credentials", "schema"];
const REASONS: Partial<Record<AgentFailureKind, string>> = {
  invalid: ": it returns values the purchase can't use",
  busy: ": it is rate limiting or out of capacity",
  conflict: ": writes keep colliding",
  credentials: ": it refuses the app's credentials",
  down: ": it can't be reached",
  full: ": it is out of space",
  permission: ": it refuses the app's role",
  readonly: ": it only accepts reads",
  rejected: ": it refuses the request",
  schema: ": its tables are missing or out of date",
  timeout: ": it doesn't answer in time",
};

const verdict = (
  status: HealthStatus,
  message: string,
  observed?: Record<string, unknown>,
): CheckResult => ({ message, status, ...(observed && { observed }) });

const failuresInRow = (events: readonly AgentHealthEvent[]) =>
  events.slice(events.findLastIndex((event) => event.ok) + 1);

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;
const times = (count: number) => plural(count, "time", "times");

const reason = (events: readonly AgentHealthEvent[]) => {
  const [first] = events;
  return first &&
    first.kind !== "success" &&
    events.every((event) => event.kind === first.kind)
    ? (REASONS[first.kind] ?? "")
    : "";
};

const createAgentOwnHealthChecks = (options: AgentHealthOptions) => {
  const now = options.now ?? Date.now;
  const createdAt = now();
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const failAfter = options.failAfter ?? DEFAULT_FAIL_AFTER;
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  const excluded = new Set(options.exclude ?? []);
  const inWindow = `in the last ${Math.round(windowMs / MINUTE)} min`;

  const graced = (result: CheckResult): CheckResult =>
    result.status !== "pass" && now() - createdAt < graceMs
      ? verdict("pass", `Starting: ${result.message}`, {
          ...result.observed,
          wouldBe: result.status,
        })
      : result;

  const checks: HealthCheckDefinition[] = [];
  const add = (
    name: AgentHealthCheckName,
    description: Omit<HealthDescription, "impact"> &
      Partial<Pick<HealthDescription, "impact">>,
    check: () => CheckResult | Promise<CheckResult>,
  ) => {
    if (excluded.has(name)) return;
    const audience =
      options.describe?.[name]?.audience ?? description.audience ?? "team";
    checks.push({
      check: async () => graced(await check()),
      describe: {
        impact: "degraded",
        ...(options.group && audience === "public" && { group: options.group }),
        ...description,
        ...options.describe?.[name],
        audience,
        source: SOURCE,
      },
      kind: "readiness",
      name,
    });
  };

  /* Each part is judged by itself, so one that always fails can't hide behind
   * the others. */
  const judge = (
    series: AgentHealthSeries,
    words: { failed: string; working: string },
    settings: { quiet?: AgentFailureKind; share?: number } = {},
  ) => {
    const since = now() - windowMs;
    const tolerated = settings.share ?? 0;
    const events = agentHealthEvents(series).filter(
      (event) => event.at >= since,
    );
    const byPart = Map.groupBy(events, (event) => event.key);
    const parts = [...byPart].map(([key, own]) => {
      const counts = agentCounts(series, key, since);
      return {
        counts,
        failures: own.filter((event) => !event.ok),
        key,
        row: failuresInRow(own),
        share: counts.failed / Math.max(1, counts.failed + counts.ok),
      };
    });
    const worst = parts.toSorted((a, b) => b.row.length - a.row.length);
    const observed = {
      failing: parts
        .filter((part) => part.failures.length > 0)
        .map((part) => part.key),
      failures: parts.reduce((sum, part) => sum + part.counts.failed, 0),
      failuresInRow: worst[0]?.row.length ?? 0,
      successes: parts.reduce((sum, part) => sum + part.counts.ok, 0),
      windowMs,
    };
    const stays = worst.find(({ row }) => {
      const last = row.at(-1);
      return last !== undefined && LASTING.includes(last.kind);
    });
    if (stays)
      return verdict(
        "fail",
        `${words.failed}${reason(stays.row.slice(-1))}`,
        observed,
      );
    const [longest] = worst;
    if (longest && longest.row.length >= failAfter)
      return verdict(
        "fail",
        `${words.failed} ${times(longest.row.length)} in a row${reason(longest.row)}`,
        observed,
      );
    const message = (part: (typeof parts)[number]) =>
      `${words.failed} ${times(part.counts.failed)} ${inWindow}${reason(part.failures)}`;
    const broken = parts.find(
      ({ counts, share }) =>
        counts.failed + counts.ok >= ATTEMPTS_TO_JUDGE && share >= BROKEN_SHARE,
    );
    if (broken) return verdict("fail", message(broken), observed);
    // A quiet kind only counts in a row or as a broken share: anyone can
    // send one forged request.
    const some = parts.find(
      ({ failures, share }) =>
        failures.some((event) => event.kind !== settings.quiet) &&
        share >= tolerated,
    );
    if (some) return verdict("warn", message(some), observed);
    return verdict("pass", words.working, observed);
  };

  const part = (
    name: AgentHealthCheckName,
    series: AgentHealthSeries,
    description: Omit<HealthDescription, "impact"> &
      Partial<Pick<HealthDescription, "impact">>,
    words: { failed: string; working: string },
    settings?: { quiet?: AgentFailureKind },
  ) =>
    add(name, { impact: "partial_outage", ...description }, () =>
      judge(series, words, settings),
    );

  part(
    "agent_purchase_store",
    "purchases",
    {
      summary:
        "The purchase store fails, so purchases can't be saved, found or resumed. Missing tables fail at once.",
      title: "Agent purchase store",
    },
    {
      failed: "The purchase store failed",
      working: "The purchase store answers",
    },
  );

  part(
    "agent_purchase_wallet",
    "wallet",
    {
      summary:
        "Requesting or cancelling a purchase's spend fails. A wallet refusal (no allowance, over budget, awaiting approval) doesn't count; Wallet's own checks cover its ledger.",
      title: "Agent purchase spending",
    },
    {
      failed: "Requesting spend for purchases failed",
      working: "Purchase spending answers",
    },
  );

  part(
    "agent_purchase_installations",
    "installations",
    {
      summary:
        "Installing or enabling the effect adapter a purchase runs through fails, so approved purchases can't go ahead.",
      title: "Agent purchase installations",
    },
    {
      failed: "Installing purchase adapters failed",
      working: "Purchase adapters install",
    },
  );

  part(
    "agent_purchase_effects",
    "effects",
    {
      summary:
        "The effect queue fails, so approved purchases can't be queued to run.",
      title: "Agent purchase queue",
    },
    {
      failed: "Queueing purchases failed",
      working: "Purchases queue",
    },
  );

  /* A purchase whose spend was approved but that never reached the queue:
   * the mandate stays active and nothing runs until someone calls submit
   * again or cancels the spend. Read from the store, so it shows even when
   * the process that stopped is gone. */
  const store = options.purchases;
  if (store) {
    const strandedAfterMs = options.strandedAfterMs ?? DEFAULT_WINDOW_MS;
    add(
      "agent_purchases_stranded",
      {
        summary:
          "Purchases whose spend was approved stopped before they were queued, so their mandates stay active and nothing runs. Submitting the same purchase again finishes it; cancelling the spend releases it.",
        title: "Agent purchases stranded",
      },
      async () => {
        const cutoff = now() - strandedAfterMs;
        let found: Awaited<ReturnType<typeof store.list>>;
        try {
          found = (
            await Promise.all(
              STRANDED.map((status) =>
                store.list({ limit: STRANDED_LIMIT, status }),
              ),
            )
          ).flat();
        } catch {
          return verdict(
            "warn",
            "Couldn't read the purchase store to look for stranded purchases",
          );
        }
        const stranded = found.filter((intent) => intent.updatedAt <= cutoff);
        const observed = {
          stranded: stranded.length,
          strandedAfterMs,
          ...Object.fromEntries(
            STRANDED.map((status) => [
              status,
              stranded.filter((intent) => intent.status === status).length,
            ]),
          ),
        };
        if (stranded.length === 0)
          return verdict("pass", "No approved purchase is stranded", observed);
        const minutes = Math.round(strandedAfterMs / MINUTE);
        return verdict(
          "warn",
          `${plural(stranded.length, "purchase", "purchases")} stopped after ${stranded.length === 1 ? "its" : "their"} spend was approved and ${stranded.length === 1 ? "has" : "have"} sat unfinished for over ${minutes} min`,
          observed,
        );
      },
    );
  }

  return checks;
};

/** Agent's own checks plus those of the packages it composes. */
export const createAgentHealthChecks = (
  options: AgentHealthSuiteOptions = {},
): HealthCheckDefinition[] => {
  const { a2a, exchange, mcp, wallet, webmcp, ...own } = options;
  const shared = {
    ...(own.group === undefined ? {} : { group: own.group }),
    ...(own.now === undefined ? {} : { now: own.now }),
  };
  return [
    ...createAgentOwnHealthChecks(own),
    ...(mcp === false ? [] : createMcpHealthChecks({ ...shared, ...mcp })),
    ...(wallet === false
      ? []
      : createWalletHealthChecks({ ...shared, ...wallet })),
    ...(a2a === false ? [] : createA2aHealthChecks({ ...shared, ...a2a })),
    ...(webmcp === false
      ? []
      : createWebMcpHealthChecks({ ...shared, ...webmcp })),
    ...(exchange === false
      ? []
      : createAgentExchangeHealthChecks({ ...shared, ...exchange })),
  ];
};

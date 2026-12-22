import { expect, test } from "bun:test";
import { a2aOwnerKey } from "../src/a2a";
import { createWebMcpRegistry, createWebMcpTestContext } from "../src/webmcp";

test("Agent protocol entrypoints enforce tenant isolation and explicit UI policy", async () => {
  const owner = (tenantId: string) =>
    a2aOwnerKey({ tenantId, callerId: "caller" }, "key");
  expect(owner("one")).not.toBe(owner("two"));
  expect(() => owner("")).toThrow();
  const modelContext = createWebMcpTestContext();
  let calls = 0;
  const tool = {
    execution: "local-ui" as const,
    name: "preview",
    description: "Show local preview",
    inputSchema: {
      type: "object" as const,
      properties: {},
      additionalProperties: false,
    },
    execute: () => ++calls,
  };
  await expect(
    createWebMcpRegistry({ modelContext, allowUnreviewed: true }).register(
      tool,
    ),
  ).rejects.toThrow();
  expect(calls).toBe(0);
});

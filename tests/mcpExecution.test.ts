import { test, expect } from "bun:test";
import {
  dispatchMcp,
  createMemoryMcpTaskStore,
  type McpServerConfig,
} from "../src/mcp";
test("Agent enforces MCP write policy and exports atomic task claims", async () => {
  let calls = 0;
  const config: McpServerConfig<string> = {
    path: "/mcp",
    issuer: "https://fixture.invalid",
    serverInfo: { name: "agent", version: "1" },
    authorize: async () => ({ ok: true, caller: "u" }),
    tools: () => ({
      submit: {
        execution: "side-effect",
        description: "fixture",
        inputSchema: { type: "object" },
        handler: () => {
          calls++;
          return "sent";
        },
      },
    }),
  };
  const response = await dispatchMcp(config, "u", [], {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "submit", arguments: {} },
  });
  expect(await response.json()).toHaveProperty("error");
  expect(calls).toBe(0);
  expect(await createMemoryMcpTaskStore().claim("unknown")).toBe(false);
});

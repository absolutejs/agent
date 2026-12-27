import { expect, test } from "bun:test";

test("the execution setup entry builds for the browser", async () => {
  const built = await Bun.build({
    entrypoints: [`${import.meta.dir}/../src/executionSetup.ts`],
    target: "browser",
  });
  expect(built.success).toBe(true);
  const code = await built.outputs[0]!.text();
  expect(new Bun.Transpiler().scanImports(code)).toEqual([]);
  expect(code).toContain("effectAdapterWebhookCallbackPath");
});

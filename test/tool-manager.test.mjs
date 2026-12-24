import assert from "node:assert/strict";
import { test } from "node:test";
import { registerAgentToolsAsync, registerAgentTools } from "../dist/index.js";

const tool = {
  name: "reserve", title: "Reserve", description: "Request a reservation",
  inputSchema: { type: "object" }, outputSchema: { type: "boolean" },
  annotations: { consequentialHint: true, readOnlyHint: false },
  execute: async () => false,
};

test("ToolManager receives metadata, original executor and registration options", async t => {
  const calls = [];
  const manager = { async registerTool(...args) { assert.equal(this, manager); calls.push(args); } };
  const legacy = { registerTool() { assert.fail("wrong host"); } };
  t.mock.method(legacy, "registerTool");
  globalThis.window = { toolManager: manager };
  globalThis.document = { modelContext: legacy };
  const controller = new AbortController();
  const options = { signal: controller.signal, exposedTo: ["https://example.org"] };
  assert.equal((await registerAgentToolsAsync([tool], options)).registered, true);
  const { name, execute, ...naturalLanguageProperties } = tool;
  assert.deepEqual(calls, [[{
    name, execute,
    naturalLanguageProperties: {
      ...naturalLanguageProperties,
      annotations: { ...tool.annotations, effectHint: "consequential" },
    },
  }, { ...options, exposedToOrigins: options.exposedTo }]]);
  assert.equal(registerAgentTools([tool]).reason, "already_registered");
  controller.abort();
  assert.equal((await registerAgentToolsAsync([tool])).registered, true);
  assert.equal(legacy.registerTool.mock.callCount(), 0);
});

test("an uncertain manager registration never retries on a second host", () => {
  let calls = 0;
  globalThis.window = { toolManager: { registerTool() { calls++; throw Error("unknown"); } } };
  globalThis.document = { modelContext: { registerTool() { calls++; } } };
  assert.equal(registerAgentTools([tool]).registered, false);
  assert.equal(calls, 1);
});

test("blocked ToolManager falls back to the original flat tool", () => {
  globalThis.window = { get toolManager() { throw Error("blocked"); } };
  let received;
  globalThis.document = { modelContext: { registerTool(value) { received = value; } } };
  assert.equal(registerAgentTools([tool]).registered, true);
  assert.equal(received, tool);
});

test("both SDK builders preserve the explicit response schema", async () => {
  const { defineReadTool, defineConsequentialTool } = await import("../dist/index.js");
  const schemas = [];
  const effects = [];
  globalThis.window = { toolManager: { registerTool(t) { schemas.push(t.naturalLanguageProperties.outputSchema); effects.push(t.naturalLanguageProperties.annotations.effectHint); } } };
  const spec = { annotations: { effectHint: "none" }, description: "Fixture", inputSchema: {}, outputSchema: { type: "object", required: ["content"] },
    parseArgs: () => ({}), execute: async () => ({ ok: true }) };
  const tools = [
    defineReadTool({ ...spec, name: "read" }),
    defineConsequentialTool({ ...spec, name: "write", describeConsent: () => ({}), consent: async () => ({ decision: "denied" }) }),
  ];
  assert.equal((await registerAgentToolsAsync(tools)).registered, true);
  assert.deepEqual(effects, ["none", "consequential"]);
  assert.deepEqual(schemas, [spec.outputSchema, spec.outputSchema]);
});

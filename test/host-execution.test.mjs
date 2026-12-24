import assert from "node:assert/strict";
import test from "node:test";
import { executeHostTool } from "../browser-tests/host-execution.mjs";

test("Tool.execute receives its own receiver, object input and cancellation signal", async () => {
  const controller = new AbortController();
  const tool = {
    async execute(input, options) {
      assert.equal(this, tool);
      assert.deepEqual(input, {});
      assert.equal(options.signal, controller.signal);
      return "ok";
    },
  };
  const legacy = { executeTool: () => assert.fail("must prefer the discovered tool") };
  assert.deepEqual(await executeHostTool(legacy, tool, { signal: controller.signal }),
    { value: "ok", inputForm: "object" });
});

test("a rejected Tool.execute is never retried through a legacy host", async () => {
  const error = new DOMException("Failed to parse input arguments", "UnknownError");
  let calls = 0;
  const tool = { async execute() { calls++; throw error; } };
  const legacy = { executeTool: () => assert.fail("unexpected legacy invocation") };
  await assert.rejects(executeHostTool(legacy, tool), (cause) => cause === error);
  assert.equal(calls, 1);
});

test("only a legacy input parse rejection selects the JSON-string form", async () => {
  const tool = {};
  const inputs = [];
  const host = {
    async executeTool(target, input) {
      assert.equal(target, tool);
      inputs.push(input);
      if (typeof input !== "string") throw new DOMException("Failed to parse input arguments", "UnknownError");
      return "ok";
    },
  };
  assert.deepEqual(await executeHostTool(host, tool), { value: "ok", inputForm: "json-string" });
  assert.deepEqual(inputs, [{}, "{}"]);
});

test("legacy cancellation never retries", async () => {
  let calls = 0;
  const host = { async executeTool() { calls++; throw new DOMException("cancelled", "AbortError"); } };
  await assert.rejects(executeHostTool(host, {}), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("ToolSource waits for discovery and observes removal on the same source", async () => {
  const { discoverTools } = await import("../browser-tests/host-execution.mjs");
  let instance;
  const host = { ToolSource: class extends EventTarget {
    tools = [];
    constructor(target) {
      super();
      assert.equal(target, host);
      assert.equal(instance, undefined);
      instance = this;
    }
    publish(tools) {
      this.tools = tools;
      this.dispatchEvent(new Event("change"));
    }
  } };
  const pending = discoverTools(tools => tools.length === 1, host);
  instance.publish([]);
  instance.publish([{ name: "demo" }]);
  assert.equal((await pending)[0].name, "demo");
  const removed = discoverTools(tools => tools.length === 0, host);
  instance.publish([]);
  assert.deepEqual(await removed, []);
});

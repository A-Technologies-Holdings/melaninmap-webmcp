import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { defineConsequentialTool, registerAgentToolsWithFallback, registerAgentTools } from "../dist/index.js";
import { createInMemoryIdempotencyStore, createRateLimiter } from "../dist/server.js";
import { createConsentGateway } from "../.test-build/examples/serverGateway.js";

const tool = { name: "sample", description: "Sample", inputSchema: { type: "object" }, execute: async () => true };
const options = {
  secret: crypto.getRandomValues(new Uint8Array(32)), audience: "fixture",
  authorize: ({ toolName, args }) => ({ authorized: true, operation: { toolName, args } }),
};
const request = () => ({
  toolName: "sample", args: { rows: [{ count: 1 }] }, authenticatedSubject: "fixture",
  remoteKey: "loopback", idempotencyKey: "one",
});
const denied = { status: 403, body: { ok: false, error: "refused" } };

test("the action receives only the detached, deeply frozen authorized operation", async () => {
  const input = request();
  const gateway = createConsentGateway({ ...options, ledger: {
    async consume() { input.args.rows[0].count++; return true; },
  } });
  input.proof = (await gateway.issueConsentProof(input)).body.proof;
  const result = await gateway.performConsequentialAction(input, async args =>
    [args.rows[0].count, ...[args, args.rows, args.rows[0]].map(Object.isFrozen)]);
  assert.deepEqual(result.body.value, [1, true, true, true]);
});

for (const method of ["registerTool", "provideContext"]) {
  test(method + " synchronous failure retains ownership without fallback", async () => {
    let calls = 0;
    const modelContext = { [method]() { calls++; throw Error("indeterminate"); } };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { modelContext } });
    const result = await registerAgentToolsWithFallback([tool], { onUnsupported() {} });
    assert.equal(result.reason, "registration_failed");
    assert.equal(result.fallbackInvoked, false);
    assert.equal(registerAgentTools([tool]).reason, "already_registered");
    assert.equal(calls, 1);
  });
  test(method + " rejection releases lifecycle listeners and permits remount", async () => {
    const signal = new AbortController().signal;
    const modelContext = Object.assign(new EventTarget(), { [method]: async () => { throw Error(); } });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { modelContext } });
    await registerAgentToolsWithFallback([tool], { signal, onToolEvent() {} });
    assert.equal(getEventListeners(signal, "abort").length, 0);
    assert.equal(getEventListeners(modelContext, "toolactivated").length, 0);
    modelContext[method] = () => {};
    assert.equal(registerAgentTools([tool]).registered, true);
  });
}

for (const exchange of [false, true]) {
  test("late " + (exchange ? "proof" : "confirmation") + " loses even before timer dispatch", async t => {
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    const gated = defineConsequentialTool({
      ...tool, parseArgs: x => x, resultFormat: "json",
      describeConsent: () => ({ title: "Sample", detail: "Sample", confirmLabel: "Sample", timeoutMs: 10 }),
      consent: async () => { if (!exchange) clock += 10; return { decision: "confirmed" }; },
      exchangeConsent: exchange ? () => { clock += 30000; return "proof"; } : undefined,
    });
    assert.equal((await gated.execute({})).code, exchange ? "consent_unverified" : "consent_timeout");
  });
}

test("release cannot forget pending or unknown effects", async () => {
  const store = createInMemoryIdempotencyStore();
  let calls = 0;
  const run = async () => { calls++; throw Error("unknown"); };
  const first = store.execute("k", "f", run);
  store.release("k");
  await Promise.all([first, store.execute("k", "f", run)].map(p => assert.rejects(p, /unknown/)));
  store.release("k");
  await assert.rejects(store.execute("k", "f", run), /unknown/);
  assert.equal(calls, 1);
});

test("independent shared limits span gateways and errors fail closed", async () => {
  const limiter = createRateLimiter({ limit: 1, windowMs: 60000 });
  const config = { ...options, issueLimiter: { check: async k => limiter.check(k) },
    actionLimiter: { async check() { throw Error("offline"); } },
    onRefusal: async () => { throw Error("logger offline"); } };
  const input = request();
  const first = createConsentGateway(config);
  input.proof = (await first.issueConsentProof(input)).body.proof;
  assert.deepEqual(await createConsentGateway(config).issueConsentProof(input), denied);
  assert.deepEqual(await first.performConsequentialAction(input, async () => true), denied);
});

test("store errors are private and rejected loggers cannot change successful actions", async () => {
  const input = request();
  const gateway = createConsentGateway({ ...options, async log() { throw Error("offline"); } });
  input.proof = (await gateway.issueConsentProof(input)).body.proof;
  const offline = createConsentGateway({ ...options, authenticatedRetries: { async execute() { throw Error(); } } });
  assert.deepEqual(await offline.performConsequentialAction(input, async () => true), denied);
  assert.equal((await gateway.performConsequentialAction(input, async () => true)).status, 200);
});

test("partial installation keeps attempted names but frees unattempted tools", async () => {
  const modelContext = { registerTool(t) { if (t.name === "second") throw Error(); } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { modelContext } });
  const second = { ...tool, name: "second" };
  const third = { ...tool, name: "third" };
  const result = await registerAgentToolsWithFallback([tool, second, third], { onUnsupported() {} });
  assert.deepEqual(result, { registered: false, reason: "partial_registration", toolCount: 1, fallbackInvoked: false });
  assert.equal(registerAgentTools([second], { scope: "again" }).reason, "tool_conflict");
  assert.equal(registerAgentTools([third]).registered, true);
});

test("sync bulk installation is retained after a throw", () => {
  const modelContext = { provideContext() { throw Error(); } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { modelContext } });
  assert.equal(registerAgentTools([tool]).reason, "registration_failed");
  assert.equal(registerAgentTools([tool]).reason, "already_registered");
});

test("earlier nonce expiry and staggered successful completions free only expired slots", async () => {
  const { createInMemoryNonceLedger } = await import("../dist/server.js");
  const ledger = createInMemoryNonceLedger({ maxEntries: 2 });
  const now = Date.now();
  await ledger.consume("later", now + 60000);
  await ledger.consume("first", now + 30000);
  assert.equal(ledger.prune(now + 30000), 1);
  assert.equal(await ledger.consume("later", now + 60000), false);
  assert.equal(ledger.prune(now + 60000), 1);
  let clock = 0;
  const store = createInMemoryIdempotencyStore({ now: () => clock, ttlMs: 10, maxEntries: 2 });
  const run = async () => clock;
  await store.execute("a", "f", run);
  clock = 5;
  await store.execute("b", "f", run);
  clock = 10;
  assert.equal((await store.execute("a", "f", run)).status, "executed");
  assert.equal((await store.execute("b", "f", run)).value, 5);
  clock = 15;
  assert.equal((await store.execute("b", "f", run)).status, "executed");
});

/**
 * The consent gate behind Chromium's own WebMCP implementation.
 *
 * Runs only in the `chromium-webmcp` project, which launches Playwright's
 * Chromium with `--enable-features=WebMCP` (the switch behind
 * chrome://flags/#enable-webmcp-testing). The playground registers through
 * the package's real feature detection, and the tests call the tool the way
 * an in-page agent does through ToolSource or legacy getTools(), then
 * `tool.execute()` or the older `document.modelContext.executeTool()`.
 *
 * If a Playwright bump brings a Chromium whose WebMCP surface moved, these
 * fail first; docs/spec-drift.md records what each version is known to do.
 */

import { CODES, consentDialog, expect, openPlayground, test } from "./fixtures.mjs";

const TOOL = "demo_counter_update";

/** Leave the call pending while Playwright interacts with the consent dialog. */
async function startHostCall(page, { abortable = false } = {}) {
  return page.evaluate(
    async ({ name, abortable }) => {
      const { discoverTools, executeHostTool } = await import("/browser-tests/host-execution.mjs");
      const tools = await discoverTools(rows => rows.some(tool => tool.name === name));
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`${name} is not registered with the host`);
      const controller = new AbortController();
      window.__hostAbort = () => controller.abort();
      const options = abortable ? { signal: controller.signal } : {};
      window.__hostCall = executeHostTool(document.modelContext, tool, options).catch(
        (error) => ({ error: error?.name ?? String(error), message: error?.message }),
      );
      return { annotations: tool.annotations ?? null };
    },
    { name: TOOL, abortable },
  );
}

/** Parse the host's string result down to the package's envelope. */
function envelopeFrom(serialized) {
  const outer = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
  // The package returns an MCP-style content array, which the host
  // JSON-serializes as a whole (see docs/spec-drift.md, "double encoding").
  if (Array.isArray(outer?.content)) return JSON.parse(outer.content[0].text);
  return outer;
}

test.beforeEach(async ({ page }) => {
  await openPlayground(page);
  const supported = await page.evaluate(() => typeof window.ToolSource === "function" || typeof document.modelContext?.getTools === "function");
  expect(supported, "ToolSource and getTools() are missing behind --enable-features=WebMCP").toBe(true);
  await expect(page.locator("#registration")).toHaveText("Registered with this browser");
});

test("the registered tool reaches the host as not read-only", async ({ page }) => {
  const { annotations } = await startHostCall(page);
  if (annotations?.effectHint !== undefined) expect(annotations.effectHint).toBe("consequential");
  else expect(annotations).toMatchObject({ readOnlyHint: false });
  test.info().annotations.push({ type: "host annotations", description: JSON.stringify(annotations) });
  await expect(consentDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  const call = await page.evaluate(() => window.__hostCall);
  expect(envelopeFrom(call.value)).toMatchObject({ ok: false, code: CODES.dismissed });
});

test("a host-invoked call waits for a real click on Confirm", async ({ page }) => {
  await startHostCall(page);
  const dialog = consentDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Not now" })).toBeFocused();

  // Script cannot confirm on the agent's behalf, even with the host involved.
  await dialog.getByRole("button", { name: "Add one" }).evaluate((button) => button.click());
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Add one" }).click();
  const call = await page.evaluate(() => window.__hostCall);
  test.info().annotations.push({ type: "host input form", description: call.inputForm });
  expect(call.error).toBeUndefined();
  expect(envelopeFrom(call.value)).toEqual({ ok: true, count: 1 });
  await expect(page.locator("#count")).toHaveText("1");
});

test("aborting a host call removes the dialog and never runs the action", async ({ page }) => {
  await startHostCall(page, { abortable: true });
  const dialog = consentDialog(page);
  await expect(dialog).toBeVisible();

  await page.evaluate(() => window.__hostAbort());
  await expect(dialog).toHaveCount(0);
  const call = await page.evaluate(() => window.__hostCall);
  expect(call.error).toBe("AbortError");
  await expect(page.locator("#count")).toHaveText("0");
});

test("resultFormat json reaches the agent as the envelope itself, not double-encoded", async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { defineReadTool, registerAgentToolsAsync } = await import("/dist/index.js");
    const spec = (name, resultFormat) => ({
      name,
      description: "Returns a fixed refusal, for the result-format test.",
      inputSchema: { type: "object", properties: {} },
      parseArgs: () => ({}),
      execute: async () => ({ ok: false, code: "consent_declined", message: "Do not retry." }),
      ...(resultFormat ? { resultFormat } : {}),
    });
    const registered = await registerAgentToolsAsync([
      defineReadTool(spec("format_json", "json")),
      defineReadTool(spec("format_mcp")),
    ]);
    const { discoverTools, executeHostTool } = await import("/browser-tests/host-execution.mjs");
    const tools = await discoverTools(rows =>
      ["format_json", "format_mcp"].every(name => rows.some(tool => tool.name === name)));
    const call = async (name) => {
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`${name} is not registered with the host`);
      return (await executeHostTool(document.modelContext, tool)).value;
    };
    return { registered, json: await call("format_json"), mcp: await call("format_mcp") };
  });
  expect(results.registered).toMatchObject({ registered: true, toolCount: 2 });
  const decode = value => typeof value === "string" ? JSON.parse(value) : value;
  expect(decode(results.json)).toEqual({ ok: false, code: "consent_declined", message: "Do not retry." });
  // The default still arrives wrapped.
  expect(Array.isArray(decode(results.mcp).content)).toBe(true);
});

test('native duplicate registration rejects and unregister removes only the owned tool', async ({ page }) => {
  const observed = await page.evaluate(async () => {
    const { defineReadTool, registerAgentToolsAsync } = await import('/dist/index.js');
    const tool = defineReadTool({ name: 'native_lifecycle_fixture', description: 'fixture', inputSchema: {}, parseArgs: value => value, execute: async () => ({ ok: true }) });
    const owner = new AbortController();
    const { discoverTools } = await import("/browser-tests/host-execution.mjs");
    const manager = window.toolManager ?? document.modelContext;
    const { name, execute, ...metadata } = tool;
    const registration = window.toolManager
      ? { name, execute, naturalLanguageProperties: { ...metadata, outputSchema: {} } }
      : tool;
    await manager.registerTool(registration, { signal: owner.signal });
    const hasTool = rows => rows.some(row => row.name === name);
    const before = (await discoverTools(hasTool)).map(row => row.name);
    let duplicateError;
    try { await manager.registerTool(registration); } catch (error) { duplicateError = error.name; }
    const rejected = await registerAgentToolsAsync([tool]);
    owner.abort();
    const after = (await discoverTools(rows => !hasTool(rows))).map(row => row.name);
    return { before, after, duplicateError, rejected };
  });
  expect(observed.before).toContain('native_lifecycle_fixture');
  expect(observed.duplicateError).toBe('InvalidStateError');
  expect(observed.rejected.registered).toBe(false);
  expect(observed.after).not.toContain('native_lifecycle_fixture');
  expect(observed.after).toContain(TOOL);
});

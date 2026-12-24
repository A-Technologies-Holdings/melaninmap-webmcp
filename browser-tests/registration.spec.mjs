import { expect, openPlayground, test } from './fixtures.mjs';

test('an unavailable API keeps the text/button path and advertises no registration', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'toolManager', { value: undefined, configurable: true });
    Object.defineProperty(document, 'modelContext', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'modelContext', { value: undefined, configurable: true });
  });
  await openPlayground(page);
  await expect(page.locator('#registration')).toHaveText('Page-only: unsupported');
  await page.getByRole('button', { name: 'Request counter update' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.locator('#count')).toHaveText('0');
});

test('a rejecting host in a real browser reports no registration', async ({ page }) => {
  await openPlayground(page);
  const result = await page.evaluate(async () => {
    // Synthetic host in a browser realm; this is not native host evidence.
    Object.defineProperty(window, 'toolManager', { value: undefined, configurable: true });
    Object.defineProperty(document, 'modelContext', { value: { registerTool: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) }, configurable: true });
    const { defineReadTool, registerAgentToolsAsync } = await import('/dist/index.js');
    return registerAgentToolsAsync([defineReadTool({ name: 'rejected_fixture', description: 'fixture', inputSchema: {}, parseArgs: value => value, execute: async () => ({ ok: true }) })]);
  });
  expect(result.registered).toBe(false);
});

test('an injected ToolManager preserves consent denial and cancellation', async ({ page }) => {
  await openPlayground(page);
  const result = await page.evaluate(async () => {
    let registered, requests = 0, writes = 0;
    Object.defineProperty(window, 'toolManager', {
      configurable: true, value: { async registerTool(tool) { registered = tool; } },
    });
    const { defineConsequentialTool, registerAgentToolsAsync } = await import('/dist/index.js');
    const tool = defineConsequentialTool({
      name: 'confirm_test', description: 'Review', inputSchema: { type: 'object' },
      parseArgs: () => ({}),
      describeConsent: () => ({ title: 'Confirm', detail: 'Review', confirmLabel: 'Go', timeoutMs: 5000 }),
      consent: async () => { requests++; return { decision: 'denied' }; },
      execute: async () => { writes++; return { ok: true }; },
    });
    await registerAgentToolsAsync([tool]);
    const denied = await registered.execute({});
    const cancelled = await registered.execute({}, { signal: AbortSignal.abort() });
    return { requests, writes, metadata: registered.naturalLanguageProperties, denied, cancelled };
  });
  expect(result.requests).toBe(1);
  expect(result.writes).toBe(0);
  expect(result.metadata.outputSchema).toEqual({});
  expect(result.metadata.annotations).toMatchObject({ consequentialHint: true, effectHint: "consequential" });
  expect(result.denied.content).toHaveLength(1);
  expect(result.cancelled.content).toHaveLength(1);
});

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

function fixture(run) {
  // Under the project so yaml resolves from the existing devDependencies.
  const root = mkdtempSync(new URL('../.test-build/contract-', import.meta.url).pathname);
  try {
    for (const folder of ['scripts', 'schemas', 'reference']) {
      cpSync(new URL(`../${folder}`, import.meta.url), join(root, folder), { recursive: true });
    }
    run(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
function check(root, script, env = {}) {
  return spawnSync(process.execPath, [join(root, 'scripts', script)], {
    encoding: 'utf8', env: { ...process.env, WEBMCP_LIVE_REGISTRAR: '', ...env },
  });
}

test('OpenAPI check rejects a stale tool name while accepting refusal codes', () => fixture((root) => {
  // Child output in the messages: this test failed once without it, and the
  // exit status alone could not say why.
  const clean = check(root, 'check-openapi-pointers.mjs');
  assert.equal(clean.status, 0, `${clean.error ?? ''}\n${clean.signal ?? ''}\n${clean.stdout}\n${clean.stderr}`);
  const path = join(root, 'schemas/openapi.yaml');
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll('check_ownership_verification', 'check_verification_status'));
  const result = check(root, 'check-openapi-pointers.mjs');
  assert.equal(result.status, 1, `${result.error ?? ''}\n${result.signal ?? ''}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /schemas name a tool the contract does not define: check_verification_status/);
}));

test('private parity fails for a missing configured path and passes for a matching registrar', () => fixture((root) => {
  const result = check(root, 'check-contract-matches-reference.mjs', { WEBMCP_LIVE_REGISTRAR: join(root, 'missing.ts') });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not exist/);
  const match = check(root, 'check-contract-matches-reference.mjs', { WEBMCP_LIVE_REGISTRAR: join(root, 'reference/registerAgentTools.ts') });
  assert.equal(match.status, 0, match.stderr);
}));

const literalTools = `const tools = [
    searchTool,
    businessDetailsTool,
    verificationTool,
    recordInterestTool,
    handoffTool,
  ];`;
const allTools = `[
    searchTool,
    businessDetailsTool,
    verificationTool,
    recordInterestTool,
    handoffTool,
  ]`;

function liveRegistrarFixture(root, replacement, addition = '', transform = source => source) {
  const source = readFileSync(join(root, 'reference/registerAgentTools.ts'), 'utf8');
  assert.ok(source.includes(literalTools), 'public fixture registration array changed');
  const live = join(root, 'live.ts');
  writeFileSync(live, transform(`${source.replace(literalTools, replacement)}\n${addition}`));
  return check(root, 'check-contract-matches-reference.mjs', { WEBMCP_LIVE_REGISTRAR: live });
}

test('private parity accepts an exported static no-argument getter, including comments and formatting', () => fixture((root) => {
  const result = liveRegistrarFixture(root, 'const tools = getDirectoryAgentTools ( /* intentionally empty */ );', `
export function getDirectoryAgentTools(): ModelContextTool[] {
  // Formatting and comments cannot change the statically returned set.
  return ${allTools};
}`);
  assert.equal(result.status, 0, result.stderr);
}));

test('getter registration still rejects an omitted tool', () => fixture((root) => {
  const result = liveRegistrarFixture(root, 'const tools = getDirectoryAgentTools();', `function getDirectoryAgentTools(): ModelContextTool[] {
  return [searchTool, businessDetailsTool, verificationTool, recordInterestTool];
}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tool sets differ|declared but never registered/);
}));

test('an unrelated matching getter cannot rescue the getter used by registration', () => fixture((root) => {
  const result = liveRegistrarFixture(root, 'const tools = getRegisteredTools();', `function unrelatedMatchingGetter(): ModelContextTool[] { return ${allTools}; }
function getRegisteredTools(): ModelContextTool[] {
  return [searchTool, businessDetailsTool, verificationTool, recordInterestTool];
}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tool sets differ|declared but never registered/);
}));

for (const [binding, replacement, transform] of [
  ['parameter', 'const tools = getDirectoryAgentTools();', source => source.replace(
    'export function registerAgentTools(): void {',
    'export function registerAgentTools(getDirectoryAgentTools = () => []): void {',
  )],
  ['local variable', 'const getDirectoryAgentTools = () => [];\n  const tools = getDirectoryAgentTools();', source => source],
]) {
  test(`an unused top-level getter cannot rescue a shadowing ${binding}`, () => fixture((root) => {
    const result = liveRegistrarFixture(root, replacement,
      `function getDirectoryAgentTools() { return ${allTools}; }`, transform);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /no statically readable `const tools`/);
  }));
}

test('dynamic getter registrations fail closed', () => fixture((root) => {
  const result = liveRegistrarFixture(root, 'const tools = getDirectoryAgentTools();',
    'function getDirectoryAgentTools(): ModelContextTool[] { return buildTools(); }');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no statically readable `const tools`/);
}));

test('duplicate getter entries fail closed', () => fixture((root) => {
  const result = liveRegistrarFixture(root, 'const tools = getDirectoryAgentTools();', `function getDirectoryAgentTools(): ModelContextTool[] {
  return [searchTool, businessDetailsTool, verificationTool, recordInterestTool, handoffTool, handoffTool];
}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no statically readable `const tools`/);
}));

for (const declaration of ['async function', 'function*']) {
  test(`parity rejects a ${declaration} getter`, () => fixture((root) => {
    const result = liveRegistrarFixture(root, 'const tools = getDirectoryAgentTools();',
      `${declaration} getDirectoryAgentTools() { return ${allTools}; }`);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no statically readable `const tools`/);
  }));
}

for (const [name, original, changed] of [
  ['return before list', 'const tools = [', 'return; const tools = ['],
  ['throw before list', 'const tools = [', 'throw new Error(); const tools = ['],
  ['substitute host', 'const modelContext = detectModelContext();', 'const modelContext = { registerTool() {}, provideContext() {} };'],
  ['shadowed detector', 'const modelContext = detectModelContext();', 'const detectModelContext = () => ({}); const modelContext = detectModelContext();'],
  ['empty bulk list', 'provideContext({ tools })', 'provideContext({ tools: [] })'],
  ['bulk spread overwrite', 'provideContext({ tools })', 'provideContext({ tools, ...{ tools: [] } })'],
  ['unreachable loop', 'for (const tool of tools)', 'if (false) for (const tool of tools)'],
  ['truncated loop', 'for (const tool of tools)', 'for (const tool of tools.slice(0, 1))'],
  ['repeated first tool', 'registerTool(tool)', 'registerTool(searchTool)'],
  ['premature break', 'modelContext.registerTool(tool);', 'modelContext.registerTool(tool); break;'],
  ['skipped tool', 'modelContext.registerTool(tool);', 'if (tool === handoffTool) continue; modelContext.registerTool(tool);'],
  ['duplicate call', 'modelContext.registerTool(tool);', 'modelContext.registerTool(tool); modelContext.registerTool(tool);'],
  ['extra registration after dispatch', '    markRegistered();', '    modelContext.registerTool(searchTool); markRegistered();'],
  ['mutation in options', 'registerTool(tool)', 'registerTool(tool, tools.pop())'],
  ['shadowed tool', 'const tools = [', 'const searchTool = handoffTool; const tools = ['],
  ['mutated list', 'let anyRegistered = false;', 'tools.pop(); let anyRegistered = false;'],
  ['unrelated target', 'modelContext.registerTool(tool);', 'other.registerTool(tool);'],
  ['premature return', 'let anyRegistered = false;', 'return; let anyRegistered = false;'],
]) {
  test(`registration must reach the host intact: ${name}`, () => fixture(root => {
    const result = liveRegistrarFixture(root, literalTools, '', source => {
      assert.ok(source.includes(original));
      return source.replace(original, changed);
    });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /no statically readable/);
  }));
}

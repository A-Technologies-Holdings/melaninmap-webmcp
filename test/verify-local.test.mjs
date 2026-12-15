import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

function fixture(t, signed = true) {
  const dir = mkdtempSync(join(tmpdir(), "consent-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "repo");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  for (const name of ["verify-local.sh", "check-dco.mjs"]) {
    copyFileSync(join("scripts", name), join(cwd, "scripts", name));
  }
  const git = (...args) => execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("add", "scripts");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  git("commit", "--allow-empty", ...(signed ? ["-s"] : []), "-qm", "candidate");
  for (const name of ["npm", "npx", "docker"]) {
    writeFileSync(join(bin, name), `#!/bin/bash
set -e
echo "${name} $*"
if [[ "${name}" == docker ]]; then
  tar -tf - | grep '^scripts/verify-local.sh$'
else
  test "$PWD" != "$CHECKOUT"
  test -f scripts/verify-local.sh
  test "$CI" = true
fi
if [[ "$FAIL_AT" == spec && "$*" == "run check:spec" ]]; then exit 1; fi
if [[ "$FAIL_AT" == "${name}" ]]; then exit 17; fi
`, { mode: 0o755 });
  }
  return (args = [], fail = "") => spawnSync("bash", ["scripts/verify-local.sh", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, CHECKOUT: cwd, PATH: bin + ":" + process.env.PATH, FAIL_AT: fail },
  });
}

test("default verification checks DCO and tests the archive on host and Linux", t => {
  const result = fixture(t)();
  assert.equal(result.status, 0, result.stderr);
  for (const text of ["DCO: checked 1 commits", "npm ci --ignore-scripts", "npm run check\n",
    "playwright install chromium firefox webkit", "npm run test:browser",
    "docker run --rm", "--project=chromium-webmcp", "PASS all at"]) {
    assert.ok(result.stdout.includes(text), text);
  }
});

for (const mode of ["host", "linux"]) {
  test(mode + " can run independently", t => {
    const result = fixture(t)([mode]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.includes("docker run"), mode === "linux");
    assert.equal(result.stdout.includes("playwright install chromium firefox webkit"), mode === "host");
  });
}

test("release runs both platforms and propagates draft drift", t => {
  const run = fixture(t);
  const result = run(["release"], "spec");
  assert.match(result.stdout, /docker run[^]*npm run check:spec/);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /PASS release/);
});

test("unsigned commits block execution", t => {
  const result = fixture(t, false)();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing Signed-off-by/);
  assert.doesNotMatch(result.stdout, /npm ci|docker run/);
});

test("empty ranges and unknown modes fail", t => {
  const run = fixture(t);
  assert.equal(run(["host", "HEAD"]).status, 1);
  assert.equal(run(["typo"]).status, 2);
});

for (const tool of ["npm", "npx", "docker"]) {
  test(tool + " failures cannot report a passing run", t => {
    const result = fixture(t)([], tool);
    assert.equal(result.status, 17, result.stderr);
    assert.doesNotMatch(result.stdout, /PASS all/);
  });
}

test("provenance publishing stays manual and runs both gates before publication", () => {
  const workflow = parse(readFileSync(".github/workflows/publish.yml", "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.equal(workflow.jobs.publish.environment, "release");
  const commands = workflow.jobs.publish.steps.map(step => step.run).join("\n");
  assert.match(commands, /npm ci --ignore-scripts[^]*npm run check[^]*npm run test:browser[^]*npm publish --provenance/);
});

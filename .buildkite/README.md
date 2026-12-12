# WebMCP CI on Buildkite

Pipeline: https://buildkite.com/rgi-group/melaninmap-webmcp in the existing RGI Group organization. Bootstrap configuration:

```yaml
steps:
  - label: ':pipeline: Upload checks'
    command: buildkite-agent pipeline upload .buildkite/pipeline.yml
    agents:
      queue: linux-small
```

Build pull requests when opened/updated or when their base branch changes, including PR base metadata. Disable ordinary branch and tag builds. Enable ready-for-review and label-change events. Set the provider filter to:

```text
build.pull_request.id != null && (!build.pull_request.draft || build.pull_request.labels includes "ci:full" || build.pull_request.labels includes "ci:release")
```

Disable "Skip when pull request has existing build for commit and branch" so marking the same commit ready, or adding a regression label, creates a fresh validation. Enable skipping queued and canceling running intermediate builds with `!main !release/*`. Use the existing included Linux AMD64 queue and shared serialization. Queue selection alone is not a spending cap; keep the provider bootstrap pinned to a reviewed head and a single permitted build number until the remaining included allowance has been checked. Paid macOS dispatch stays paused. Package and DCO steps report `Buildkite / WebMCP package` and `Buildkite / WebMCP DCO`. Jobs have bounded runtimes. No publishing or deployment is performed.

Keep fork builds disabled until an isolated, credential-free runner policy is configured. Public PR code must never receive production credentials or execute on a signing runner. This pipeline requires only public repository checkout access.

Buildkite build [#2](https://buildkite.com/rgi-group/melaninmap-webmcp/builds/2) passed package and PR DCO checks at `a3370660f5f9fd7ff466dd9e9dad4ef16e1db58b`. The redundant GitHub Actions workflow is retired in this CI migration. Require both Buildkite checks alongside existing Semgrep and code-owner approval. Each new PR head still needs fresh hosted checks; do not treat local validation as hosted proof.

DCO uses the fetched PR base branch merge-base with HEAD. Missing PR base metadata fails the step; branch-only builds explicitly report DCO as not applicable.

## Regression cadence (SLA-1569)

Ready PRs retain typecheck, published contract/OpenAPI checks, build, the small behavioral test suite and DCO. Tarball analysis (`check:pack`) runs nightly and on release PRs; `prepublishOnly` still runs the complete gate. Use a `release/*` branch or add `ci:release`/`ci:full` to run the full package gate before merging a release. Each regression PR still reports the required `Buildkite / WebMCP package` check.

Create one Buildkite schedule on `main`, commit `HEAD`, at `30 3 * * * America/Chicago` (03:30 Central daily), after this pipeline is on main. It runs `buildkite-check.sh regression`; it never publishes. Local equivalents: `bash scripts/buildkite-check.sh package` and `bash scripts/buildkite-check.sh regression`.

## Browser and spec-drift regression (SLA-1606)

Ready PRs touching source, browser tests, examples, dependency manifests or
browser CI configuration run both Chromium projects in a separate focused
step. Reproduce with `bash scripts/buildkite-check.sh browser-focused`.

Two more steps join the regression lanes above, on the union of their
conditions: the nightly schedule on `main`, and PRs labelled `ci:full` or
`ci:release` (or from a `release/*` branch). They never run in the focused
ready-PR gate, and neither check is required. `Buildkite / WebMCP browser
regression` installs Playwright's three engines (`npx playwright install --with-deps chromium firefox webkit`,
cached on the agent) and runs `npm run test:browser`; failure traces and
screenshots upload from `test-results/browser/`. `Buildkite / WebMCP spec drift`
runs `npm run check:spec`: exit 1 is upstream drift, exit 3 means the spec no
longer parses, and exit 75 (network failure, nothing compared) is a soft
failure. Both share the serialized concurrency group on purpose: one Linux
agent, no new queue. Local equivalents: `bash scripts/buildkite-check.sh browser`
and `bash scripts/buildkite-check.sh spec`.


## October 9 free CI restoration (SLA-1117)

Founder approval is $0 incremental spend. Both the provider bootstrap and uploaded jobs use `linux-small` (2 vCPU). The account showed 4,000 included Linux vCPU minutes and zero period usage before restoration. Pin the bootstrap to one reviewed commit and validate its allowed build number and PR ID before uploading jobs; unrelated events must not dispatch. Re-read usage before authorizing another bounded run. Do not treat an unbounded nightly schedule as free.

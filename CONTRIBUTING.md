# Contributing

Thank you for helping improve the WebMCP consent gate.

## Before opening a pull request

1. Create a focused branch from `main`.
2. Run `npm ci --ignore-scripts`.
3. Run `npm run check`. While iterating, `npm test` builds and runs just the
   behavioral suite. If you touch `examples/` or the consent flow, also run
   `npm run test:browser` (after `npx playwright install chromium firefox webkit` once).
4. Confirm the change introduces no runtime dependency, secret, private
   application code, Big Mama prompt or voice asset, or user data.
5. Add a `Signed-off-by` trailer to every commit to certify the
   [Developer Certificate of Origin](https://developercertificate.org/):

   ```text
   Signed-off-by: Your Name <your-email@example.com>
   ```

Use `git commit -s` to add the trailer automatically.

## Compatibility contract

Tool names and schemas are a public compatibility surface. Do not edit a
published schema in place. A breaking contract change must introduce a new
versioned path, such as `schemas/v2/`, and preserve the prior version for
existing clients.

Pull requests must explain whether they change runtime behavior, a published
schema, or documentation only. Consequential tools must remain fail-closed and
must never gain a trusted-caller or consent-bypass option.

## Security reports

Do not disclose a vulnerability in a public issue. Follow
[SECURITY.md](./SECURITY.md).

## Local verification and DCO

Before merging a reviewed PR, run these commands on the clean PR branch
with Node 22+, npm, Bash, Git, tar and a running Docker engine.

```bash
git fetch origin main
npm run verify
```

The command prints the head and merge base, checks every commit for a
`Signed-off-by` trailer, and tests a Git archive of that head. DCO checks
the trailer only. Review the signer's identity separately. The host installs
locked dependencies in a temporary directory and runs the full package gate,
Chromium, native Chromium WebMCP, Firefox and WebKit.
The disposable Debian container runs the full package gate and both
Chromium projects. It receives the archive on stdin with no host mounts.
The verification commands require network access. On Linux hosts install
Playwright system dependencies first. Only run reviewed code on the host.

For diagnostics use `npm run verify -- host` or `npm run verify -- linux`.
Pass a different base as the second argument, for example
`npm run verify -- all <pre-merge-sha>` on merged main. An empty commit
range fails. Use `npm run check` for ordinary uncommitted development.
Draft monitoring remains separate from PR checks. Run `npm run check:spec`
to compare the live draft or `npm run verify -- release <pre-merge-sha>`
to run both platforms plus that comparison. Resolve drift before release.
A failed fetch leaves the comparison outstanding.

Record the tested commit, base, platforms, test counts and skipped checks
in the PR. Recheck any changed head. Confirm the Semgrep scan passed and
resolve review findings before merging. Local results are maintainer
evidence and do not create hosted check statuses. The repository schedules
no automatic builds. Publishing remains a separate manual decision.

A second code owner must be a maintainer with repository write access who has
accepted that responsibility. Do not add a placeholder account.

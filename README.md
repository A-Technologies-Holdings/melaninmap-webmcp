# WebMCP consent gate

A small, dependency-free TypeScript package for the part of the
[Web Model Context API](https://github.com/webmachinelearning/webmcp) proposal
that is easy to get wrong: **what happens when an agent wants to do something
with a consequence.**

WebMCP lets a page hand tools to whatever agent is driving the browser. A
search tool is easy — the worst case is a bad answer. A tool that spends money,
sends a message, or hands a person to a third party is not easy, because the
model calls it and the person never clicked anything.

This package encodes one rule:

> A consequential tool never performs its action itself. It suspends, renders a
> confirmation in the page's own DOM, and resolves only when a human answers.

You cannot forget the gate, because `defineConsequentialTool` has no code path
to the action that does not go through it. There is no bypass flag and no
trusted-caller escape hatch.

It is extracted from the pre-deployment agent layer prepared for
[melaninmap.app](https://melaninmap.app). The private application keeps ticket
handoffs disabled until the exact production path is deployed and verified
with an approved Clarksville event or tour and its authority-backed Passport.

## Install

```bash
npm install @melaninmap/webmcp-consent
```

The runtime has no dependencies; devDependencies are only for the build and the
check suite. React is an *optional* peer dependency, used only by the
`@melaninmap/webmcp-consent/react` entry point — the package root never imports
it, so a page without React installs and loads nothing extra. To work from source instead, clone the repository and run
`npm run check` before linking it locally.

```ts
import {
  defineReadTool,
  defineConsequentialTool,
  registerAgentToolsAsync,
} from "@melaninmap/webmcp-consent";
```

`npm run check` runs the whole gate: typecheck, the published-contract drift
checks, the build, a `node:test` behavioral suite asserting the gate actually
holds — the action does not run on decline, timeout, or dismissal, a consent
surface that *throws* fails closed rather than open, and registration prefers
the incremental style so a caller's `AbortSignal` is not silently dropped —
and a pack lint (`publint` + `attw`) proving the published artifact resolves
the way consumers will import it. It also validates the compatibility record
and imports the packed artifact from an isolated temporary consumer (including
the optional React boundary). `npm test` builds and runs the suite alone.

Two further checks are manual and must not be inferred from the offline gate.
`npm run test:browser` runs the consent surface in Chromium, Firefox and WebKit
with Playwright (run `npx playwright install chromium firefox webkit` once first): focus,
keyboard, untrusted clicks, queueing, expiry, cancellation, reduced motion,
color schemes, and the gate behind Chromium's own WebMCP implementation.
`npm run check:spec` fetches the WebMCP specification and fails with a readable
diff when its API surface drifts from `spec/webmcp-surface.json`; it needs the
network. See [docs/spec-drift.md](./docs/spec-drift.md) for the current
findings. `npm run check:compat` validates the machine-readable evidence in
[`compatibility/webmcp.json`](./compatibility/webmcp.json); that record distinguishes passed, failed, and unexecuted checks. Browser receipts
name the exact tested source commit; historical notes are not current-run proof.

`npm run build` emits ESM plus declarations to `dist/`, which is what `main`,
`types` and `exports` point at — importing the package gets you compiled
JavaScript, not raw TypeScript that a consumer's runtime or bundler would have
to strip for itself.

The package is **ESM-only**. There is no CommonJS build: a CommonJS consumer
loads it with a dynamic `import()`. The runtime targets browsers; Node 22 or
newer is needed only for the build and the check suite.

## Verify a pull request

From a clean Git checkout, fetch the current base with `git fetch origin main`
and run `npm run verify` with Node 22+ and Docker. The command checks DCO,
runs the package gate on the host and Linux, exercises Playwright and leaves
live draft comparison to `npm run verify -- release`. See [Contributing](./CONTRIBUTING.md) for prerequisites,
individual runs and the evidence to record.

## Run the local ticket demo

From a source checkout with Node 22 or newer, run `npm ci --ignore-scripts`
and `npm run demo`. Open the printed loopback URL. Decline a request and
check that neither endpoint is called. Confirm a new request to exchange a
proof and see a simulated hold number. Stop the process with Ctrl+C.

The [server](./examples/localGateway.mjs) uses a synthetic session, one
hour of recommendation validity and in-memory holds. The [page](./examples/localGatewayClient.mjs)
uses the same gated tool from its button and from a supported WebMCP host.
No real reservations are made. Restarting clears all state. The demo lives
in the source repository and requires no browser extension.

## Use

A read tool needs no gate. Reads have no consequence to confirm.

```ts
const search = defineReadTool({
  name: "search_directory",
  description:
    "Search the published directory. Returns records with an externalId and a " +
    "recommendationId; request_handoff requires the recommendationId.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: [],
  },
  parseArgs: (raw) =>
    typeof raw.query === "string" ? { query: raw.query.trim() } : { query: "" },
  execute: (args) => api.search(args),
});
```

A consequential tool requires a `ConsentSurface` and a description of what the
person is agreeing to. Both are mandatory arguments. Its `parseArgs` must
return plain JSON (or `{}` for no arguments): before prompting, the gate makes
a detached, deep-frozen snapshot and passes that same value to
`describeConsent` and `execute`. Unsnapshotable values are rejected as
`invalid_arguments` before anybody is asked.

Import the built DOM surface from the supported package export below. With a
bundler that supports CSS imports, load its default stylesheet once per page:

```ts
import "@melaninmap/webmcp-consent/consent-surface.css";
```

Without CSS import support, copy `examples/consent-surface.css` into your app
and load it once per page. Its `mm-consent__*` classes and CSS custom properties
let you restyle the surface.

`examples/domConsentSurface.ts` is a copyable adapter that re-exports this same
package entry. For markup or behavior customization, copy the full implementation
in `src/domConsentSurface.ts` from the package into your app, then change both
`"./index.js"` imports to `"@melaninmap/webmcp-consent"`. Keep the decline focus,
trusted-event checks, request-id binding, cancellation and deadline safeguards.

```ts
import { domConsentSurface } from "@melaninmap/webmcp-consent/dom-consent-surface";

const handoff = defineConsequentialTool({
  name: "request_handoff",
  description:
    "Request a handoff to the ticketing destination for an event. Suspends " +
    "until the person confirms in the page; returns a refusal if they decline.",
  inputSchema: {
    type: "object",
    properties: {
      recommendationId: { type: "string" },
      targetId: { type: "string" },
    },
    required: ["recommendationId", "targetId"],
  },
  parseArgs: (raw) => {
    const recommendationId = String(raw.recommendationId ?? "").trim();
    const targetId = String(raw.targetId ?? "").trim();
    return recommendationId && targetId ? { recommendationId, targetId } : null;
  },
  consent: domConsentSurface,
  describeConsent: (args) => ({
    title: `Hold your place at ${names.get(args.targetId) ?? "this event"}?`,
    detail:
      "We'll open the ticket page and tell the organizer Melanin Map sent you. " +
      "Nothing is charged here.",
    confirmLabel: "Open tickets",
  }),
  execute: (args) => api.handoff(args),
});

await registerAgentToolsAsync([search, handoff]);
```

The surface ships with a default look through the supported
`@melaninmap/webmcp-consent/consent-surface.css` export, backed by
[`examples/consent-surface.css`](./examples/consent-surface.css): load it once per
page using your CSS-capable bundler or a copied stylesheet. Every element carries an `mm-consent__*` class and every color, radius and
font is a custom property on `.mm-consent`, so rebranding is an override, not a
fork. It follows the light/dark preference and honors reduced motion and forced
colors.

### What the model receives when consent is not given

Every refusal is a `{ ok: false, code, message }` envelope, and the message is
an instruction the model can act on:

| Code | Meaning | Retry? |
| --- | --- | --- |
| `consent_declined` | The person said no. | Never. Ask what they would prefer. |
| `consent_timeout` | The prompt expired unanswered. | Not automatically. |
| `consent_closed` | The prompt was dismissed, could not be shown, or the surface failed. | Not automatically. |
| `consent_busy` | Another confirmation is already open, so this one was never shown. | Once, later, after that one is answered. |
| `consent_unverified` | `exchangeConsent` produced no proof after the person confirmed, or the page cannot verify at all; nothing ran. | Not automatically. |
| `tool_cancelled` | The host cancelled the call. | Not automatically. |

`busy` exists so an agent can tell "nobody saw this" from "somebody dismissed
it". A surface resolves `busy` instead of showing anything when it is already
holding as many requests as it will hold.

### Result format

By default a tool resolves an MCP-style result, `{ content: [{ type: "text",
text: "<JSON>" }] }`. A spec WebMCP browser JSON-serializes whatever `execute`
resolves to, so there the agent gets that wrapper with the envelope inside it
as an escaped string, and has to unwrap it to read "Do not retry". Pass
`resultFormat: "json"` to `defineReadTool` or `defineConsequentialTool` to
resolve the JSON value itself. The agent then reads `{ "ok": false, "code":
"consent_declined", ... }` in one parse. Values that do not serialize still
become `null`. Keep the default for MCP-style polyfills and bridges that expect
content blocks. A tool defined with `"json"` is typed `ModelContextTool<unknown>`,
and `toJsonResult` is exported for hand-written tools.

### Logging decisions

Pass `onDecision` to a consequential tool to feed your own confirmation log:

```ts
defineConsequentialTool({
  // ...
  onDecision: ({ toolName, decision, elapsedMs }) =>
    log.info("agent consent", { toolName, decision, elapsedMs }),
});
```

It is called exactly once for every call that reached the gate, at the moment
the decision is known and before the action runs. `decision` is `confirmed`,
`declined`, `timeout`, `closed`, `busy`, `cancelled` when the host aborted
the call while the prompt was open, or `unverified` when a confirmation could
not be exchanged for a proof (see below). With an exchange configured,
`confirmed` is reported after the exchange succeeds. The record deliberately carries no
arguments and no tokens: a decision log tends to travel further than the
action does, and arguments are where personal data lives. It is an observer,
not a participant — never awaited, its return value ignored, and a throw or a
rejection is swallowed — so it cannot change the result, and an async logger
cannot delay it. (A synchronous one still runs before the action; keep it
cheap.)

For the aggregate view — timeout, `busy`, decline and `unverified` rates,
per-tool breakdowns, threshold alerts and versioned audit-log records — see
[docs/observability.md](./docs/observability.md). `createDecisionMetrics`,
`evaluateDecisionAlerts` and `toAuditLogRecord` are exported from the package
root and never see arguments or tokens.

### When there is no WebMCP host

WebMCP is a browser proposal, so most visitors' browsers have no host at all.
`registerAgentToolsWithFallback` runs your ordinary non-agent flow only in
that case:

```ts
await registerAgentToolsWithFallback([search, handoff], {
  onUnsupported: () => showDirectBookingPath(),
});
```

An aborted or invalid registration never invokes the fallback — that is a
caller bug, not a missing platform, and presenting the action twice would
compound it. A localized DOM surface is available from
`createDomConsentSurface({ strings })` on the `dom-consent-surface` entry;
each created surface owns its queue. Production wiring — the reference
server gateway, rate limits, idempotency, and what must be proven on a live
origin before launch — is collected in
[docs/production-readiness.md](./docs/production-readiness.md).

### Your own prompt UI: the consent queue

The example surface is one way to draw a prompt. If your page has its own
modal component, keep it, and put `createConsentQueue` behind it. The queue is
the bookkeeping without the rendering, and it is the part that is easy to get
wrong:

- one request on screen at a time, later ones waiting behind it;
- bounded — one more than `capacity` (default 3, displayed plus waiting)
  resolves `busy` at once;
- each deadline counts from when the request arrived, so a request can expire
  while it waits;
- an aborted call removes its request, displayed or waiting;
- every answer names the request id the UI rendered. If that request has since
  timed out, been cancelled or been replaced, the answer is ignored and the
  call returns `false` — a click aimed at one request can never land on
  another;
- Confirm takes the click event and ignores it unless `isTrusted` is true, so a
  binding cannot forget the check. That stops scripts that drive the page with
  `button.click()`; it is not proof of a human (see SECURITY.md).

```ts
import { createConsentQueue, defineConsequentialTool } from "@melaninmap/webmcp-consent";

export const consentQueue = createConsentQueue(); // one per page, shared

const handoff = defineConsequentialTool({ /* ... */ consent: consentQueue.surface });

consentQueue.subscribe(() => {
  const request = consentQueue.getSnapshot(); // the displayed request, or null
  // Render it. Wire your buttons to the id you rendered:
  //   confirm.onclick = (event) => consentQueue.confirm(request.id, event);
  //   decline.onclick = () => consentQueue.decline(request.id);
  //   on Escape/backdrop:  consentQueue.dismiss(request.id);
});
```

`src/domConsentSurface.ts`, exposed by the DOM surface package entry, is built
exactly this way. The snapshot is
frozen and stays the same object while its request is displayed; render its
`timeoutMs` (the time left when it reached the screen), not the original
timeout.

### React

`@melaninmap/webmcp-consent/react` is a `useSyncExternalStore` hook over the
same queue. It needs React 18 or newer, which you already have if you are
using it.

```tsx
import { createConsentQueue } from "@melaninmap/webmcp-consent";
import { useConsentQueue } from "@melaninmap/webmcp-consent/react";

export const consentQueue = createConsentQueue();
// defineConsequentialTool({ ..., consent: consentQueue.surface })

export function ConsentPrompt() {
  const { request, confirm, decline, dismiss } = useConsentQueue(consentQueue);
  if (!request) return null;
  // key: each request gets new DOM nodes, so focus left on the last
  // prompt's Confirm can never carry over to this one's.
  return (
    <div key={request.id} role="dialog" aria-modal="true" aria-labelledby={`c-${request.id}`}
         onKeyDown={(e) => e.key === "Escape" && dismiss()}>
      <h2 id={`c-${request.id}`}>{request.title}</h2>
      <p>{request.detail}</p>
      {/* Focus the safe control: an agent can open this mid-keystroke. */}
      <button autoFocus onClick={decline}>Not now</button>
      <button onClick={confirm}>{request.confirmLabel}</button>
    </div>
  );
}
```

`confirm`, `decline` and `dismiss` are bound to the request *that render*
displayed, so a button clicked after its request was replaced returns `false`
and changes nothing. Key the prompt by `request.id` as above: without it React
reuses the same button for the next request, and a double-click or a held
Enter meant for one request can confirm the next. `confirm` must receive the click event; it reads
`nativeEvent.isTrusted`. Prompts never render on the server: the server
snapshot is always `null`. The hook renders nothing itself — markup, focus
handling and styling stay yours; the behavior rules in
`src/domConsentSurface.ts` are a good checklist.

`registerAgentTools` is fully feature-detected. In any browser without either
proposed registrar API it is a silent no-op that costs two `modelContext` lookups. Load
it lazily after your app mounts: a registrar that can break the host page is
worse than no registrar.

Registration is idempotent per tool set — re-registering the same tools is a
no-op, while a different set on the same page registers independently. Pass
`{ scope }` to name a registration explicitly, and `{ signal }` to release the
scope when an owning controller aborts.

Two more options ride the same call. `{ exposedTo: ["https://app.example.com"] }`
forwards the spec's origin allowlist to the host, restricting which documents
in the tree the tools are exposed to; entries must be potentially trustworthy
origins or the call fails as `invalid_options` before the host is touched.
`{ onToolEvent }` observes the host's `toolactivated` / `toolcancel` events as
`{ type, toolName }` — feature-detected, detached when `signal` aborts, and
inert on hosts that never fire them.

Both of those assume the incremental `registerTool` style. A host that offers
only the bulk `provideContext` style *replaces* the page's tool set on every
call, so scopes there cannot be independent: the first scope to register owns
the page, and a different scope gets `{ registered: false, reason:
"bulk_conflict" }` instead of silently erasing the first scope's tools. The bulk
style takes no `{ signal }`, so its tools live for the page. `provideContext` was
removed from the spec and from Chrome 147; only older polyfills reach this path,
and it will be dropped in the next major version.

Registration tries `window.toolManager`, then `document.modelContext`
and `navigator.modelContext`. For ToolManager the adapter nests tool
metadata in `naturalLanguageProperties`, using `{}` for an unspecified
output schema. A registration failure never triggers a second host.

Both registration functions check every tool against the spec's rules before
touching the host: a name of 1 to 128 characters from `[A-Za-z0-9_.-]` and a
non-empty description. A tool that breaks them makes the whole call return
`{ registered: false, reason: "invalid_tool", toolName }` on every browser,
including ones without WebMCP. Nothing registers, so you find the mistake in
development rather than in a browser that quietly refused it.

The [December 24 draft](https://github.com/webmachinelearning/webmcp/blob/33c77fa7c2a20c1fec95dfae0eb287041d5b7980/index.bs)
separates tool discovery from cross-origin composition. The SDK forwards the
validated `exposedTo` list under both draft names in a single ToolManager
call. An empty list limits discovery to the same origin. The SDK does not
grant cross-origin ancestor composition. The `tool-composition` permissions
policy controls browser-agent composition. An embedding permission alone
does not grant discovery or bypass confirmation.

ToolManager receives `effectHint: "none"` for reads and
`effectHint: "consequential"` for consent-gated actions. Older annotation
keys remain available for existing browsers. Hosts that provide ToolSource
deliver their first tool list asynchronously through a change event.

## Writing tool descriptions

The description is the interface. A model that has never seen your site reads it
once and gets one attempt.

- **State the ordering dependency.** "`recommendationId` comes from a prior
  `search_directory` call" saves a failed call and a confused retry.
- **Say what comes back**, not what the tool does internally.
- **Name the consequence in the tool that has one.** A model that knows a tool
  will prompt a human will not fire it speculatively.
- **Write refusals as instructions.** `"The person declined. Do not retry it.
  Ask what they would prefer instead."` beats `"consent_declined"` — the model
  is going to act on this string.

Descriptions are also the honest place to look for prompt injection risk in the
other direction: anything you interpolate into a tool result is text a model
will read as context. Treat directory content as data, not instruction.

## What the consent gate proves

It makes it impossible for **the agent** to take the action through the tool
surface without a human in the loop. That is its whole job and it does that job
completely.

It does **not** authenticate the human to your server. Any endpoint your page
can call, a script controlling the same valid session can also call. A consent
token is an audit record and a UX contract, not a credential. Our server
exchanges it for a short-lived, single-use proof bound to one exact handoff and
keeps the ledger writer internal behind signed-session, IP, and installation
ceilings. That authorizes one bounded operation; it still is not
cryptographic proof that a human finger performed the tap.

Your server still needs its own defenses. [SECURITY.md](./SECURITY.md) has the
threat model and the specific controls we run behind this. The next section is
the proof exchange, generalized so you do not have to build it yourself.

## Consent proofs: binding a confirmation to one operation

The pattern, in three hops:

```text
page (tool)                      your consent endpoint              your action endpoint
-----------                      ---------------------              --------------------
person confirms in the gate
exchangeConsent({ toolName,  --> your rules: allowlist the tool,
  args, auditToken })            session, rate limits, ceilings
                                 on args, server-minted state
                             <-- signConsentProof({ args, ... })
execute(args, { proof })     ---------------------------------->   verifyConsentProof({ args, ... })
                                                                    act only if ok
```

On the page, give the consequential tool an `exchangeConsent` step. The gate
already pins every consequential tool's arguments **before** it prompts. With
an exchange, that canonical, deep-frozen JSON snapshot is also passed to the
exchange, so the proof binds exactly what `describeConsent` showed and
`execute` receives. A page without WebCrypto (plain `http:`) cannot verify
anything and refuses as `consent_unverified` without prompting.

After the person confirms, the exchange receives `{ toolName, args,
argsDigest, auditToken?, signal }` and returns the proof string. If it throws,
rejects, returns anything but a non-empty string, or takes longer than
`CONSENT_EXCHANGE_TIMEOUT_MS` (30 s), the call fails closed as
`consent_unverified` and the action never runs. A host cancellation during the
exchange is `tool_cancelled`.

```ts
const hold = defineConsequentialTool({
  // ...name, parseArgs (plain JSON), consent, describeConsent as before
  exchangeConsent: async ({ toolName, args, auditToken, signal }) => {
    const res = await fetch("/api/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toolName, args, auditToken }),
      signal,
    });
    if (!res.ok) throw new Error(`consent ${res.status}`);
    return (await res.json()).proof;
  },
  // Allocate one key per confirmed operation. Never auto-retry a failed write.
  execute: async (args, consent, { signal }) => {
    const body = { toolName: "hold_tickets", args, proof: consent.proof,
      idempotencyKey: crypto.randomUUID() };
    const res = await fetch("/api/hold", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw new Error("hold not acknowledged");
    return res.json();
  },
  mapError: () => ({ ok: false, code: "outcome_unknown",
    message: "Check the hold status before trying again. Do not retry automatically." }),
});
```

Copy [the gateway](./examples/serverGateway.ts) and change its relative
server import to `@melaninmap/webmcp-consent/server`. Use a dedicated secret
of at least 32 random bytes. Construct one gateway per service instance.

```ts
const gateway = createConsentGateway({
  secret: env.CONSENT_SECRET,
  audience: "https://example.com/api/hold",
  authorize: createHoldTicketsAuthorizationPolicy({
    loadRecommendation: id => db.findRecommendation(id),
  }),
  ledger, authenticatedRetries, idempotency, issueLimiter, actionLimiter,
});

// After authenticating the session, enforcing origin/CSRF checks and
// parsing a size-limited JSON body, use only the expected request fields.
const request = {
  toolName: body.toolName, args: body.args, proof: body.proof,
  idempotencyKey: body.idempotencyKey,
  authenticatedSubject: session.id, remoteKey: trustedClientAddress,
};
// POST /api/consent
const issued = await gateway.issueConsentProof(request);
// POST /api/hold (separate handler)
const held = await gateway.performConsequentialAction(request, (args, context) =>
  db.holdOnce(context.idempotencyKey, args));
```

Send the returned status and JSON body unchanged. The policy checks the
exact argument fields, integer quantity, event, subject, expiry and server
recommendation on both routes. The gateway freezes a detached copy of the
normalized arguments. Enforce the scoped key atomically with the write.
For shared storage, reconciliation and retry semantics, see the
[production checklist](./docs/production-readiness.md).

The proof is `v1.<payload>.<mac>`: HMAC-SHA-256 over a context string and a
base64url JSON payload holding the audience, tool name, argument digest,
optional subject, issue and expiry times and a random 128-bit nonce.
Verification compares the MAC without early exit, allows 5 seconds of clock
skew, checks everything else only after the MAC, and calls `consume` last — so
a forgery, an expired proof or a misdirected one never burns a nonce. It never
throws: every outcome is `{ ok: true, claims }` or `{ ok: false, reason }`, and
a request whose own `args` cannot be digested is `malformed`, not a 500.
Signing refuses anything verification would refuse, including a proof longer
than `CONSENT_PROOF_MAX_LENGTH`.

Without a `subject` a proof is a bearer token: whoever holds it can spend it,
once, for exactly that operation. Bind the session or account id when the
action is per-user.

`argsDigest` is SHA-256 over canonical JSON (sorted keys, no whitespace) of
`["webmcp-consent/args/v1", toolName, args]`. It refuses values with no JSON
form — `undefined`, `Date`, `NaN`, class instances, cycles — rather than guess,
and matches RFC 8785 (JCS) for every value it accepts, so a server in another
language can reproduce it with a JCS library. Numbers must fit in a double:
send large ids as strings.

**What a valid proof proves:** your consent endpoint issued it, recently, for
this tool, these exact arguments and this audience (and subject, if bound),
and it has not been used before. That closes the direct-writer bypass, binds
the authorization to one exact operation, and gives you one place — the
consent endpoint — to rate limit and apply rules.

**What it does not prove:** that a human was there. A script controlling the
same browser session can call your consent endpoint exactly as the page does
and receive a perfectly valid proof. It is authorization for one bounded
operation, not evidence of a person. See [SECURITY.md](./SECURITY.md).

## The pre-deployment contract

- [`schemas/melaninmap.tools.json`](./schemas/melaninmap.tools.json) — the five
  tools as registered: descriptions, input schemas, which gate on consent and
  why, and the result envelopes.
- [`schemas/openapi.yaml`](./schemas/openapi.yaml) — the HTTP surface behind
  them. Each tool's `outputSchema` points into this file by JSON pointer rather
  than duplicating the shapes, so the two cannot drift apart.
- [`reference/`](./reference) — the application implementation prepared for
  deployment, with its internal imports flattened. A worked example, not a
  claim that the gated production route is live.

## The trust contract

If an agent is going to speak for this data, the terms should be legible to
whoever is listening.

- **Results are Melanin Map-published directory records.** A record may come
  from a business submission, an administrator, or an editorial seed. Preserve
  its published source and freshness fields; do not present publication as
  proof that the business supplied the data or that ownership was verified.
- **The top verification tier requires source-verified third-party
  certification, and is never purchasable.** No amount of money moves a listing
  from `not_listed` to `verified`. An agent quoting our verification status is
  quoting a check somebody actually did — that promise is the entire value of
  the signal, and it is why we will not sell it.
- **Unverified is not a judgement.** Most businesses have not been through
  certification. Absence of a badge means absence of a completed check.
- **Consequential actions require a visible human confirmation.** The agent
  cannot hand a person to a ticketing destination on its own. It proposes; a
  human confirms in the page or it does not happen.
- **Attributed actions carry an anonymous, installation-scoped token.** No
  account, no name, no contact information, no cross-site identifier. The token
  says "this journey came from Melanin Map," which is what lets a business see
  that our referral was real. It does not say who you are, because we do not
  know.

## How to try it after deployment

The live Melanin Map handoff remains release-gated. Once the production
deployment and authority evidence are explicitly marked ready, open
[melaninmap.app](https://melaninmap.app) in a client that implements the WebMCP
proposal and ask for Black-owned businesses in Clarksville. This repository
does not claim that a particular browser or assistant currently ships the
proposal; check the client's own documentation.

Then watch for the part worth watching: ask it to get you tickets to an event.
The tool call suspends, a confirmation card appears in the page, and nothing
happens until you answer it. Decline, and the model is told you declined and
told not to retry.

In any other browser the registrar is a silent no-op — the site works normally
and pays two `modelContext` lookups for the feature detection.

## How it's built

The tool surface is a thin, deliberately boring layer over infrastructure that
already existed: an attribution ledger that records a journey and a signed
receipt whether the tap came from the mobile app, a voice concierge, or an
agent. One contract, three callers.

Built in the private application monorepo
(`A-Technologies-Holdings/rork-melanin-map-342`) across #1713 (the
installation-keyed backend lane and recommendation mint), #1712 (the first HTTP
gateway, registrar, and consent card), and #1724 (the signed-session boundary,
bounded redemption, public carve-out, and security-review corrections).

## License

MIT. See [LICENSE](./LICENSE). Contributions use the Developer Certificate of
Origin described in [CONTRIBUTING.md](./CONTRIBUTING.md). The code license does
not license the Melanin Map or Big Mama names and brand assets; see
[TRADEMARKS.md](./TRADEMARKS.md).

## Cancellation and consent lifetime

Pass the browser invocation's execution options to `tool.execute(args, { signal })`.
Read handlers receive those options as their second argument; consequential handlers
receive them as their third argument, after the consent confirmation. Forward the
signal to `fetch` and other cancellable work. Registration signals control tool
availability; execution signals control individual calls.

The gate enforces the prompt deadline even if a custom consent surface never settles.
Surfaces receive a separate cancellation signal to close their UI when the deadline
or caller cancellation wins. A late confirmation cannot execute the action.
The DOM example allows at most three active or queued prompts (a fourth resolves
`busy`), and its timeout starts when the request enters the queue. A call cancelled before its handler runs returns
`tool_cancelled`, as does a handler that rejects after cancellation; a handler that
completes anyway reports its real result.

Registration bookkeeping is isolated by browser host and tool name. Overlapping
scopes return `tool_conflict` before touching the host. Browser getter failures are
optional-feature failures and cannot break the page.

For promise-based browser registration, use `await registerAgentToolsAsync(tools)`.
It waits for acceptance and reports partial failures without retrying rejected host calls.
A signal that aborts while the browser is still registering reports `aborted`.
`registerAgentTools` remains the synchronous compatibility API for older prototypes.
Every current WebMCP browser returns a promise from `registerTool()`, so the sync
API answers `async_registration_pending` whether or not the browser accepted the
tools; prefer the async API. When the browser rejects a registration, the sync
API hands the reservation back once the rejection arrives, so a later retry is
not refused as `already_registered`. A synchronous throw is indeterminate and
reports `registration_failed`: the attempted name stays reserved for the caller's
signal lifetime, and the API never retries bare because that would discard the
requested lifecycle. Calls that omit a signal still register bare for page lifetime.

To try the local consent playground, run `npm run build && npm run build:test`,
then `python3 -m http.server 8080` from a clone of this repository (the playground
is not in the npm package). Open
`http://localhost:8080/examples/playground.html`. Its counter is local to the page;
it exercises human confirmation, five-second expiration, cancellation and the
bounded queue (including a `busy` refusal) without provider credentials.

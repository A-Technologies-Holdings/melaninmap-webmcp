/**
 * Feature-detected registration against the proposed Web Model Context API.
 *
 * `window.toolManager` is a browser proposal,
 * not a shipped standard. Nothing here may assume it exists: unsupported
 * browsers receive a silent no-op. Experimental browser support is detected
 * rather than inferred from user-agent strings. Load it lazily, after your app has mounted, so a change in
 * the proposal can never break your page.
 */

import type {
  DetectedModelContext,
  ModelContextProvideContext,
  ModelContextRegisterOptions,
  ModelContextRegisterTool,
  ModelContextTool,
} from "./types.js";

type HostState = { scopes: Set<string>; names: Set<string>; bulkOwner?: string };
const registryKey = Symbol.for("@melaninmap/webmcp-consent/hosts/v2");
const globals = globalThis as unknown as Record<symbol, unknown>;
const localRegistry = new WeakMap<object, HostState>();
function stateFor(identity: object): HostState {
  let registry = localRegistry;
  try {
    const existing = globals[registryKey];
    if (existing instanceof WeakMap) registry = existing;
    else globals[registryKey] = registry;
  } catch { /* Local deduplication still works when globals are locked. */ }
  let state = registry.get(identity);
  if (!state) { state = { scopes: new Set(), names: new Set() }; registry.set(identity, state); }
  // Legacy bundles used page-global scopes without host identity. Preserve them
  // conservatively on every detected host while those bundles remain loaded.
  try {
    const legacy = (globalThis as unknown as Record<string, unknown>).__webmcpAgentToolsRegistered;
    if (legacy === true) state.scopes.add("*");
    else if (legacy && typeof legacy === "object") {
      for (const [scope, active] of Object.entries(legacy)) {
        if (active !== true) continue;
        state.scopes.add(scope);
        try {
          const names: unknown = JSON.parse(scope);
          if (Array.isArray(names) && names.every(name => typeof name === "string")) names.forEach(name => state!.names.add(name));
          else state.scopes.add("*");
        } catch { state.scopes.add("*"); }
      }
    }
  } catch { /* Locked legacy globals must not throw into the page. */ }
  return state;
}
function registrationScope(tools: readonly ModelContextTool<unknown>[], options?: RegisterAgentToolsOptions): string {
  return options?.scope || JSON.stringify([...new Set(tools.map(tool => tool.name))].sort());
}
function markRegistered(state: HostState, scope: string, names: string[]): void {
  state.scopes.add(scope);
  names.forEach(name => state.names.add(name));
}
/**
 * A held reservation. Whichever release runs first (abort, or a host
 * rejection) hands back its names, and later releases skip them: by then a
 * remount may own the same names, and deleting them would let a third mount
 * register the same tool twice.
 */
type Reservation = { scope: string; names: string[]; released: boolean; detach?: () => void };
function releaseReservation(reservation: Reservation, state: HostState): void {
  if (reservation.released) return;
  reservation.released = true;
  try { reservation.detach?.(); } catch { /* Still release the reservation. */ }
  state.scopes.delete(reservation.scope);
  reservation.names.forEach(name => state.names.delete(name));
  if (state.bulkOwner === reservation.scope) delete state.bulkOwner;
}
function releaseOnAbort(signal: AbortSignal | undefined, state: HostState, scope: string, names: string[]): Reservation {
  const reservation: Reservation = { scope, names: [...names], released: false };
  const release = () => releaseReservation(reservation, state);
  if (signal?.aborted) release();
  else if (signal) {
    signal.addEventListener("abort", release, { once: true });
    reservation.detach = () => signal.removeEventListener("abort", release);
  }
  return reservation;
}

/**
 * The sync API cannot wait for a host promise, but it can still hand back
 * reservations the host refused. A rejected registration published nothing,
 * so keeping its names would turn a retry into a false `already_registered`
 * while no tool is live. The scope is released only when nothing landed.
 */
function releaseOnRejection(
  pending: ReadonlyArray<{ name: string; result: PromiseLike<unknown> }>,
  landedSynchronously: number,
  state: HostState,
  reservation: Reservation,
  onFullyReleased?: () => void,
): void {
  if (pending.length === 0) return;
  void Promise.allSettled(pending.map(entry => Promise.resolve(entry.result))).then(outcomes => {
    if (reservation.released) return;
    const refused = new Set(
      pending.filter((_, index) => outcomes[index]!.status === "rejected").map(entry => entry.name),
    );
    if (refused.size === 0) return;
    refused.forEach(name => state.names.delete(name));
    reservation.names = reservation.names.filter(name => !refused.has(name));
    if (landedSynchronously === 0 && reservation.names.length === 0) {
      releaseReservation(reservation, state);
      // Nothing landed, so nothing can ever fire the watched events — drop
      // the listeners or every retry stacks another pair.
      onFullyReleased?.();
    }
  }).catch(() => undefined);
}

/**
 * The spec's tool-name rule: 1 to 128 characters of `[A-Za-z0-9_.-]`. The
 * browser rejects anything else, and so does an empty description.
 */
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
/**
 * The first tool the browser would refuse, checked before anything reaches
 * the host. Caught here, the mistake fails the same way on every browser and
 * never leaves half a set registered.
 */
function firstInvalidTool(tools: readonly ModelContextTool<unknown>[]): string | null {
  for (const tool of tools) {
    let name: unknown;
    let description: unknown;
    try {
      ({ name, description } = tool);
    } catch {
      return "";
    }
    if (typeof name !== "string" || !TOOL_NAME.test(name)) return typeof name === "string" ? name : "";
    if (typeof description !== "string" || description.trim() === "") return name;
  }
  return null;
}

/**
 * The spec's trust rule for `exposedTo` entries: the URL must parse and its
 * origin must be potentially trustworthy — HTTPS, or HTTP on localhost or
 * loopback. Anything else is a SecurityError at the host; catching it here
 * reports `invalid_options` instead of a misleading `unsupported`.
 */
function isPotentiallyTrustworthy(url: URL): boolean {
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  const host = url.hostname;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    host.startsWith("127.")
  );
}

/**
 * Validate `exposedTo` once, up front. Returns the list to forward, or null
 * when the option was not given. An invalid entry fails the whole call —
 * forwarding a partially-valid list would expose tools more widely than the
 * caller asked, which is the direction that must never fail open.
 */
function readExposedTo(value: readonly string[] | undefined): string[] | null | "invalid" {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return "invalid";
  const origins: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0) return "invalid";
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      return "invalid";
    }
    if (!isPotentiallyTrustworthy(url)) return "invalid";
    origins.push(entry);
  }
  return origins;
}

/**
 * The options bag forwarded to `registerTool`: ONLY WebMCP keys. Our own
 * `scope` and `onToolEvent` are bookkeeping and must never reach the host —
 * an implementation that validates the bag strictly would reject the unknown
 * key, fall through to the bare retry, and silently drop abort-scoping or
 * exposure restrictions.
 */
function hostRegisterOptions(
  options: RegisterAgentToolsOptions | undefined,
  exposedTo: string[] | null,
): ModelContextRegisterOptions | undefined {
  const hostOptions: ModelContextRegisterOptions = {};
  if (options?.signal !== undefined) hostOptions.signal = options.signal;
  if (exposedTo !== null) hostOptions.exposedTo = exposedTo;
  return Object.keys(hostOptions).length === 0 ? undefined : hostOptions;
}

/**
 * Subscribe to the host's `toolactivated` / `toolcancel` events when the
 * detected host is an EventTarget. Feature-detected, never assumed: a host
 * without the events simply never calls the listener. Returns a stop function;
 * the listener also removes itself when `signal` aborts. A throwing callback
 * or a hostile host object can neither break registration nor escape into
 * the host's own dispatch.
 */
function watchToolEvents(
  identity: object,
  options: RegisterAgentToolsOptions | undefined,
): () => void {
  const listener = options?.onToolEvent;
  if (typeof listener !== "function") return () => undefined;
  const target = identity as {
    addEventListener?: unknown;
    removeEventListener?: unknown;
  };
  if (
    typeof target.addEventListener !== "function" ||
    typeof target.removeEventListener !== "function"
  ) {
    return () => undefined;
  }
  const add = target.addEventListener as (type: string, listener: (event: unknown) => void) => void;
  const remove = target.removeEventListener as (type: string, listener: (event: unknown) => void) => void;
  const handler = (event: unknown) => {
    try {
      if (event === null || typeof event !== "object") return;
      const type = (event as { type?: unknown }).type;
      if (type !== "toolactivated" && type !== "toolcancel") return;
      const toolName = (event as { toolName?: unknown }).toolName;
      listener({ type, toolName: typeof toolName === "string" ? toolName : "" });
    } catch { /* An observer that fails has observed nothing. */ }
  };
  const signal = options?.signal;
  const stop = () => {
    try { signal?.removeEventListener("abort", stop); } catch { /* best effort */ }
    for (const type of ["toolactivated", "toolcancel"]) {
      try { remove.call(target, type, handler); } catch { /* best effort */ }
    }
  };
  try {
    add.call(target, "toolactivated", handler);
    add.call(target, "toolcancel", handler);
  } catch {
    stop();
    return () => undefined;
  }
  if (signal !== undefined) {
    if (signal.aborted) {
      stop();
      return () => undefined;
    }
    try {
      signal.addEventListener("abort", stop, { once: true });
    } catch { /* The listener still works; it just outlives the scope. */ }
  }
  return stop;
}

/** Narrow one candidate host object, or null if it registers nothing. */
function narrowModelContext(candidate: unknown): (DetectedModelContext & { identity: object }) | null {
  if (typeof candidate !== "object" || candidate === null) return null;

  const host = candidate as Record<string, unknown>;
  const registerTool = host.registerTool;
  const provideContext = host.provideContext;
  const hasRegister = typeof registerTool === "function";
  const hasProvide = typeof provideContext === "function";
  if (!hasRegister && !hasProvide) return null;

  return {
    identity: candidate,
    registerTool: hasRegister
      ? (registerTool as ModelContextRegisterTool).bind(candidate)
      : undefined,
    provideContext: hasProvide
      ? (provideContext as ModelContextProvideContext).bind(candidate)
      : undefined,
  };
}

/**
 * Narrow the host object at runtime. A user agent may ship either the
 * incremental (`registerTool`) or the bulk (`provideContext`) style; we accept
 * whichever is present and prefer INCREMENTAL when both are.
 *
 * Incremental wins for a concrete reason: it is the only style that takes the
 * per-registration `{ signal }` option this function accepts, so preferring
 * bulk would silently ignore an argument the caller passed. An advertised
 * option that does nothing is worse than not offering it. It also matches the
 * deployed registrar in `reference/`, which matters because that file is
 * published beside this one as the same thing done for real.
 *
 * Prefer ToolManager. Older browsers expose the flat tool dictionary
 * on document or navigator instead. Only probe alternatives before an
 * actual registration, since the host may throw after accepting a tool.
 */
function detectHost(): (DetectedModelContext & { identity: object }) | null {
  try {
    const manager = (globalThis.window as unknown as { toolManager?: { registerTool?: unknown } } | undefined)?.toolManager;
    const register = manager?.registerTool;
    if (manager && typeof manager === "object" && typeof register === "function") {
      return {
        identity: manager,
        registerTool(tool, options) {
          const { name, execute, title, description, inputSchema, annotations, outputSchema = {} } = tool;
          // Use one call across draft versions. Web IDL ignores unknown
          // dictionary keys. Both names carry the same validated origins.
          const registration = options?.exposedTo
            ? { ...options, exposedToOrigins: options.exposedTo }
            : options;
          const hints = annotations && {
            ...annotations,
            effectHint: annotations.consequentialHint === true ? "consequential"
              : annotations.readOnlyHint === true ? "none"
              : annotations.effectHint ?? "unknown",
          };
          return register.call(manager, {
            name, execute,
            naturalLanguageProperties: { title, description, inputSchema, outputSchema, annotations: hints },
          }, registration);
        },
      };
    }
  } catch { /* A locked getter may still leave a legacy host available. */ }
  for (const target of ["document", "navigator"] as const) {
    try {
      const surface = (globalThis as unknown as Record<string, { modelContext?: unknown }>)[target];
      const host = narrowModelContext(surface?.modelContext);
      if (host) return host;
    } catch { /* A blocked getter must not prevent fallback or break the page. */ }
  }
  return null;
}
export function detectModelContext(): DetectedModelContext | null {
  const host = detectHost();
  if (!host) return null;
  return { registerTool: host.registerTool, provideContext: host.provideContext };
}

/**
 * One `toolactivated` / `toolcancel` lifecycle event from the host, reduced
 * to what a page needs: which tool, and which way its execution went.
 */
export type ToolLifecycleEvent = {
  type: "toolactivated" | "toolcancel";
  toolName: string;
};

export type RegisterAgentToolsOptions = {
  /**
   * Scope the registration to this signal's lifetime. Only the incremental
   * style accepts it; on a bulk-only host the tools live for the page.
   */
  signal?: AbortSignal;
  /**
   * Idempotence scope. Defaults to the sorted tool names, so re-registering
   * the same tools is a no-op while an unrelated set registers independently.
   * Pass an explicit scope to stabilize it across tool list changes.
   */
  scope?: string;
  /**
   * Origins the tools are exposed to, forwarded to the host's
   * `registerTool(tool, { exposedTo })`. Each entry must parse as a URL whose
   * origin is potentially trustworthy (HTTPS, or HTTP on localhost/loopback);
   * anything else fails the whole call as `invalid_options` before the host
   * is touched. Never forwarded on the bulk `provideContext` path, which has
   * no options bag.
   */
  exposedTo?: readonly string[];
  /**
   * Observe the host's `toolactivated` / `toolcancel` events (spec; Chromium
   * M156+). Called with `{ type, toolName }` for events on THIS registration's
   * host. A no-op where the host is not an EventTarget or never fires them.
   * The listener lives until `signal` aborts or the page unloads; a throwing
   * callback cannot break registration or dispatch.
   */
  onToolEvent?: (event: ToolLifecycleEvent) => void;
};

export type RegisterResult =
  | {
      registered: false;
      reason:
        | "unsupported"
        | "already_registered"
        | "aborted"
        /** A bulk-only host already holds a different scope's tool set. */
        | "bulk_conflict"
        | "tool_conflict"
        | "async_registration_pending"
        /** A synchronous host call threw after invocation, so its effect is indeterminate. */
        | "registration_failed";
    }
  | {
      registered: false;
      reason: "partial_registration";
      toolCount: number;
    }
  | {
      registered: false;
      /**
       * A tool name outside `[A-Za-z0-9_.-]{1,128}`, or an empty description.
       * Nothing was registered. `toolName` is the first offending name.
       */
      reason: "invalid_tool";
      toolName: string;
    }
  | {
      registered: false;
      /** `exposedTo` was not a list of trustworthy origins. Nothing registered. */
      reason: "invalid_options";
    }
  | { registered: true; toolCount: number; style: "bulk" | "incremental" };

/**
 * Register tools if — and only if — a capable browser is present.
 *
 * Never throws. A registrar that can break the host page is worse than no
 * registrar at all.
 */
export function registerAgentTools(
  tools: readonly ModelContextTool<unknown>[],
  options?: RegisterAgentToolsOptions,
): RegisterResult {
  // A signal that has already fired means the caller's scope is gone before we
  // got here (a fast unmount, a cancelled route transition). Registering would
  // publish tools nobody owns.
  if (options?.signal?.aborted) {
    return { registered: false, reason: "aborted" };
  }
  const invalid = firstInvalidTool(tools);
  if (invalid !== null) return { registered: false, reason: "invalid_tool", toolName: invalid };
  const exposedTo = readExposedTo(options?.exposedTo);
  if (exposedTo === "invalid") return { registered: false, reason: "invalid_options" };

  const host = detectHost();
  if (!host) return { registered: false, reason: "unsupported" };
  const state = stateFor(host.identity);
  const scope = registrationScope(tools, options);
  if (state.scopes.has("*") || state.scopes.has(scope)) return { registered: false, reason: "already_registered" };
  const names = tools.map(tool => tool.name);
  if (new Set(names).size !== names.length || names.some(name => state.names.has(name))) {
    return { registered: false, reason: "tool_conflict" };
  }

  let registeredToolCount = 0;
  let stopWatching: (() => void) | undefined;
  let asyncRegistrationPending = false;
  const pending: { name: string; result: PromiseLike<unknown> }[] = [];
  try {
    if (host.registerTool) {
      // Registration is not atomic and WebMCP offers no rollback. If a later
      // tool fails outright, the earlier ones are already live in the host —
      // so the failure path must still mark, or a retry would register those
      // again: duplicate executions, duplicate consent prompts, or a hard
      // failure on a host enforcing unique names. Better to report the partial
      // state than to make a retry unsafe.
      //
      // The bag forwarded to the host carries ONLY the WebMCP options —
      // `{ signal }` and `{ exposedTo }`. Our own `scope` and `onToolEvent`
      // are bookkeeping for the flags below and must never reach the host:
      // an implementation that validates the options bag strictly would
      // reject the unknown key and fail the registration.
      const hostOptions = hostRegisterOptions(options, exposedTo);
      stopWatching = watchToolEvents(host.identity, options);
      for (const tool of tools) {
        try {
          const result = host.registerTool(tool, hostOptions);
          if (result && typeof (result as PromiseLike<unknown>).then === "function") {
            asyncRegistrationPending = true;
            // The compatibility API cannot report acceptance before it settles.
            // Keep the reservation while it is pending; releaseOnRejection
            // hands back whatever the host refuses.
            pending.push({ name: tool.name, result: result as PromiseLike<unknown> });
          }
        } catch {
          // A synchronous throw does not prove the host had no observable
          // effect. Retrying could publish the tool twice, while retrying bare
          // would also discard a requested cancellation scope or narrow
          // `exposedTo` restriction. Reserve every attempted name and report
          // the indeterminate call without invoking the host again.
          const attempted = names.slice(0, registeredToolCount + 1);
          markRegistered(state, scope, attempted);
          const reservation = releaseOnAbort(options?.signal, state, scope, attempted);
          releaseOnRejection(pending, registeredToolCount - pending.length, state, reservation);
          if (registeredToolCount > 0) {
            return {
              registered: false,
              reason: "partial_registration",
              toolCount: registeredToolCount,
            };
          }
          return { registered: false, reason: "registration_failed" };
        }
        registeredToolCount += 1;
      }
      markRegistered(state, scope, names.slice(0, registeredToolCount));
      // The idempotence flags exist to survive StrictMode double-invocation and
      // HMR. When the caller scopes registration to a signal, a conforming host
      // DROPS the tools on abort — and if the flags stayed set, the next mount
      // would get `already_registered` and never re-register, leaving WebMCP
      // dead for the rest of the page's life. So release them when the scope
      // ends.
      //
      const landed = names.slice(0, registeredToolCount);
      const reservation = releaseOnAbort(options?.signal, state, scope, landed);
      releaseOnRejection(pending, registeredToolCount - pending.length, state, reservation, () => stopWatching?.());
      if (asyncRegistrationPending) return { registered: false, reason: "async_registration_pending" };
      return {
        registered: true,
        toolCount: tools.length,
        style: "incremental",
      };
    }
    if (host.provideContext) {
      // Bulk replaces, so a second scope would erase the first. See
      // readBulkOwner. The bulk style also takes no `{ signal }`: these tools
      // live for the page, and an abort does not release this scope.
      const owner = state.bulkOwner ?? null;
      if (owner !== null && owner !== scope) {
        return { registered: false, reason: "bulk_conflict" };
      }
      stopWatching = watchToolEvents(host.identity, options);
      markRegistered(state, scope, names);
      state.bulkOwner = scope;
      let result;
      try { result = host.provideContext({ tools: [...tools] }); }
      catch { return { registered: false, reason: "registration_failed" }; }
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        asyncRegistrationPending = true;
        // One call carries the whole set, so a rejection releases all of it.
        releaseOnRejection(
          names.map(name => ({ name, result: result as PromiseLike<unknown> })),
          0,
          state,
          { scope, names: [...names], released: false },
          () => stopWatching?.(),
        );
      }
      if (asyncRegistrationPending) return { registered: false, reason: "async_registration_pending" };
      return { registered: true, toolCount: tools.length, style: "bulk" };
    }
  } catch {
    if (registeredToolCount > 0) {
      // The proposed incremental API has no unregister/rollback primitive. A
      // retry would duplicate the tools that already landed (and potentially
      // duplicate consent prompts), so retain the idempotence flag and report
      // the partial state explicitly instead of pretending nothing happened.
      markRegistered(state, scope, names.slice(0, registeredToolCount));
      releaseOnAbort(options?.signal, state, scope, names.slice(0, registeredToolCount));
      return {
        registered: false,
        reason: "partial_registration",
        toolCount: registeredToolCount,
      };
    }
    // Nothing landed, so nothing can ever fire the watched events.
    stopWatching?.();
    return { registered: false, reason: "unsupported" };
  }

  return { registered: false, reason: "unsupported" };
}

/**
 * Promise-aware registration for the current browser draft. Reservations are
 * made before awaiting the host, so concurrent mounts cannot publish twice.
 * Rejections are surfaced without retrying a possibly consequential host call.
 */
export type RegisterWithFallbackResult = RegisterResult & {
  /**
   * True when the host was unsupported and `onUnsupported` ran. False in
   * every other case, including when no fallback was supplied.
   */
  fallbackInvoked: boolean;
};

/**
 * Register tools, and run a fallback when — and only when — no WebMCP host
 * exists. This is the progressive-enhancement seam: on Chrome with WebMCP
 * the agent path registers; everywhere else (Safari, Firefox, Chrome
 * without the trial) the page runs its ordinary non-agent flow instead of
 * silently offering nothing.
 *
 * The fallback runs only for `unsupported`. An `aborted`, `invalid_tool` or
 * partial registration is a caller bug or a lifecycle event, not a missing
 * platform, and invoking a fallback there could double-present the action.
 * A fallback that throws or rejects never changes the result: the tools are
 * still unregistered, and the page's own error handling owns the rest.
 */
export async function registerAgentToolsWithFallback(
  tools: readonly ModelContextTool<unknown>[],
  options?: RegisterAgentToolsOptions & {
    onUnsupported?: (result: RegisterResult) => unknown;
  },
): Promise<RegisterWithFallbackResult> {
  const result = await registerAgentToolsAsync(tools, options);
  if (result.registered || result.reason !== "unsupported" || typeof options?.onUnsupported !== "function") {
    return { ...result, fallbackInvoked: false };
  }
  try {
    const returned = options.onUnsupported(result);
    if (returned !== null && (typeof returned === "object" || typeof returned === "function")) {
      await Promise.resolve(returned).catch(() => undefined);
    }
  } catch { /* A failing fallback must not turn "unsupported" into a throw. */ }
  return { ...result, fallbackInvoked: true };
}

export async function registerAgentToolsAsync(
  tools: readonly ModelContextTool<unknown>[],
  options?: RegisterAgentToolsOptions,
): Promise<RegisterResult> {
  if (options?.signal?.aborted) return { registered: false, reason: "aborted" };
  const invalid = firstInvalidTool(tools);
  if (invalid !== null) return { registered: false, reason: "invalid_tool", toolName: invalid };
  const exposedTo = readExposedTo(options?.exposedTo);
  if (exposedTo === "invalid") return { registered: false, reason: "invalid_options" };
  const host = detectHost();
  if (!host) return { registered: false, reason: "unsupported" };
  const state = stateFor(host.identity);
  const scope = registrationScope(tools, options);
  if (state.scopes.has("*") || state.scopes.has(scope)) return { registered: false, reason: "already_registered" };
  const names = tools.map(tool => tool.name);
  if (new Set(names).size !== names.length || names.some(name => state.names.has(name))) {
    return { registered: false, reason: "tool_conflict" };
  }
  if (!host.registerTool && state.bulkOwner !== undefined) {
    return { registered: false, reason: "bulk_conflict" };
  }
  const hostOptions = hostRegisterOptions(options, exposedTo);
  const stopWatching = watchToolEvents(host.identity, options);
  markRegistered(state, scope, names);
  // Install the lifecycle listener before awaiting the first host promise.
  // This is deliberately one reservation for the complete invocation: an
  // abort releases the scope and every name immediately, including a later
  // tool whose registration promise has not settled yet. The `released` bit
  // prevents that late settlement from deleting a remount's reservations.
  const reservation = host.registerTool
    ? releaseOnAbort(options?.signal, state, scope, names)
    : { scope, names: [...names], released: false };
  // Bulk replaces the entire set; reserve the host while that promise is pending.
  if (!host.registerTool) state.bulkOwner = scope;
  let count = 0;
  // A throw during invocation may follow installation. Only a returned
  // promise rejecting establishes that the attempted tool did not land.
  let invoking = false;
  try {
    if (host.registerTool) {
      for (const tool of tools) {
        if (options?.signal?.aborted) break;
        invoking = true;
        const result = host.registerTool(tool, hostOptions);
        invoking = false;
        await result;
        count += 1;
      }
      if (options?.signal?.aborted) return { registered: false, reason: "aborted" };
      return { registered: true, toolCount: count, style: "incremental" };
    }
    invoking = true;
    const bulk = host.provideContext!({ tools: [...tools] });
    invoking = false;
    await bulk;
    return { registered: true, toolCount: tools.length, style: "bulk" };
  } catch {
    if (reservation.released && options?.signal?.aborted) {
      return { registered: false, reason: "aborted" };
    }
    if (invoking) {
      const retained = host.registerTool ? count + 1 : names.length;
      names.slice(retained).forEach(name => state.names.delete(name));
      reservation.names = names.slice(0, retained);
      return count === 0
        ? { registered: false, reason: "registration_failed" }
        : { registered: false, reason: "partial_registration", toolCount: count };
    }
    // Release names known not to have landed; retain scope and landed names on partial success.
    names.slice(count).forEach(name => state.names.delete(name));
    reservation.names = names.slice(0, count);
    // A signal that fired while the host was registering rejects that call
    // with the abort reason. That is the caller ending the scope, not a host
    // without support: report it as such. A conforming host drops the tools
    // that landed, and releaseOnAbort hands their names back.
    if (options?.signal?.aborted) {
      releaseReservation(reservation, state);
      return { registered: false, reason: "aborted" };
    }
    if (count === 0) {
      releaseReservation(reservation, state);
      // Nothing landed, so nothing can ever fire the watched events.
      stopWatching();
      return { registered: false, reason: "unsupported" };
    }
    return { registered: false, reason: "partial_registration", toolCount: count };
  }
}

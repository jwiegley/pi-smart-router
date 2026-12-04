// One instance of the router: the session whose extension runtime loaded it, the files it reads
// (the roster, Multi-Pass's labels and the prompt files the roster names), its per-session records
// (each with the ledger its session's answers feed, which prices a planned run) and cooldowns, the
// limits its models declare, the session's scope with its handoffs, work directories and default, the
// refusals of its own models for a scope their policy does not serve, a message's tag and Jev's
// request, each planned run's level record, the footer item (a run's level, effort and model), the
// provider order /smart-router prefer gives a session, the /smart-router command, what it tells
// pi-cache-optimizer, and the handlers wire() registers. No handler changes or blocks what is
// selected (src/selection.ts).
//
// createRouter only builds closures. It makes no pi.on, registration or command call, so a throw
// while it is built leaves only the two refusing models index.ts registered, and wire() makes
// every pi.on and registerCommand call in one place, after the router exists. No timer, watcher,
// socket or other handle is ever opened; the files are read at session_start, at idle prompts when
// they changed, and on demand. Jev is asked through Pi's model registry, which makes the request.
// No message text is kept: a keyed digest of it binds a plan to its message's run.
import { createHmac, randomBytes } from "node:crypto";

import type { Api, Model, ModelThinkingLevel, Usage } from "@earendil-works/pi-ai";
import { calculateContextTokens, estimateTokens } from "@earendil-works/pi-coding-agent";
import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  InputEventResult,
  MessageEndEvent,
  ModelRoute,
  ModelRouteRequest,
  SessionShutdownEvent,
} from "@earendil-works/pi-coding-agent";

import { labelsFile, needsLabels } from "./accounts.ts";
import { registerAdapter, unregisterAdapter } from "./cache-optimizer.ts";
import type { ActiveRoute } from "./cache-optimizer.ts";
import { selectPersonal, smartRouterCommand } from "./commands.ts";
import type { CommandHost, Files } from "./commands.ts";
import { ALL_LEVELS, COMMAND, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, isVirtualId, LEVEL_ENTRY, LEVEL_KEY, PROVIDER, routesLevels, SCOPE_ENTRY, VIRTUAL_API, VIRTUAL_IDS } from "./constants.ts";
import type { VirtualId } from "./constants.ts";
import { compactionFor, effortFor, eligibleRole, goalDraftChoice, pickInRole, planUserTurn } from "./decide.ts";
import type { CostFigures, Decision, LastResponder, LevelInput, Plan } from "./decide.ts";
import { HEURISTIC_MESSAGES, rolesOf } from "./demand.ts";
import type { PromptFacts, SessionDepth } from "./demand.ts";
import { turnTypeOf, turnTypeOfText } from "./effort.ts";
import {
  directoryFailedNotice,
  directoryNotice,
  escalationNotice,
  fallbackMoveNotice,
  fallbackNotice,
  firstLine,
  historyNotice,
  looksRetryable,
  promptNotice,
  refusal,
  resendNotice,
  rosterNotice,
  rosterRefusal,
  scopeCarriedNotice,
  scopeCarryFailedNotice,
  scopeMismatch,
  scopeSelectedNotice,
  scopeSelectFailedNotice,
  scopeUnreadable,
  scopeUnserved,
  stale,
  stepUpNotice,
  tagIgnoredNotice,
  tagOnlyNotice,
  unmatchedTagNotice,
} from "./errors.ts";
import type { RouterError, TagIgnored } from "./errors.ts";
import { isRecord, own } from "./files.ts";
import { activeGoalDraft } from "./goal-draft.ts";
import type { FileSystem, Loaded } from "./files.ts";
import { askJev, buildContext, jevAsk, recentMessages } from "./jev.ts";
import type { JevAsk, JevOutcome } from "./jev.ts";
import { answerOf, forgetBranch, forgetCaches, noteAnswer, noteRunEnd, seedAnswer, usable } from "./ledger.ts";
import type { Ledger } from "./ledger.ts";
import { isThrottle, recoveryChoice, recoveryStatus, REQUEST_SIZED } from "./recovery.ts";
import type { Recovery, RecoveryRequest } from "./recovery.ts";
import { localRoles, policyFromRoster } from "./local.ts";
import { isDegenerateOutput } from "./output-quality.ts";
import { orderedRoster } from "./order.ts";
import type { SessionOrder } from "./order.ts";
import { healDisplaced, isLive, isLiveOwner, join, leave, leaveScopeHandoff, ownerBySignal, personalOnlyLatched, rememberedRoster, rememberRoster, scopeLatched, sessionHash, takeScopeHandoff } from "./owners.ts";
import type { Owner, OwnerRouter, RememberedRoster, RosterMemory, Slot } from "./owners.ts";
import { promptProblem, promptStore, promptUses, scopePrompts } from "./prompts.ts";
import { providerThinkingFailure } from "./provider-thinking.ts";
import { footerText, levelRecord, readLevelRecord } from "./records.ts";
import { clock, coolFrom, Cooldowns, coolsAccount, failureKind, hasOutput, holdFrom, Holds, resolveContext } from "./resolve.ts";
import type { ResolveContext } from "./resolve.ts";
import { activeEntries, afterFailure, boundedHistory, HISTORY_LIMIT, newRecord, planApplies, predict, requireBoundedHistory, routeOther, routeOwned } from "./route.ts";
import type { BoundedHistory, Failover, LastInput, RouteInput, SessionRecord } from "./route.ts";
import { autoRoles, parseRef, roleOf, rosterFile, SCOPES, scopeSection, servesScope } from "./roster.ts";
import type { Roster, RosterV2, Scope } from "./roster.ts";
import { BUILT_IN_DEFAULT, freshForLaunch, fromHostDefault, readScope, scopeEntry, workDirectoryOf } from "./scope.ts";
import type { HostDefault, LaunchScope, ScopeEntryData, ScopeState, WorkDirectories } from "./scope.ts";
import { describeModel } from "./selection.ts";
import { parseTag } from "./tags.ts";
import type { Tagged } from "./tags.ts";
import { listenForTiers, tierSnapshot } from "./tier-query.ts";
import { TIERS } from "./tiers.ts";
import type { Tier } from "./tiers.ts";

export interface Limits {
  readonly contextWindow: number;
  readonly maxTokens: number;
}

export const DEFAULT_LIMITS: Limits = Object.freeze({ contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS });

export interface RouterOptions {
  readonly slot: Slot;
  /** Register one virtual model, with the factory's route and these limits. */
  readonly register: (id: VirtualId, limits: Limits) => void;
  /** Pi's agent directory, asked afresh on every load. */
  readonly agentDir: () => string;
  readonly now: () => number;
  /** Optional initial scope supplied by the embedding launcher, not by the selected model. */
  readonly launchScope?: LaunchScope | undefined;
  /** Test seams for the file reader. */
  readonly uid?: number | undefined;
  readonly fs?: FileSystem | undefined;
}

/**
 * How deep the session is, as the deep-session floor reads it (isDeepSession): the conversation's
 * size from the last response's usage, unknown right after a compaction or a move to another leaf,
 * and the active context's entry count, which Pi counts from the last compaction, both without a
 * read of the history. A prompt's facts and a run without a prompt read the
 * same.
 */
function depthOf(record: SessionRecord, sessionManager: unknown): SessionDepth {
  const usage = record.last?.usage;
  return { contextTokens: usage === undefined ? undefined : calculateContextTokens(usage), entries: activeEntries(sessionManager) };
}

/**
 * What a router instance keeps per session: the route records, whether it tried to record the work
 * directories' scope, and what binds a plan to the run that uses it.
 */
export interface Session extends SessionRecord {
  /** Whether this instance has tried to record the scope the work directories gave the session. It tries once. */
  directoryTried: boolean;
  /** Whether this instance has tried to record the work scope that selecting smart-router/work gives. It tries once for each selection. */
  workTried: boolean;
  /**
   * The provider order /smart-router prefer gave this session, in place of the roster's. It is kept
   * here and nowhere else: no entry and no file holds it, so a new, resumed or forked session
   * starts from the roster as written.
   */
  order: SessionOrder | undefined;
  /** The token of the latest input that planned: an input that waited for Jev plans only if no newer input has planned since. */
  plannedToken: number;
  /** Whether the footer shows an item this instance set: only then does a run without a level clear it at its start. */
  footerShown: boolean;
  /** The model of the current run's last assistant message that ended without an error: the one its record names. */
  answered: string | undefined;
  /** Scope under which the current owner-loop request was routed. */
  recoveryScope: Scope | undefined;
  /** A failure that ends the run unless Pi recovers it: said at agent_settled when no alternate answered. */
  resend: Failover | undefined;
  /**
   * The alternate last offered to Pi, which becomes the run's pick only when that model responds.
   * Pi asks twice, to offer and to confirm, and may use neither answer; the next route call, the
   * alternate's response or the run's end drops it.
   */
  recoveryPick: { id: VirtualId; ref: string; role: string; effort: NonNullable<SessionRecord["effort"]>; previous: ReadonlyArray<{ readonly ref: string; readonly status: number }>; noRecheck: boolean } | undefined;
  /** The digest of the text, without its tag, of the message whose plan `plan` holds; meaningful only while `plan` is set. */
  planDigest: string | undefined;
  /** How many idle messages the router passed since the latest prompt's run started. */
  inputsSinceRun: number;
  /** The active draft whose highest usable tier applies to this user delivery and its continuations. */
  goalRun: string | undefined;
  /** Draft identity already advised of a downgrade. Many requests may belong to one draft. */
  warnedDraft: string | undefined;
  /**
   * The digests of the texts, without tags, of the messages the router passed, busy or idle, whose
   * own runs have not started, each with how many such messages carry that text: the REMEMBERED most
   * recent texts, oldest first. A prompt's run forgets one message of its own text, so a held message
   * typed again is still remembered after the retyped one's run.
   */
  readonly remembered: Map<string, number>;
}

export interface Router extends OwnerRouter {
  /** Every route call of the router's models lands here, whichever instance registered the route. */
  dispatch(id: VirtualId, request: ModelRouteRequest, ctx: ExtensionContext): ModelRoute;
  dispatchRecovery(id: VirtualId, request: RecoveryRequest): Recovery | undefined;
  /** Register every handler and the command, once. */
  wire(pi: ExtensionAPI): void;
  /** A session's records, for status and history. */
  record(sessionId: string): Readonly<Session> | undefined;
  /** The limits the models were last registered with. */
  limits(): Readonly<Record<VirtualId, Limits>>;
}

const ALL_DEFAULT: Readonly<Record<VirtualId, Limits>> = Object.freeze({ auto: DEFAULT_LIMITS, local: DEFAULT_LIMITS, personal: DEFAULT_LIMITS, work: DEFAULT_LIMITS });
const HANDLED: InputEventResult = Object.freeze({ action: "handled" });
/** How many messages whose runs have not started a session remembers (Session.remembered). */
const REMEMBERED = 64;
/** How far back session_start looks for the latest successful response. */
const SEED_ENTRIES = 16;

const virtualIdOf = (model: Model<Api> | undefined): VirtualId | undefined =>
  model?.provider === PROVIDER && isVirtualId(model.id) ? model.id : undefined;

const THINKING_LEVELS: ReadonlySet<string> = new Set(ALL_LEVELS);
const isThinkingLevel = (value: unknown): value is ModelThinkingLevel => typeof value === "string" && THINKING_LEVELS.has(value);

/** What the ledger reads of a response entry responder() took: its model, usage, start and thinking level, each only when well formed. */
function seededAnswer(entry: unknown, usage: Usage): Parameters<typeof answerOf>[0] | undefined {
  const message = isRecord(entry) ? own(entry, "message") : undefined;
  if (!isRecord(message)) return undefined;
  const provider = own(message, "provider");
  const model = own(message, "model");
  if (typeof provider !== "string" || typeof model !== "string") return undefined;
  const timestamp = own(message, "timestamp");
  const thinkingLevel = own(message, "thinkingLevel");
  const providerThinkingLevel = own(message, "providerThinkingLevel");
  return {
    provider,
    model,
    usage,
    ...(typeof timestamp === "number" && Number.isFinite(timestamp) ? { timestamp } : {}),
    ...(isThinkingLevel(thinkingLevel) ? { thinkingLevel } : {}),
    ...(typeof providerThinkingLevel === "string" ? { providerThinkingLevel } : {}),
  };
}

/**
 * Whether Pi says the conversation's size is unknown: `ctx.getContextUsage()` gives `tokens: null`
 * right after a compaction, before the next response. A context without the call, one whose call
 * throws, and one that gives anything else say nothing.
 */
function sizeUnknown(ctx: ExtensionContext): boolean {
  try {
    const { getContextUsage } = ctx as { readonly getContextUsage?: unknown };
    if (typeof getContextUsage !== "function") return false;
    const usage: unknown = getContextUsage.call(ctx);
    return isRecord(usage) && own(usage, "tokens") === null;
  } catch {
    return false;
  }
}

/**
 * When the branch was last compacted, from a bounded read of its latest compaction entry, made only
 * back to `oldest`, the oldest entry the seed read returned, so that a branch never compacted is
 * not walked to its root: a compaction older than every seeded answer would filter nothing.
 * Undefined when there is no such entry, its time cannot be read, or `oldest` has no id (no read is
 * made).
 */
function compactedAt(view: BoundedHistory, oldest: unknown): number | undefined {
  const stopBeforeId = isRecord(oldest) && typeof oldest.id === "string" ? oldest.id : undefined;
  if (stopBeforeId === undefined) return undefined;
  const entry = view.getRecentActiveEntries({ type: "compaction", limit: 1, stopBeforeId }).at(-1);
  const stamp = isRecord(entry) && typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
  return Number.isFinite(stamp) ? stamp : undefined;
}

/** The last responder without its usage: the conversation it measured is no longer the one sent. */
const withoutSize = (last: LastResponder | undefined): LastResponder | undefined => (last === undefined ? undefined : { ref: last.ref, at: last.at });

/** The smallest known window and output budget among the picks, else the defaults. */
function smallest(decisions: readonly Decision[]): Limits {
  let contextWindow = Infinity;
  let maxTokens = Infinity;
  for (const decision of decisions) {
    if (!decision.ok) continue;
    const { model } = decision.choice;
    if (model.contextWindow > 0) contextWindow = Math.min(contextWindow, model.contextWindow);
    if (model.maxTokens > 0) maxTokens = Math.min(maxTokens, model.maxTokens);
  }
  return {
    contextWindow: Number.isFinite(contextWindow) ? contextWindow : DEFAULT_CONTEXT_WINDOW,
    maxTokens: Number.isFinite(maxTokens) ? maxTokens : DEFAULT_MAX_TOKENS,
  };
}

/** A shared window read that threw (demandWindow). */
const UNREAD = Symbol("unread");
/** The conversation an untagged input read for its demand and Jev, or UNREAD. */
type Window = readonly unknown[] | typeof UNREAD;

const sameLimits = (a: Readonly<Record<VirtualId, Limits>>, b: Readonly<Record<VirtualId, Limits>>): boolean =>
  VIRTUAL_IDS.every((id) => a[id].contextWindow === b[id].contextWindow && a[id].maxTokens === b[id].maxTokens);

/** What the scope reads of a valid roster: its work directories and its default scope. */
const memoryOf = (value: Roster): RosterMemory => ({
  directories: scopeSection(value, "work")?.directories ?? [],
  defaultScope: value.version === 2 ? (value.defaultScope ?? null) : null,
});

/** Why the host's default scope is unknown: the roster does not load, and nothing the slot keeps says it. */
const NO_ROSTER_DEFAULT = "the host's default scope is unknown: the roster does not load, and no valid roster loaded earlier in this process says it";
const OLD_MEMORY_DEFAULT = "the host's default scope is unknown: the roster does not load, and the last valid one was loaded by another version of the router, which kept no default scope";

export function createRouter(pi: ExtensionAPI, options: RouterOptions): Router {
  const { slot, now } = options;
  const files = { agentDir: options.agentDir, uid: options.uid, fs: options.fs, now };
  const roster = rosterFile(files);
  const labels = labelsFile(files);
  const prompts = promptStore(files);
  const cooldowns = new Cooldowns();
  /** The local models passed over for a few minutes because their servers could not be reached (holdFrom in src/resolve.ts). */
  const holds = new Holds();
  const records = new Map<string, Session>();
  const reported = new Set<string>();
  let limits = ALL_DEFAULT;
  let self: Owner | undefined;
  let stopTierQuery: (() => void) | undefined;
  /** The latest valid roster this instance loaded, whose work directories and default scope the slot keeps. */
  let lastLoaded: Roster | undefined;
  /** How many idle inputs this instance has seen: each one's token. */
  let inputs = 0;
  /**
   * A message's text as the records hold it: its HMAC-SHA-256 under a key each instance draws at
   * random. Equal texts give equal digests, and the text is taken as its UTF-16 code units, so the
   * digests tell apart exactly the texts === does. Unlike a bare hash, a digest is no help in
   * guessing a short text without the key.
   */
  const key = randomBytes(32);
  const digestOf = (text: string): string => createHmac("sha256", key).update(text, "utf16le").digest("base64");

  const recordOf = (sessionId: string): Session => {
    let record = records.get(sessionId);
    if (record === undefined) {
      record = {
        ...newRecord(),
        directoryTried: false,
        workTried: false,
        order: undefined,
        plannedToken: 0,
        footerShown: false,
        answered: undefined,
        recoveryScope: undefined,
        recoveryPick: undefined,
        resend: undefined,
        planDigest: undefined,
        inputsSinceRun: 0,
        goalRun: undefined,
        warnedDraft: undefined,
        remembered: new Map(),
      };
      records.set(sessionId, record);
    }
    return record;
  };

  /** A context's session manager, or undefined when the context is stale. */
  const managerOf = (ctx: ExtensionContext): unknown => {
    try {
      return ctx.sessionManager;
    } catch {
      return undefined;
    }
  };

  /**
   * What the scope reads of the roster: its work directories and default as it is now, else, while
   * it fails to load, those of the last valid roster loaded in the process (the slot keeps them),
   * else none. Never throws: an agent directory that cannot be found counts as a roster that fails
   * to load.
   */
  const rosterFacts = (): RememberedRoster | undefined => {
    try {
      const state = loaded(roster.current());
      if (state.kind === "ok") return memoryOf(state.value);
    } catch {
      // As for a roster that fails to load.
    }
    return rememberedRoster(slot);
  };

  /**
   * The session's working directory and the work directories of `facts`, which rosterFacts gave;
   * undefined without any. Never throws: a stale context has none.
   */
  const workIn = (ctx: ExtensionContext, facts: RememberedRoster | undefined): WorkDirectories | undefined => {
    try {
      const directories = facts?.directories ?? [];
      if (directories.length === 0) return undefined;
      const { cwd } = ctx;
      return typeof cwd === "string" ? { cwd, directories } : undefined;
    } catch {
      return undefined;
    }
  };

  /** The session's working directory and the work directories that rosterFacts gives now. */
  const workOf = (ctx: ExtensionContext): WorkDirectories | undefined => workIn(ctx, rosterFacts());

  /**
   * The host's default scope, rule 4 of src/scope.ts, as `facts`, which rosterFacts gave, says it.
   * With no roster known to the process, or only a memory another version kept without a default,
   * it is unknown, and a session it would decide has an unreadable scope: never personal by
   * assumption.
   */
  const hostDefault = (facts: RememberedRoster | undefined): HostDefault => {
    if (facts === undefined) return { kind: "unknown", reason: NO_ROSTER_DEFAULT };
    if (facts.defaultScope === undefined) return { kind: "unknown", reason: OLD_MEMORY_DEFAULT };
    return facts.defaultScope === null ? BUILT_IN_DEFAULT : { kind: "roster", scope: facts.defaultScope };
  };

  /**
   * A session's scope, read fail closed: the latch, the session's entry, then the work directories,
   * then the host's default, both from one rosterFacts read. A context whose session cannot be read
   * has an unreadable scope.
   */
  const scopeOf = (ctx: ExtensionContext): ScopeState => {
    const facts = rosterFacts();
    const state = readScope(managerOf(ctx), scopeLatched(slot), workIn(ctx, facts), hostDefault(facts));
    if (slot.unverifiedLaunches?.size && (fromHostDefault(state) || (state.kind === "ok" && state.source === "directory")) && slot.unverifiedLaunches.has(ctx.sessionManager.getSessionId())) {
      return { kind: "unreadable", reason: "the initial session scope could not be verified" };
    }
    return state;
  };

  /**
   * The scope a session resolves in. A scope that cannot be read resolves in work scope, the
   * narrower one: prepare() refuses smart-router/auto for it, and smart-router/local's requests,
   * which carry no account, go to the local role there as in any scope.
   */
  const resolvedScope = (ctx: ExtensionContext): Scope => {
    const scope = scopeOf(ctx);
    return scope.kind === "ok" ? scope.scope : "work";
  };

  /** The provider order /smart-router prefer gave a context's session, if any; none for a stale context. */
  const orderOf = (ctx: ExtensionContext): SessionOrder | undefined => {
    try {
      return records.get(ctx.sessionManager.getSessionId())?.order;
    } catch {
      return undefined;
    }
  };

  /**
   * A resolver context in the session's scope, or in `scope`, which only /smart-router status and
   * the limits name. smart-router/personal and smart-router/work resolve in their own scope,
   * whatever the session's is: refusalFor refuses them a session of the other scope before any
   * route, and assertSafe checks the scope again on every pick. The roster is read through the
   * provider order in effect for the session (src/order.ts), so every pick, retry and check of the
   * request sees one order.
   */
  const contextFor = (ctx: ExtensionContext, value: Roster, id: VirtualId, scope: Scope = id === "personal" || id === "work" ? id : resolvedScope(ctx)): ResolveContext =>
    resolveContext({
      roster: orderedRoster(value, orderOf(ctx)),
      catalog: ctx.modelRegistry,
      labels: needsLabels(value) ? labels.current() : undefined,
      cooldowns,
      holds,
      now: now(),
      virtualId: id,
      localOnly: id === "local",
      policy: policyFromRoster(value),
      scope,
    });

  /**
   * Every roster load passes here, so the slot keeps what the latest valid one says of the scope
   * (rosterFacts). Reading again a roster this instance already holds is no new load, so it leaves
   * in the slot a roster another instance loaded since.
   */
  const loaded = (state: Loaded<Roster>): Loaded<Roster> => {
    if (state.kind === "ok" && state.value !== lastLoaded) {
      lastLoaded = state.value;
      rememberRoster(slot, memoryOf(state.value));
    }
    return state;
  };

  /**
   * Whether Multi-Pass's labels matter with the roster as it loaded: it binds a Multi-Pass alias.
   * A roster that fails to load routes nothing, so no account is checked against them.
   */
  const labelsNeeded = (state: Loaded<Roster>): boolean => state.kind === "ok" && needsLabels(state.value);

  /** Re-read both files when they changed. Only here and on /smart-router reload, never in a route. */
  const refreshFiles = (): Loaded<Roster> => {
    const state = loaded(roster.refresh());
    if (labelsNeeded(state)) labels.refresh();
    // Jev's prompt files are John's to edit while a session runs: an edit is read where the roster's is.
    if (state.kind === "ok" && state.value.version === 2) prompts.refresh(state.value);
    return state;
  };

  /**
   * Why a model that routes by level refuses this session's scope, if it does: a scope that cannot
   * be read, a session of the other scope on smart-router/personal or smart-router/work, a
   * work-scope session under a version 1 roster, and a scope a version 2 roster has no section for.
   * Its way out is worded for a work session (chooseModel in src/errors.ts): a work or unreadable
   * scope.
   */
  const scopeRefusal = (id: VirtualId, value: Roster, ctx: ExtensionContext): RouterError | undefined => {
    const scope = scopeOf(ctx);
    if (scope.kind === "unreadable") return scopeUnreadable(id, scope.reason, true);
    // The session's scope decides, never the selection: a work session stays on work accounts.
    if ((id === "personal" || id === "work") && scope.scope !== id) return scopeMismatch(id, scope.scope, scope.source === "latch");
    if (servesScope(value, scope.scope)) return undefined;
    // Outside the latch, /smart-router scope personal can move the session.
    return scopeUnserved(id, scope.scope, value.version, scope.scope === "work", scope.source !== "latch");
  };

  /** A personal-only process refuses work or unreadable scope on every model, before classification. */
  const refusalFor = (id: VirtualId, value: Roster, ctx: ExtensionContext): RouterError | undefined => {
    if (personalOnlyLatched(slot)) {
      const scope = scopeOf(ctx);
      if (scope.kind !== "ok" || scope.scope !== "personal") {
        return refusal(id, "work scope is disabled for the router or this session's scope cannot be verified on this personal-only host", "Use a verified personal-scope session; hand-selected models and other extensions are not blocked.");
      }
      // The way out of a scope mismatch is /smart-router scope work, which this host refuses.
      if (id === "work") return refusal(id, "work scope is disabled for the router on this personal-only host", "Choose smart-router/personal or smart-router/auto with /model.");
    }
    return routesLevels(id) ? scopeRefusal(id, value, ctx) : undefined;
  };

  /** Pi's settings, for the compaction figures a route prices with; Pi's defaults (compactionFor) when they cannot be read. */
  // The input path lets a settings throw surface, through its handler's report; a route cannot
  // report and go on, and a throw here would fail the request, so it answers with Pi's defaults.
  const settingsNow = (): unknown => {
    try {
      return pi.getSettings();
    } catch {
      return undefined;
    }
  };

  const prepare = (id: VirtualId, request: ModelRouteRequest, ctx: ExtensionContext): RouteInput => {
    const { sessionManager } = ctx;
    requireBoundedHistory(id, sessionManager);
    const state = loaded(roster.current());
    // A work session: work scope, or a scope that cannot be read.
    if (state.kind !== "ok") throw rosterRefusal(id, state, resolvedScope(ctx) === "work");
    const refused = refusalFor(id, state.value, ctx);
    if (refused !== undefined) throw refused;
    const record = recordOf(sessionManager.getSessionId());
    // The thinking level this request carries and its turn type: the price assumes the effort the
    // route sends (effortFor), which follows both.
    const figures: CostFigures = { ledger: record.ledger, thinking: request.thinkingLevel, turn: turnTypeOf(request.messages) };
    return { id, request, rc: contextFor(ctx, state.value, id), record, figures, compaction: compactionFor(settingsNow(), id), depth: depthOf(record, sessionManager) };
  };

  // auto declares the smallest window and output budget among the first available candidate of
  // every role it can reach; local declares its first available candidate's. The limits are the
  // process's, not the registering session's: under a version 2 roster, auto reaches every level
  // role of both scopes, each resolved in its own scope, and the local role is resolved in each. A
  // version 1 roster serves only personal scope, and resolves the same in either.
  // smart-router/personal and smart-router/work declare what auto would for their one scope. The
  // candidates are read in the provider order of the session that computes them, so /smart-router
  // prefer computes them again (commandHost.setOrder).
  const computeLimits = (ctx: ExtensionContext, value: Roster): Record<VirtualId, Limits> => {
    const scopes: readonly Scope[] = value.version === 2 ? SCOPES : ["personal"];
    const picks = (id: VirtualId, roles: (scope: Scope) => Iterable<string>, among: readonly Scope[] = scopes): Decision[] =>
      among.flatMap((scope) => {
        const rc = contextFor(ctx, value, id, scope);
        return [...roles(scope)].map((role) => pickInRole(rc, role, { fallback: false, code: "limits" }));
      });
    const auto = smallest(picks("auto", (scope) => autoRoles(value, scope)));
    const roles = localRoles(value.local);
    const local = roles.length === 0 ? DEFAULT_LIMITS : smallest(picks("local", () => roles));
    const scoped = (scope: Scope): Limits => (scopes.includes(scope) ? smallest(picks(scope, (name) => autoRoles(value, name), [scope])) : DEFAULT_LIMITS);
    return { auto, local, personal: scoped("personal"), work: scoped("work") };
  };

  // Pi's catalog keeps the object a registration produced until the next registration, so the
  // slot maps each object to the owner whose registration produced it.
  const registerModels = (ctx: ExtensionContext): void => {
    for (const id of VIRTUAL_IDS) {
      options.register(id, limits[id]);
      const model = ctx.modelRegistry.find(PROVIDER, id);
      if (model !== undefined && self !== undefined) slot.registered.set(model, self);
    }
  };

  /** Whether a registration that neither this owner nor a live sibling made holds any of the models. */
  const displaced = (ctx: ExtensionContext): boolean =>
    VIRTUAL_IDS.some((id) => {
      const current = ctx.modelRegistry.find(PROVIDER, id);
      const holder = current === undefined ? undefined : slot.registered.get(current);
      return holder === undefined || (holder !== self && !isLiveOwner(slot, holder));
    });

  const heal = (ctx: ExtensionContext): boolean => {
    if (self === undefined || !displaced(ctx)) return false;
    registerModels(ctx);
    return true;
  };

  const responder = (entry: unknown): LastResponder | undefined => {
    const message = isRecord(entry) ? entry.message : undefined;
    if (!isRecord(entry) || !isRecord(message) || message.role !== "assistant") return undefined;
    const { provider, model, stopReason } = message;
    if (typeof provider !== "string" || typeof model !== "string" || provider === PROVIDER || message.api === VIRTUAL_API) return undefined;
    if (stopReason === "error" || stopReason === "aborted" || isDegenerateOutput(message)) return undefined;
    const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    const at = Number.isFinite(stamp) ? stamp : typeof message.timestamp === "number" ? message.timestamp : now();
    return { ref: `${provider}/${model}`, at, usage: usable(message.usage) ? message.usage : undefined };
  };

  /**
   * The latest successful physical response on the branch, from a bounded read. The same entries,
   * oldest first, seed the ledger: each one's cache, at its entry's time, so that a resumed
   * session's warm model is priced warm. A response before a smaller prompt of the same model is
   * forgotten there, as the ledger forgets any rewritten conversation (seedAnswer), and a response
   * older than the branch's latest compaction, which measured a conversation that is gone, seeds
   * nothing. Without a ledger, nothing is seeded into one.
   */
  const seed = (view: BoundedHistory, ledger: Ledger | undefined, ctx: ExtensionContext): LastResponder | undefined => {
    const entries = view.getRecentActiveEntries({ type: "message", messageRole: "assistant", limit: SEED_ENTRIES });
    const compacted = ledger === undefined || entries.length === 0 ? undefined : compactedAt(view, entries[0]);
    let last: LastResponder | undefined;
    for (const entry of entries) {
      const found = responder(entry);
      if (found === undefined) continue;
      last = found;
      if (compacted !== undefined && found.at < compacted) continue;
      const answered = found.usage === undefined ? undefined : seededAnswer(entry, found.usage);
      if (answered !== undefined && ledger !== undefined) seedAnswer(ledger, answerOf(answered, ctx.modelRegistry.find(answered.provider, answered.model), found.at));
    }
    return last;
  };

  /**
   * The level a resumed session's latest run needed: its latest level record's, or an earlier
   * version's record's tier, when that record is of the session's scope and the roster still serves
   * it. A correction is a label for a run, not a run's level, and seeds nothing; neither does an
   * entry the router did not write, nor a record of the other scope.
   */
  const seedLevel = (view: BoundedHistory, value: Roster, scope: Scope): Tier | undefined => {
    const record = readLevelRecord(view.getLatestCustomEntry(LEVEL_ENTRY, { scope: "active" }));
    if (record === undefined || record.source === "correction" || record.scope !== scope || scopeSection(value, scope) === undefined) return undefined;
    return record.need ?? record.tier;
  };

  // What pi-cache-optimizer reads through the adapter, for the owner's session: the run's plan,
  // else the run's pick, else what a continuation would pick now; nothing when the request would be
  // refused. Only the owner's own loop and its message_end change it.
  const activeRoute = (id: VirtualId): ActiveRoute | undefined => {
    try {
      const owner = self;
      if (owner === undefined) return undefined;
      const { ctx } = owner;
      const state = loaded(roster.current());
      if (state.kind !== "ok" || boundedHistory(ctx.sessionManager) === undefined) return undefined;
      // smart-router/auto has no pick in a scope that prepare() refuses it for.
      if (refusalFor(id, state.value, ctx) !== undefined) return undefined;
      const rc = contextFor(ctx, state.value, id);
      const record = records.get(owner.sessionId) ?? newRecord();
      const at = now();
      const answer = (model: Model<Api>, status: ActiveRoute["status"]): ActiveRoute => ({ provider: model.provider, modelId: model.id, api: model.api, status, at });
      const { plan, runPick } = record;
      if (plan !== undefined && planApplies(plan, id, rc)) {
        // The run's first request takes the planned model, or refuses when the plan found none.
        return plan.decision.ok ? answer(plan.decision.choice.model, "planned") : undefined;
      }
      if (runPick?.id === id) {
        const ref = parseRef(runPick.ref);
        return ref === undefined ? undefined : { provider: ref.provider, modelId: ref.id, api: rc.catalog.find(ref.provider, ref.id)?.api, status: "selected", at };
      }
      // No request exists yet: the price assumes the selected thinking level, which Pi sends, for a
      // run without a prompt, which starts with an extension's message: an ordinary turn unless its
      // text says planning, which is not known here.
      const figures: CostFigures = { ledger: record.ledger, thinking: pi.getThinkingLevel(), turn: "main_loop" };
      const predicted = predict(rc, record, figures, compactionFor(settingsNow(), id), depthOf(record, ctx.sessionManager));
      return predicted.ok ? answer(predicted.choice.model, "selected") : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * A notice, when the session has a UI. A notice that throws is dropped: it is said beside a route
   * (an escalation, a chain move) or a plan (a step-up, a chain pick), and must never fail the
   * request or undo the record that the route or plan has already made.
   */
  const notify = (ctx: ExtensionContext, text: string, type: "info" | "warning" | "error"): void => {
    try {
      if (ctx.hasUI) ctx.ui.notify(text, type);
    } catch {
      // Nothing to do: the routing result and the record stand without the notice.
    }
  };

  /**
   * The footer's one item, under its own key (footerText): a run's level, the thinking effort its
   * latest request carried and the model, or none. A session that shows none is not told so again.
   */
  const showFooter = (ctx: ExtensionContext, record: Session, text: string | undefined): void => {
    if (text === undefined && !record.footerShown) return;
    record.footerShown = text !== undefined;
    try {
      ctx.ui.setStatus(LEVEL_KEY, text);
    } catch {
      // The footer is a courtesy.
    }
  };

  /** Append a scope entry, and say whether it was recorded. */
  const recordScope = (ctx: ExtensionContext, data: ScopeEntryData, recorded: string, failed: (reason: string) => string): string | undefined => {
    let failure: string | undefined;
    try {
      pi.appendEntry(SCOPE_ENTRY, data);
    } catch (error) {
      failure = firstLine(error);
    }
    if (failure === undefined) notify(ctx, recorded, "info");
    else notify(ctx, failed(failure), "error");
    return failure;
  };

  /** A fork or /new records the scope it carries. */
  const carryScope = (ctx: ExtensionContext): boolean => {
    const file = ctx.sessionManager.getSessionFile();
    const scope = typeof file === "string" ? takeScopeHandoff(slot, file) : undefined;
    if (scope === undefined) return false;
    const failure = recordScope(ctx, scopeEntry(scope, "carried", now()), scopeCarriedNotice(scope), (reason) => scopeCarryFailedNotice(scope, reason));
    if (failure !== undefined && options.launchScope !== undefined) (slot.unverifiedLaunches ??= new Set()).add(ctx.sessionManager.getSessionId());
    return true;
  };

  /** Seed only a new, unmarked root conversation. Old implicit work scopes never become personal. */
  const recordLaunch = (ctx: ExtensionContext): void => {
    const launch = options.launchScope;
    if (launch === undefined) return;
    const before = scopeOf(ctx);
    if (!fromHostDefault(before) && !(before.kind === "ok" && before.source === "directory")) return;
    if (launch === "personal-outside-work" && before.kind === "ok" && before.source === "directory") return;
    const scope = launch === "personal-outside-work" ? "personal" : launch;
    try {
      if (!freshForLaunch(ctx.sessionManager)) return;
      if (before.kind !== "ok") throw new Error(before.reason);
      if (launch === "personal-outside-work" && !ctx.cwd.startsWith("/")) throw new Error("Pi cannot verify the working directory");
      pi.appendEntry(SCOPE_ENTRY, scopeEntry(scope, "launch", now()));
      const after = scopeOf(ctx);
      if (after.kind !== "ok" || after.source !== "launch" || after.scope !== scope) throw new Error("the initial scope entry is not visible");
    } catch (error) {
      const reason = `the launcher's initial scope could not be verified: ${firstLine(error)}`;
      (slot.unverifiedLaunches ??= new Set()).add(ctx.sessionManager.getSessionId());
      notify(ctx, `pi-smart-router: ${reason}.`, "error");
    }
  };

  /**
   * The work directories decide a session's scope on every read (scopeOf), so a roster load that
   * lists a running session's directory moves it at once. The first time they do, at session start,
   * at the next idle input or at the start of the next run, the router records the scope as a work
   * entry, so that it no longer depends on the roster, and says so. Never from prepare(), which can
   * run for another session's request. It tries once per session: a session whose entry cannot be
   * written is told once, and stays in work scope while the roster lists its directory.
   */
  const recordDirectory = (ctx: ExtensionContext): void => {
    const scope = scopeOf(ctx);
    const work = workOf(ctx);
    const directory = work === undefined ? undefined : workDirectoryOf(work.cwd, work.directories);
    if (scope.kind !== "ok" || scope.source !== "directory" || work === undefined || directory === undefined) return;
    const record = recordOf(ctx.sessionManager.getSessionId());
    if (record.directoryTried) return;
    record.directoryTried = true;
    recordScope(ctx, scopeEntry("work", "directory", now()), directoryNotice(work.cwd, directory), (reason) => directoryFailedNotice(work.cwd, directory, reason));
  };

  /**
   * smart-router/work is the work scope's model: a session that selects it is a work session from
   * then on, as after /smart-router scope work, and the scope is recorded so that it holds whatever
   * is selected later. It is tried once for each selection, at the selection, at session start and
   * at the next idle input, and never on a personal-only host, where the model refuses instead.
   * A session the latch, an entry or the work directories put in work scope needs no entry of its
   * own; one the host's default puts there does, since a roster whose default turns personal would
   * move it without asking.
   * The other direction is never taken here: smart-router/personal in a work session asks first
   * (selectPersonal), and refuses until the session is moved.
   */
  const alignWork = (ctx: ExtensionContext, id: VirtualId | undefined = virtualIdOf(ctx.model), selected = false): void => {
    if (id !== "work" || personalOnlyLatched(slot)) return;
    const scope = scopeOf(ctx);
    const record = recordOf(ctx.sessionManager.getSessionId());
    if (!selected && ((scope.kind === "ok" && scope.source === "launch") || (scope.kind === "unreadable" && slot.unverifiedLaunches?.has(ctx.sessionManager.getSessionId())))) return;
    if (scope.kind === "ok" && scope.scope === "work" && !fromHostDefault(scope)) return;
    if (record.workTried) return;
    record.workTried = true;
    recordScope(ctx, scopeEntry("work", "command", now()), scopeSelectedNotice(), scopeSelectFailedNotice);
  };

  // The restored selection is left as it is. The scope a fork or /new carries is recorded first,
  // and the scope the work directories give is recorded as soon as the roster is read. Each step
  // reports its own failure and lets the rest run.
  const start = (ctx: ExtensionContext, reason: string): void => {
    const { sessionManager } = ctx;
    const sessionId = sessionManager.getSessionId();
    if (self !== undefined) leave(slot, self);
    self = { router: api, ctx, sessionId, hash: sessionHash(sessionId) };
    join(slot, self);
    const step = <T>(run: () => T): T | undefined => guarded("session_start", ctx, run);
    const carried = step(() => carryScope(ctx));
    step(() => registerAdapter(slot));
    stopTierQuery?.();
    stopTierQuery = listenForTiers(pi.events, sessionManager, () => {
      if (!self || !isLiveOwner(slot, self) || self.sessionId !== sessionManager.getSessionId()) return undefined;
      const owners = [...slot.owners].filter((o) => isLiveOwner(slot, o) && o.ctx.sessionManager === sessionManager);
      if (owners.length !== 1 || owners[0] !== self) return undefined;
      const state = loaded(roster.current());
      if (state.kind !== "ok" || refusalFor("auto", state.value, ctx) !== undefined) return undefined;
      const scope = scopeOf(ctx);
      return scope.kind === "ok" ? tierSnapshot(contextFor(ctx, state.value, scope.scope)) : undefined;
    });
    const state = step(refreshFiles);
    if (carried === false && (reason === "startup" || reason === "new")) step(() => recordLaunch(ctx));
    step(() => recordDirectory(ctx));
    step(() => alignWork(ctx));
    if (state !== undefined) {
      step(() => {
        limits = state.kind === "ok" ? computeLimits(ctx, state.value) : ALL_DEFAULT;
      });
    }
    step(() => registerModels(ctx));
    const view = boundedHistory(sessionManager);
    // Right after a compaction Pi knows no size yet: no answer on the branch measured the conversation
    // as it is now, so none seeds a cache, and the last responder has no usage until the next answer.
    const compacted = sizeUnknown(ctx);
    const last = view === undefined ? undefined : step(() => seed(view, compacted ? undefined : recordOf(sessionId).ledger, ctx));
    if (last !== undefined) recordOf(sessionId).last = compacted ? withoutSize(last) : last;
    // A resumed session's level is its latest run's, so that it returns from the chain as a running one does.
    const need = view === undefined || state?.kind !== "ok" ? undefined : step(() => seedLevel(view, state.value, resolvedScope(ctx)));
    if (need !== undefined) recordOf(sessionId).need = need;
    const notice = state !== undefined && state.kind !== "ok" ? rosterNotice(state) : view === undefined ? historyNotice() : undefined;
    if (notice !== undefined) notify(ctx, notice, "warning");
    // A prompt file that cannot be used stops no route, so it is said once here; status says it too.
    const unusable = state?.kind === "ok" && state.value.version === 2 && state.value.classifier !== undefined ? promptProblem(promptUses(state.value, prompts.read)) : undefined;
    if (unusable !== undefined) notify(ctx, promptNotice(unusable), "warning");
  };

  /**
   * An idle input heals a displaced registration and drops the plan, the pending level and the last
   * input, which it returns: an extension's resend of the same text plans with its level again.
   */
  const resetInput = (ctx: ExtensionContext): LastInput | undefined => {
    if (!ctx.isIdle()) return undefined;
    heal(ctx);
    const record = recordOf(ctx.sessionManager.getSessionId());
    const previous = record.lastInput;
    record.plan = undefined;
    record.planDigest = undefined;
    record.pendingLevel = undefined;
    record.lastInput = undefined;
    return previous;
  };

  /**
   * Jev's answer about a message, asked with what jevAsk gave. Jev reads the text without its tag
   * and the conversation before it (the message is not in the session yet), both redacted and then
   * cut to the classifier's caps, with the instructions and the scope's descriptions as the roster
   * gives them, inline or from its prompt files (src/prompts.ts). An untagged message's conversation
   * is `window`, the one read its demand's heuristics share (planInput), and when that read threw,
   * Jev fails as an error without a request; a tagged message's opinion reads its own. Never rejects: a prompt file that cannot be used fails as `prompt`, and a request
   * that cannot be built, such as for text too long to redact, as an error, both before anything is
   * sent.
   */
  const askFor = (ctx: ExtensionContext, ask: JevAsk, text: string, value: RosterV2, scope: Scope, window?: Window): Promise<JevOutcome> => {
    const { settings, history } = ask;
    try {
      const given = scopePrompts(value, scope, prompts.read);
      if (!given.ok) return Promise.resolve<JevOutcome>({ kind: "failure", model: settings.model, failure: "prompt", ms: 0 });
      // The conversation could not be read: nothing is sent, as when Jev's own read threw.
      if (window === UNREAD) return Promise.resolve<JevOutcome>({ kind: "failure", model: settings.model, failure: "error", ms: 0 });
      const descriptions: Record<Tier, string> = given.descriptions;
      const { messages } = settings.context;
      const entries = messages === 0 ? [] : (window ?? history.getRecentActiveEntries({ type: "message", limit: messages * 4 }));
      const recent = recentMessages(entries, messages);
      return askJev(ctx.modelRegistry, settings, buildContext(text, recent, descriptions, settings.context, given.instructions, settings.typedJudgment === true), now);
    } catch {
      return Promise.resolve<JevOutcome>({ kind: "failure", model: settings.model, failure: "error", ms: 0 });
    }
  };

  /** A tagged run's opinion lands in its pending level while that is still the session's and this input's. */
  const landOpinion =
    (sessionId: string, record: Session, token: number) =>
    (jev: JevOutcome): void => {
      const pending = records.get(sessionId) === record ? record.pendingLevel : undefined;
      if (pending?.token === token) pending.jev = jev;
    };

  /**
   * Plan an idle input's run with the session as it is now: after a wait, its selection, scope and
   * roster may have moved. `roles`: what the heuristics read of the input's window (rolesOf), none
   * for a run that read none; the conversation's size and the active context's entry count are read
   * here, without a read of the history.
   */
  const plan = (ctx: ExtensionContext, record: Session, text: string, digest: string, level: LevelInput, token: number, roles: readonly string[]): Plan | undefined => {
    if (!ctx.isIdle()) return undefined;
    const { sessionManager } = ctx;
    const state = loaded(roster.current());
    const id = virtualIdOf(ctx.model);
    if (id === undefined || state.kind !== "ok" || boundedHistory(sessionManager) === undefined) return undefined;
    // The selected model refuses this scope at the run's first request, so there is no run to plan.
    if (refusalFor(id, state.value, ctx) !== undefined) return undefined;
    const rc = contextFor(ctx, state.value, id);
    const facts: PromptFacts = { ...depthOf(record, sessionManager), roles };
    // The thinking level the run's first request carries: Pi sends the selected one, the route turns
    // it into the effort for that request's turn, whose last message is this prompt, and the price
    // assumes that effort too.
    const figures: CostFigures = { ledger: record.ledger, thinking: pi.getThinkingLevel(), turn: turnTypeOfText(text) };
    const planned = planUserTurn({ rc, text, last: record.last, now: now(), compaction: compactionFor(pi.getSettings(), id), level, facts, figures });
    record.plan = planned;
    record.planDigest = digest;
    record.plannedToken = token;
    return planned;
  };

  /**
   * Whether a plan or a pending level made for a message belongs to the run a prompt starts. The
   * message's text and the prompt are compared by their digests (digestOf).
   * Pi starts a message's run once the message's input handlers return, whenever that is: two
   * messages that overlap a Jev wait start their runs in either order, and a message a later
   * extension's async input handler holds, even one typed while a run streamed, can start its run
   * after other messages have planned and run. So a prompt that is the plan's message's text is that
   * message's run, and a prompt that is the text of another message the router remembers (passed,
   * busy or idle, and not yet started) is that other message's run and takes no plan.
   *
   * Pi expands a template or skill after the input handlers, and a later extension can change the
   * text, so a prompt can match no message's text. Such a run is the plan's message's only when that
   * is the one idle message since the latest prompt's run started; with two, it cannot be told whose
   * and is neither's. A custom message's run is no message's run, so it restarts neither the count
   * nor what is remembered. What remains:
   * - identical texts cannot be told apart, so a message's run can take the plan of another message
   *   with the same text;
   * - a stray message whose own prompt a later handler also expands or changes matches no text, so it
   *   can still take the plan of the one idle message counted;
   * - a message held while REMEMBERED newer messages pass is forgotten, so its run, too, can take
   *   the plan of the one idle message counted;
   * - a counted message that never starts its own run (one a later extension handles, an idle RPC
   *   steer or follow_up, a prompt() that throws) leaves the next expanded or changed run unplanned.
   *   A run that drops a tagged plan, a prompt's or a custom message's, says so (unmatchedTagNotice);
   *   under version 1, which has no tags, it goes unplanned without a notice;
   * - a message a later extension rewrites into the text of a steer the router still remembers goes
   *   unplanned, which is the safe direction, but its run forgets one message of that text, the
   *   steer's: the steer's own run, when it starts, can then take the plan of the one idle message
   *   counted.
   */
  const ownsRun = (record: Session, digest: string | undefined, prompt: string): boolean =>
    digest !== undefined && (digest === prompt || (!record.remembered.has(prompt) && record.inputsSinceRun === 1));

  /** Remember a message until its own run starts: the REMEMBERED most recent texts, each counted, the oldest forgotten first. */
  const remember = (record: Session, digest: string): void => {
    const { remembered } = record;
    const count = remembered.get(digest) ?? 0;
    remembered.delete(digest);
    remembered.set(digest, count + 1);
    for (const oldest of remembered.keys()) {
      if (remembered.size <= REMEMBERED) break;
      remembered.delete(oldest);
    }
  };

  /** A prompt's run started: forget one message of its text. */
  const forgetOne = (record: Session, digest: string): void => {
    const count = record.remembered.get(digest) ?? 0;
    if (count > 1) record.remembered.set(digest, count - 1);
    else record.remembered.delete(digest);
  };

  /**
   * The bounded conversation window read for an untagged idle input on auto, or on tiered local.
   * Auto requires a readable, served scope. The window holds HEURISTIC_MESSAGES messages, or four
   * for each message Jev reads when that is more. UNREAD makes Jev fail without a request and
   * leaves the heuristics no conversation; local never asks Jev.
   */
  const demandWindow = (ctx: ExtensionContext, id: VirtualId | undefined, value: Roster | undefined, scope: ScopeState): Window | undefined => {
    const history = boundedHistory(ctx.sessionManager);
    if (!ctx.isIdle() || value?.version !== 2 || history === undefined) return undefined;
    if (id !== undefined && routesLevels(id)) {
      if (scope.kind !== "ok" || scopeSection(value, scope.scope) === undefined) return undefined;
    } else if (id !== "local" || value.local?.levels === undefined) return undefined;
    const limit = Math.max(4 * (value.classifier?.context.messages ?? 0), HEURISTIC_MESSAGES);
    try {
      return history.getRecentActiveEntries({ type: "message", limit });
    } catch {
      return UNREAD;
    }
  };

  // The decision point: a prompt typed while the session is idle plans its run. Input that
  // arrives while a run starts or streams (steering, follow-ups) neither plans nor drops; its tag
  // is removed with a notice. A roster edit read here that lists the session's directory is
  // recorded before the run is planned, and nothing is planned for a scope smart-router/auto
  // refuses (plan()), where Jev is not asked either (jevAsk). A version 2 run on auto takes the
  // level its last input planned with when an extension resends that text (pi-idle-check), else
  // its tag's, with Jev's opinion asked and recorded without waiting, else its demand's, from Jev's
  // answer, waited for, and the heuristics (demandWindow). The plan and its pending level carry the
  // digest of the message's text, which binds them to the run the message's prompt starts.
  const planInput = async (event: InputEvent, ctx: ExtensionContext, tagged: Tagged | undefined, previous: LastInput | undefined): Promise<void> => {
    const tier = tagged?.tier;
    const text = tagged === undefined ? event.text : tagged.text;
    const digest = digestOf(text);
    const { sessionManager } = ctx;
    const sessionId = sessionManager.getSessionId();
    const record = recordOf(sessionId);
    // A message typed while a run streams can still start a run of its own, when a later handler
    // holds it until that run ends: its text tells its run from the messages that plan meanwhile.
    remember(record, digest);
    const draft = activeGoalDraft(sessionManager);
    if (!ctx.isIdle()) {
      if (tier !== undefined) notify(ctx, tagIgnoredNotice(tier, "busy"), "warning");
      return;
    }
    const token = ++inputs;
    record.inputsSinceRun += 1;
    const state = refreshFiles();
    guarded("input", ctx, () => recordDirectory(ctx));
    guarded("input", ctx, () => alignWork(ctx));
    const id = virtualIdOf(ctx.model);
    const value = state.kind === "ok" ? state.value : undefined;
    if (tier !== undefined && !(draft !== undefined && id !== undefined && tier === "super")) {
      const why: TagIgnored | undefined =
        (id === undefined || !routesLevels(id)) && !(id === "local" && value?.version === 2 && value.local?.levels !== undefined)
          ? { selection: describeModel(ctx.model) }
          : value?.version === 1
            ? "version"
            : id !== undefined && routesLevels(id) && value !== undefined && scopeRefusal(id, value, ctx) !== undefined
              ? "scope"
              : undefined;
      if (why !== undefined) notify(ctx, tagIgnoredNotice(tier, why), "warning");
    }
    // An extension's resend of the latest message's text (pi-idle-check) keeps that message's level.
    const reused = tagged === undefined && event.source === "extension" && previous?.digest === digest && (previous.level.goal !== true || draft !== undefined) ? previous.level : undefined;
    const scope = scopeOf(ctx);
    const blocked = value !== undefined && id !== undefined && refusalFor(id, value, ctx) !== undefined;
    // A resend retains its message's tag, including while a goal draft is active.
    const draftTag = tier ?? reused?.tag;
    const goal = !blocked && id !== undefined && value !== undefined && draft !== undefined && (draftTag === undefined || draftTag === "super");
    const ask = blocked ? undefined : jevAsk({
      idle: ctx.isIdle(),
      selection: id,
      roster: value,
      history: boundedHistory(sessionManager),
      scope,
      resend: reused !== undefined,
    });
    // jevAsk gives an ask only under a version 2 roster, in a scope that reads: its request is built for both.
    const asked = ask !== undefined && value?.version === 2 && scope.kind === "ok" ? { ask, value, scope: scope.scope } : undefined;
    // An untagged run's level is its demand's: one bounded read of the conversation serves both the
    // heuristics and Jev's context. A tagged run, or one that reuses a tagged message's level, reads
    // none for it; an extension's resend of an untagged message reads it again for its own facts.
    const window = !goal && tier === undefined && reused?.tag === undefined ? demandWindow(ctx, id, value, scope) : undefined;
    // Level input counts on version 2 auto and tiered local. Legacy local and version 1 ignore it;
    // plan() plans nothing off the router's own models.
    let level: LevelInput = goal ? { goal: true } : reused ?? (tier === undefined ? {} : { tag: tier });
    let opinion = false;
    if (asked !== undefined && (tier !== undefined || goal)) {
      opinion = true;
      void askFor(ctx, asked.ask, text, asked.value, asked.scope)
        .then(landOpinion(sessionId, record, token))
        .catch(() => {
          // An opinion only feeds the record, so there is nothing to do when landing it fails.
        });
    } else if (asked !== undefined) {
      const jev = await askFor(ctx, asked.ask, text, asked.value, asked.scope, window);
      // The session ended during the wait, or a newer message has planned since. A stale token
      // alone does not stop it: an earlier message whose answer comes first plans its own run.
      if (records.get(sessionId) !== record || record.plannedToken > token) return;
      level = { jev };
    }
    const planned = plan(ctx, record, text, digest, level, token, window === undefined || window === UNREAD ? [] : rolesOf(window.map((entry) => (isRecord(entry) ? own(entry, "message") : undefined))));
    const planLevel = planned?.level;
    if (planned === undefined || planLevel === undefined || planned.signal === "local") return;
    record.pendingLevel = { token, digest, level: planLevel, keyword: { signal: planned.signal, reason: planned.reason }, at: now(), jev: opinion ? "pending" : level.jev, started: false };
    record.lastInput = { digest, level };
    // The plan shows its level and the model it picked; the run's first request adds the effort it
    // carries. A plan that found no model shows none: its run is refused at its first request.
    showFooter(ctx, record, planned.decision.ok ? footerText({ tier: planLevel.need, model: planned.decision.choice.model.id }) : undefined);
    if (planLevel.steppedUp && planned.decision.ok) notify(ctx, stepUpNotice(planLevel.need, planLevel.tier, planned.decision.choice.model.id), "info");
    // A chain model is another vendor's or a LAN host's, so the run says where it goes.
    if (planLevel.fallback === true && planned.decision.ok) notify(ctx, fallbackNotice(planLevel.tier, planned.decision.choice.role, planned.decision.choice.model.id), "info");
  };

  /** Whether a model is one of a scope's fallback chain under the roster as it is now; false when the roster does not load. */
  const inChain = (scope: Scope, ref: string): boolean => {
    const state = roster.current();
    if (state.kind !== "ok") return false;
    const role = roleOf(state.value, ref)?.name;
    const section = scopeSection(state.value, scope);
    return role !== undefined && (section?.fallback?.includes(role) === true || TIERS.some((tier) => section?.levels[tier].fallback?.includes(role) === true));
  };

  /**
   * A run's own pick failed, before any output of that request, on its account's limit or because
   * its server could not be reached, with an error Pi does not retry: the run ends there. The
   * router cannot go on by itself, so it says what happened and what to do (resendNotice): send the
   * request again when nothing was done, ask to continue when the run had already answered or run
   * tools, and where that goes, which is what a new run's plan would pick now. A model picked by
   * hand is no pick of the router's, and gets no notice.
   */
  const sayResend = (ctx: ExtensionContext, record: Session, value: Roster, failover: Failover): void => {
    const id = virtualIdOf(ctx.model);
    if (id === undefined || record.runPick?.id !== id || refusalFor(id, value, ctx) !== undefined) return;
    const rc = contextFor(ctx, value, id);
    const parsed = parseRef(failover.ref);
    const cause = failover.kind === "unreachable" ? { unreachable: true as const } : { account: parsed?.provider ?? "", until: clock(cooldowns.until(failover.ref, rc.now) ?? rc.now) };
    // A new run starts in its level's role, the one this run's level had; on smart-router/local, in the local role.
    const section = rc.localOnly ? undefined : scopeSection(value, rc.scope);
    const tier = record.pendingLevel?.level.tier;
    const start = section !== undefined && tier !== undefined ? section.levels[tier].role : rc.localOnly ? eligibleRole(rc, failover.ref) : undefined;
    const next = afterFailure(rc, failover, start);
    const chain = next !== undefined && !rc.localOnly && inChain(rc.scope, next.ref) ? next.role : undefined;
    notify(
      ctx,
      resendNotice(id, {
        modelId: parsed?.id ?? failover.ref,
        cause,
        partway: record.answered !== undefined,
        next: next === undefined ? undefined : { role: chain, modelId: next.model.id },
        work: rc.scope === "work",
      }),
      "warning",
    );
  };

  const messageEnd = (event: MessageEndEvent, ctx: ExtensionContext): void => {
    const { message } = event;
    if (message.role === "user") {
      const draft = activeGoalDraft(ctx.sessionManager);
      if (draft !== undefined) {
        const record = recordOf(ctx.sessionManager.getSessionId());
        record.goalRun = draft;
      }
      return;
    }
    if (message.role !== "assistant" || message.provider === PROVIDER || message.api === VIRTUAL_API) return;
    const sessionId = ctx.sessionManager.getSessionId();
    const ref = `${message.provider}/${message.model}`;
    const pending = records.get(sessionId);
    const recovered = pending?.recoveryPick;
    if (pending !== undefined && recovered !== undefined && recovered.ref === ref && virtualIdOf(ctx.model) === recovered.id) {
      pending.recoveryPick = undefined;
      // Only an alternate that answered settles the failure: one that failed too leaves what to do to be said.
      if (message.stopReason !== "error") pending.resend = undefined;
      const left = pending.runPick?.ref;
      const scope = pending.recoveryScope;
      // A run that recovery moves from its level's model onto the scope's chain says so, as a retry's move does.
      if (routesLevels(recovered.id) && scope !== undefined && left !== undefined && !inChain(scope, left) && inChain(scope, ref)) {
        notify(ctx, fallbackMoveNotice(parseRef(left)?.id ?? left, recovered.role, message.model), "info");
      }
      // Nothing cooled a throttled model or an adapter's bad mapping: a re-check would send the
      // run straight back to it.
      if (left !== undefined && parseRef(left)?.provider !== message.provider && !recovered.noRecheck) pending.handoff = true;
      pending.runPick = { id: recovered.id, ref, role: recovered.role };
      pending.effort = recovered.effort;
      pending.history.push({ at: now(), virtual: recovered.id, reason: "retry", signal: undefined, trigger: undefined, role: recovered.role, ref, code: "recovery", foreign: false, continuesRun: true });
      if (pending.history.length > HISTORY_LIMIT) pending.history.splice(0, pending.history.length - HISTORY_LIMIT);
      const need = routesLevels(recovered.id) ? (pending.pendingLevel?.level.need ?? pending.needRun?.need) : undefined;
      showFooter(ctx, pending, footerText({ tier: need, effort: recovered.effort.level, model: message.model }));
    }
    if (message.stopReason === "error") {
      const status = recoveryStatus(message.errorMessage);
      const requestCaused = status !== undefined && status >= 400 && status < 500 && status !== 429;
      // The same 4xx from a distinct alternate points to the request, not to either model (upstream
      // SP-322): the alternate is neither cooled nor counted, and the earlier models' counts are taken back.
      const same = recovered?.ref === ref && virtualIdOf(ctx.model) === recovered.id && requestCaused ? recovered.previous.filter((attempt) => attempt.status === status) : [];
      if (same.length > 0) {
        for (const attempt of same) holds.forgive(attempt.ref);
        return;
      }
      const state = roster.current();
      if (state.kind === "ok") {
        const cooled = coolFrom(message, state.value, cooldowns, now());
        // A failure Pi does not retry holds its model too, so that the next run skips it.
        const held = holdFrom(message, ctx.modelRegistry.find(message.provider, message.model), state.value, holds, now());
        // A model's own failure, neither a limit's nor a refusal of the content nor one about the
        // conversation's size, and not a server that could not be reached, which has its own,
        // longer hold: the third in a row passes the model over for a while (Holds.fail).
        if (held === undefined && status !== undefined && status >= 400 && status <= 599 && status !== 429 && failureKind(message.errorMessage) === "other" && !REQUEST_SIZED.test(message.errorMessage ?? "")) {
          holds.fail(ref, message.timestamp, now());
        }
        const session = records.get(sessionId);
        const kind = held !== undefined ? "unreachable" : cooled !== undefined && coolsAccount(message.provider, message.errorMessage) ? "limit" : undefined;
        // Pi retries some of these errors, and its retry is routed to the next candidate. The rest
        // end the run unless Pi's recovery boundary moves it to another model, so what to do is
        // said when the run settles (settle), and only if no alternate answered.
        if (session !== undefined && kind !== undefined && session.runPick?.ref === ref && !hasOutput(message.content) && !looksRetryable(message.errorMessage ?? "")) {
          session.resend = { ref, kind };
        }
      }
      return;
    }
    // Even an unusable answer proves that a held server can be reached again.
    holds.release(ref);
    // Pi owns the response and decides whether to retry it. A repetitive length stop is not an
    // answer for the run or its cost ledger, even on a Pi that cannot yet fail it over.
    if (isDegenerateOutput(message)) {
      const record = records.get(sessionId);
      if (virtualIdOf(ctx.model) === record?.runPick?.id && record?.runPick?.ref === ref) {
        notify(ctx, "smart-router: truncated repetitive output detected.", "warning");
      }
      return;
    }
    const record = records.get(sessionId);
    if (record !== undefined) record.answered = ref;
    if (message.stopReason === "aborted") return;
    const at = now();
    const session = recordOf(sessionId);
    // A usage that is not numbers is none: the next choice's cost is unknown, and the ledger
    // records nothing.
    session.last = { ref, at, usage: usable(message.usage) ? message.usage : undefined };
    // Whichever selection sent it, a model picked by hand's included: its cache and the run's shape.
    noteAnswer(session.ledger, answerOf(message, ctx.modelRegistry.find(message.provider, message.model), at));
  };

  /**
   * At agent_settled, the run is over: its level, if it had one, is recorded with the model of its
   * last assistant message that ended without an error or degenerate output, whichever route or
   * selection sent it, and with none when no model answered. The run's plan, pick, level, answer,
   * tag and escalation are dropped, whether or not the record could be appended. A run without a
   * level of its own records nothing.
   */
  const settle = (record: Session, aborted: boolean, ctx?: ExtensionContext): void => {
    const { pendingLevel: pending, answered, escalated, resend } = record;
    record.resend = undefined;
    const state = roster.current();
    if (resend !== undefined && ctx !== undefined && state.kind === "ok") guarded("agent_settled", ctx, () => sayResend(ctx, record, state.value, resend));
    record.plan = undefined;
    record.planDigest = undefined;
    record.runPick = undefined;
    record.goalRun = undefined;
    record.limited.clear();
    record.pendingLevel = undefined;
    record.answered = undefined;
    record.recoveryScope = undefined;
    record.recoveryPick = undefined;
    record.handoff = false;
    record.runTier = undefined;
    record.runTagged = false;
    record.escalated = false;
    record.needRun = undefined;
    noteRunEnd(record.ledger);
    if (pending !== undefined) pi.appendEntry(LEVEL_ENTRY, levelRecord(pending, answered, aborted, answered !== undefined && inChain(pending.level.scope, answered), escalated));
  };

  /**
   * A fork or /new carries the scope the latch, an entry or the work directories set. The host's
   * default, built-in, the roster's or unknown, is not carried: the new session reads the same
   * host's default for itself, and nothing is recorded because of it. Any other unreadable scope is
   * carried as work, the scope routing holds that session in.
   */
  const leaveScope = (event: SessionShutdownEvent, ctx: ExtensionContext): void => {
    const { reason, targetSessionFile: target } = event;
    if ((reason !== "new" && reason !== "fork") || typeof target !== "string" || target === "") return;
    const scope = scopeOf(ctx);
    if (fromHostDefault(scope)) return;
    leaveScopeHandoff(slot, target, scope.kind === "ok" ? scope.scope : "work");
  };

  const shutdown = (event: SessionShutdownEvent, ctx: ExtensionContext): void => {
    try {
      // The scope goes with a fork or /new into the session it creates, keyed by that session's file.
      leaveScope(event, ctx);
    } finally {
      stopTierQuery?.();
      stopTierQuery = undefined;
      records.clear();
      // pi-cache-optimizer's adapter serves every owner in the process; the last one to leave removes it.
      if (self !== undefined && leave(slot, self)) unregisterAdapter(slot);
      self = undefined;
    }
  };

  /** Report a handler's failure once; never let it reach Pi. */
  const report = (name: string, ctx: ExtensionContext, error: unknown): void => {
    const text = `pi-smart-router: the ${name} handler failed: ${firstLine(error)}`;
    if (reported.has(text)) return;
    reported.add(text);
    try {
      if (ctx.hasUI) ctx.ui.notify(text, "warning");
    } catch {
      // A stale context has nowhere to report to.
    }
  };

  const guarded = <T>(name: string, ctx: ExtensionContext, run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      report(name, ctx, error);
      return undefined;
    }
  };

  const filesNow = (state: Loaded<Roster>): Files => ({ roster: state, labels: labelsNeeded(state) ? labels.current() : undefined });

  const commandHost: CommandHost = {
    pi,
    now,
    refresh: () => filesNow(refreshFiles()),
    reload: (ctx) => {
      const state = loaded(roster.reload());
      if (labelsNeeded(state)) labels.reload();
      if (state.kind === "ok" && state.value.version === 2) prompts.reload(state.value);
      let limitsChanged = false;
      if (state.kind === "ok") {
        const next = computeLimits(ctx, state.value);
        limitsChanged = !sameLimits(next, limits);
        if (limitsChanged) {
          limits = next;
          registerModels(ctx);
        }
      }
      return { ...filesNow(state), limitsChanged };
    },
    scopeOf,
    order: orderOf,
    setOrder: (ctx, next) => {
      recordOf(ctx.sessionManager.getSessionId()).order = next;
      const state = loaded(roster.current());
      if (state.kind !== "ok") return false;
      // The first candidates may have changed, and with them the limits the models declare.
      const computed = computeLimits(ctx, state.value);
      if (sameLimits(computed, limits)) return false;
      limits = computed;
      registerModels(ctx);
      return true;
    },
    personalOnly: () => personalOnlyLatched(slot),
    session: (ctx) => records.get(ctx.sessionManager.getSessionId()),
    resolver: contextFor,
    readPrompt: prompts.read,
  };

  const api: Router = {
    scopeForSession: scopeOf,
    routeOwned: (id, request, ctx) => {
      const input = prepare(id, request, ctx);
      const record = recordOf(ctx.sessionManager.getSessionId());
      const before = record.runPick;
      const { runTier: from, escalated } = record;
      // A request that is routed is no recovery: an offer Pi did not use is dropped.
      record.recoveryPick = undefined;
      const plan = record.plan;
      // A matched lower tag takes the ordinary route for this turn, including tool continuations.
      // A later user delivery can start draft routing again; busy input never made a tagged plan.
      if (record.goalRun !== undefined && request.reason === "user" && plan?.level?.source === "tag" && plan.level.need !== "super" && planApplies(plan, id, input.rc)) {
        record.goalRun = undefined;
      }
      const drafting = record.goalRun !== undefined && record.goalRun === activeGoalDraft(ctx.sessionManager);
      const latest = drafting ? request.messages.at(-1) : undefined;
      const goal = drafting && request.reason !== "retry" ? goalDraftChoice(input.rc, record.last, input.compaction,
        latest?.role === "user" ? estimateTokens(latest) : request.reason === "user" ? plan?.draft?.promptTokens ?? 0 : 0) : undefined;
      // Delivery may start or cancel a draft after its input planned. Never consume the other kind of plan.
      if (plan !== undefined && request.reason !== "retry" && (plan.draft !== undefined) !== (goal !== undefined)) {
        record.plan = undefined;
        record.planDigest = undefined;
        record.pendingLevel = undefined;
      }
      const route = routeOwned(goal === undefined ? input : { ...input, goal });
      if (goal !== undefined && record.pendingLevel !== undefined) {
        record.pendingLevel = goal.level === undefined ? undefined : { ...record.pendingLevel, level: goal.level };
      }
      if (goal?.decision.ok && goal.superReason !== undefined && record.warnedDraft !== record.goalRun) {
        const target = goal.level?.tier.toUpperCase() ?? `unranked spare ${goal.decision.choice.role}`;
        notify(ctx, `pi-smart-router: goal draft SUPER is unavailable (${goal.superReason}); using ${target} → ${route.model.id}.`, "warning");
        record.warnedDraft = record.goalRun;
      }
      record.recoveryScope = input.rc.scope;
      const after = record.runPick;
      // Each request of the owner's loop shows the level its run needs, a planned run's or a
      // run:need choice's, when it has one; the effort the request carries; and the model it goes to.
      // So the footer follows a run that moves: up for being stuck, or onto another model on a retry.
      const need = goal !== undefined ? goal.level?.tier : routesLevels(id) ? (record.pendingLevel?.level.need ?? record.needRun?.need) : undefined;
      showFooter(ctx, record, record.effort === undefined ? undefined : footerText({ tier: need, effort: record.effort.level, model: route.model.id }));
      const movedUp = !escalated && record.escalated;
      // A stuck run that moves up says so, where it happens, once: the level and the model it reached,
      // nothing of its tools' output. The model it left could still take the run, so no chain-move
      // notice is shown for it.
      const to = record.runTier;
      if (movedUp && from !== undefined && to !== undefined) notify(ctx, escalationNotice(from, to, route.model.id), "info");
      // A run under way that moves from its model onto the scope's chain says so, where it happens.
      if (goal === undefined && !movedUp && routesLevels(id) && !input.rc.localOnly && before !== undefined && after !== undefined && before.ref !== after.ref) {
        const { scope } = input.rc;
        if (!inChain(scope, before.ref) && inChain(scope, after.ref)) {
          notify(ctx, fallbackMoveNotice(parseRef(before.ref)?.id ?? before.ref, after.role, route.model.id), "info");
        }
      }
      return route;
    },
    routeOther: (id, request, ctx) => routeOther(prepare(id, request, ctx)),
    recoverOwned: (id, request, ctx) => {
      try {
        requireBoundedHistory(id, ctx.sessionManager);
        const state = loaded(roster.current());
        if (state.kind !== "ok" || refusalFor(id, state.value, ctx) !== undefined) return undefined;
        const record = records.get(ctx.sessionManager.getSessionId());
        const rc = contextFor(ctx, state.value, id);
        if (record?.runPick?.id !== id || record.recoveryScope !== rc.scope) return undefined;
        const turn = record.effort?.signal.turnType ?? "unknown";
        const kind = request.message.stopReason === "error" ? failureKind(request.message.errorMessage) : "other";
        const mappingFailure = kind === "other" && providerThinkingFailure(request.physical, request.message) && !hasOutput(request.message.content) && !REQUEST_SIZED.test(request.message.errorMessage ?? "");
        if (kind === "limit" || mappingFailure) record.limited.add(`${request.physical.provider}/${request.physical.id}`);
        const offered = recoveryChoice({ id, rc, request, skipped: record.limited, turn, escalated: record.escalated });
        const role = offered === undefined ? undefined : eligibleRole(rc, `${offered.route.model.provider}/${offered.route.model.id}`);
        record.recoveryPick = offered === undefined || role === undefined ? undefined : {
          id, ref: `${offered.route.model.provider}/${offered.route.model.id}`, role,
          effort: effortFor(rc, role, offered.route.model, request.thinkingLevel, turn, record.escalated), previous: [...request.attempts.map((attempt) => ({ ref: `${attempt.model.provider}/${attempt.model.id}`, status: attempt.status })), { ref: `${request.physical.provider}/${request.physical.id}`, status: offered.status }]
            .filter((attempt): attempt is { ref: string; status: number } => attempt.status !== undefined),
          noRecheck: isThrottle(request.message) || mappingFailure,
        };
        return offered;
      } catch {
        return undefined;
      }
    },
    dispatchRecovery: (id, request) => {
      const owner = request.signal === undefined ? undefined : slot.recoveryOwners?.get(request.signal);
      if (owner === undefined || !isLiveOwner(slot, owner)) return undefined;
      return owner.router.recoverOwned?.(id, request, owner.ctx);
    },
    heal,
    activeRoute,

    dispatch(id, request, passed) {
      const owner = request.reason !== "direct" && request.signal !== undefined ? ownerBySignal(slot, request.signal) : undefined;
      if (owner !== undefined && request.signal !== undefined) {
        slot.recoveryOwners ??= new WeakMap();
        slot.recoveryOwners.set(request.signal, owner);
      }
      if (owner !== undefined) return owner.router.routeOwned(id, request, owner.ctx);
      if (isLive(passed)) return api.routeOther(id, request, passed);
      const healed = healDisplaced(slot);
      if (healed !== undefined) return healed.router.routeOther(id, request, healed.ctx);
      throw stale(id);
    },

    wire(target) {
      target.on("session_start", (event, ctx) => guarded("session_start", ctx, () => start(ctx, event.reason)));
      target.on("input", async (event, ctx) => {
        // The tag first: whatever fails after this, the model never sees it, and a message that is
        // only a tag is never sent.
        const tagged = parseTag(event.text);
        const result: InputEventResult | undefined = tagged === undefined ? undefined : tagged.text === "" ? HANDLED : { action: "transform", text: tagged.text };
        try {
          const previous = guarded("input", ctx, () => resetInput(ctx));
          if (tagged !== undefined && tagged.text === "") {
            notify(ctx, tagOnlyNotice(tagged.tier), "warning");
          } else {
            await planInput(event, ctx, tagged, previous);
          }
        } catch (error) {
          report("input", ctx, error);
        }
        return result;
      });
      target.on("before_agent_start", (event, ctx) => {
        guarded("before_agent_start", ctx, () => {
          const record = recordOf(ctx.sessionManager.getSessionId());
          record.goalRun = event.messageType !== "custom" && typeof event.prompt === "string" ? activeGoalDraft(ctx.sessionManager) : undefined;
          // A run starts with no answer of its own.
          record.answered = undefined;
          if (event.messageType === "custom" || typeof event.prompt !== "string") {
            // A custom message's run has no input, and a prompt that is not text matches none: what
            // an earlier input planned or kept is not its, and neither the count nor what is
            // remembered starts again. Each run's end drops the plan, so one still set is a level no
            // run took, or whose run failed to start; a tagged one is lost, and this run says so as a
            // prompt's run does.
            const tagged = record.plan?.level?.source === "tag";
            record.plan = undefined;
            record.planDigest = undefined;
            record.pendingLevel = undefined;
            record.lastInput = undefined;
            if (tagged) notify(ctx, unmatchedTagNotice(), "warning");
          } else {
            // A prompt's run takes only its own message's plan and pending level, never another's.
            const prompt = digestOf(event.prompt);
            if (record.plan !== undefined && !ownsRun(record, record.planDigest, prompt)) {
              const tagged = record.plan.level?.source === "tag";
              record.plan = undefined;
              record.planDigest = undefined;
              if (tagged) notify(ctx, unmatchedTagNotice(), "warning");
            }
            if (record.pendingLevel !== undefined && !ownsRun(record, record.pendingLevel.digest, prompt)) record.pendingLevel = undefined;
            // The level this run kept is now a started run's, until its record is written.
            if (record.pendingLevel !== undefined) record.pendingLevel.started = true;
            // This prompt's message has started its run; the others it remembers have not.
            record.inputsSinceRun = 0;
            forgetOne(record, prompt);
          }
          // No run shows an earlier run's item. A run with a level of its own keeps what its plan
          // showed, its level and the model picked; any other shows none until its first routed
          // request, so a model picked by hand, which is never routed, shows none.
          if (record.pendingLevel === undefined) showFooter(ctx, record, undefined);
          record.effort = undefined;
        });
        // Every run starts here, so a run without an input (a custom message's, a goal-x
        // continuation's) records the work directories' scope too.
        guarded("before_agent_start", ctx, () => recordDirectory(ctx));
      });
      // A selection of smart-router/work makes the session a work session; one of
      // smart-router/personal, made by hand in a work session, asks whether to leave work scope.
      // Neither changes or blocks the selection itself.
      target.on("model_select", async (event, ctx) => {
        try {
          const id = virtualIdOf(event.model);
          recordOf(ctx.sessionManager.getSessionId()).workTried = false;
          if (id === "work") alignWork(ctx, id, event.source === "set");
          else if (id === "personal" && event.source === "set") {
            const answer = await selectPersonal(commandHost, ctx);
            if (answer !== undefined) notify(ctx, answer.text, answer.type);
          }
        } catch (error) {
          report("model_select", ctx, error);
        }
      });
      // Whatever is selected, a run's turn starts as it is: the router only heals its registration.
      target.on("turn_start", (_event, ctx) => guarded("turn_start", ctx, () => void heal(ctx)));
      target.on("message_end", (event, ctx) => guarded("message_end", ctx, () => messageEnd(event, ctx)));
      target.on("agent_settled", (event, ctx) => guarded("agent_settled", ctx, () => settle(recordOf(ctx.sessionManager.getSessionId()), event.aborted === true, ctx)));
      // Compaction and tree navigation go on under any selection: these only heal the registration
      // their summary may route through, and return nothing.
      target.on("session_before_compact", (_event, ctx) => guarded("session_before_compact", ctx, () => void heal(ctx)));
      target.on("session_before_tree", (_event, ctx) => guarded("session_before_tree", ctx, () => void heal(ctx)));
      // After a compaction, or a move to another leaf of the tree, no model has the conversation
      // cached as it is now, and its size is unknown until the next answer measures it.
      target.on("session_compact", (_event, ctx) =>
        guarded("session_compact", ctx, () => {
          const record = recordOf(ctx.sessionManager.getSessionId());
          forgetCaches(record.ledger);
          record.last = withoutSize(record.last);
        }),
      );
      target.on("session_tree", (event, ctx) =>
        guarded("session_tree", ctx, () => {
          if (event.newLeafId === event.oldLeafId) return;
          const record = recordOf(ctx.sessionManager.getSessionId());
          // The branch's runs and prompts are another branch's now: they start afresh.
          forgetBranch(record.ledger);
          record.goalRun = undefined;
          record.last = withoutSize(record.last);
        }),
      );
      target.on("session_shutdown", (event, ctx) => guarded("session_shutdown", ctx, () => shutdown(event, ctx)));
      target.registerCommand(COMMAND, smartRouterCommand(commandHost));
    },

    record: (sessionId) => records.get(sessionId),
    limits: () => limits,
  };
  return api;
}

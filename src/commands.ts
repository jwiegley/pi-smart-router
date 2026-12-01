// /smart-router: status (the default), history [n], scope [work|personal|local|status], prefer,
// tiers, was low|medium|high|super, check, and reload. It reports through notices, and the only
// things it writes are the scope's session entries and a run's correction. prefer changes the
// provider order of the session it runs in, which the router keeps in memory (src/order.ts): no
// entry and no file holds it.
//
// status shows the roster's state, the selection, the session's scope, each role's
// candidates on this host with the resolver's verdict and the catalog price, the account bindings
// checked in the session's scope, with each provider's auth source (never a credential), a version 1
// roster's routing table or a version 2 roster's levels and fallback chain in each scope and its
// classifier, the last decision with the terms behind the latest planned level, the thinking effort the latest request carried and why, whether the last request went to a fallback chain's model, what can still send data off the machine, and a warning for any version 1 fallback that
// moves a run onto Codex's API from another one. It replaces upstream's doctor, plan, stats, pricing
// and mode commands.
//
// check reads the roster again and prints what it routes to, for each selection and scope and in
// the order tried, or its first error with its place (src/check.ts). It changes nothing and sends
// nothing, and the standalone src/check-cli.ts prints the same for any file without a session.
//
// Only scope moves the selection, and only between the router's own models: scope work, personal
// or local selects that scope's model when one of the router's models is selected. A model picked
// by hand stays selected, and the answer says what it will do next (src/selection.ts).
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, RegisteredCommand } from "@earendil-works/pi-coding-agent";

import { checkAccount, subscriptionKind } from "./accounts.ts";
import { describeRouting } from "./check.ts";
import type { Labels } from "./accounts.ts";
import { LEVEL_ENTRY, PROVIDER, routesLevels, SCOPE_ENTRY } from "./constants.ts";
import type { VirtualId } from "./constants.ts";
import { effortWords } from "./effort.ts";
import type { SentEffort } from "./effort.ts";
import { localRoles } from "./local.ts";
import { hasOrderScope, isOrderScope, ORDER_SCOPES, orderedRoster, orderFor, providersOf, withScopeOrder } from "./order.ts";
import type { OrderScope, ScopeOrder, SessionOrder } from "./order.ts";
import { firstLine, rosterNamed } from "./errors.ts";
import type { Loaded } from "./files.ts";
import { promptLines, promptProblem, promptUses } from "./prompts.ts";
import type { PromptReader } from "./prompts.ts";
import { correctionRecord, decisionLines, levelRecord, levelText, needRunLines, readLevelRecord } from "./records.ts";
import type { LevelRecord } from "./records.ts";
import { clock, describeHold, resolveCandidate } from "./resolve.ts";
import type { ResolveContext } from "./resolve.ts";
import { boundedHistory, HISTORY_LIMIT } from "./route.ts";
import type { HistoryEntry, PendingLevel, RunTerms } from "./route.ts";
import { autoRoles, parseRef, scopeSection, SCOPES, servesScope } from "./roster.ts";
import type { JevSettings } from "./jev.ts";
import type { Roster, RosterV1, RosterV2, Scope } from "./roster.ts";
import { scopeEntry } from "./scope.ts";
import type { ScopeSource, ScopeState } from "./scope.ts";
import { describeModel, ownModel } from "./selection.ts";
import { isTier, tierLabel, TIERS } from "./tiers.ts";
import type { Tier } from "./tiers.ts";

export interface Files {
  readonly roster: Loaded<Roster>;
  /** Multi-Pass's labels, read only when the roster binds an alias. */
  readonly labels: Loaded<Labels> | undefined;
}

/** What the commands read of a session's record. */
export interface SessionView {
  readonly history: readonly HistoryEntry[];
  readonly pendingLevel: PendingLevel | undefined;
  readonly runTerms: RunTerms | undefined;
  /** The thinking effort the owner loop's latest request carried, and why. */
  readonly effort: SentEffort | undefined;
}

/** What the command needs of its router instance. */
export interface CommandHost {
  readonly pi: Pick<ExtensionAPI, "appendEntry" | "getAllTools" | "getCommands" | "getThinkingLevel" | "setModel">;
  readonly now: () => number;
  /** Re-stat both files, and read them again when they changed. */
  refresh(): Files;
  /** Read both files again now, and register the models again when their declared limits changed. */
  reload(ctx: ExtensionContext): Files & { readonly limitsChanged: boolean };
  /** The session's scope, as routing reads it: the latch, the session's entry, the work directories, then the host's default. */
  scopeOf(ctx: ExtensionContext): ScopeState;
  /** The provider order /smart-router prefer gave the session, if any. */
  order(ctx: ExtensionContext): SessionOrder | undefined;
  /** Replace the session's provider order, in memory only; whether the models were registered again with new limits. */
  setOrder(ctx: ExtensionContext, order: SessionOrder | undefined): boolean;
  /** The process refuses work scope on a personal-only host. */
  personalOnly(): boolean;
  /** The session's records: its decisions, and the level of the run planned or in flight, marked once that run starts. */
  session(ctx: ExtensionContext): SessionView | undefined;
  /** A resolver context for one of the models, built as routing builds it: in the session's scope, or in `scope`. */
  resolver(ctx: ExtensionContext, roster: Roster, id: VirtualId, scope?: Scope): ResolveContext;
  /** A prompt file the roster names, as the router last loaded it; refresh() and reload() load them with the roster. */
  readonly readPrompt: PromptReader;
}

/** A notice the command shows. */
export interface Answer {
  readonly text: string;
  readonly type: "info" | "warning" | "error";
}

const USAGE =
  "Usage: /smart-router [status] | history [n] | scope [work|personal|local|status] | prefer [personal|work|local] [low|medium|high|super] PROVIDER... | prefer reset | tiers | was low|medium|high|super | check | reload";
const HISTORY_DEFAULT = 10;
const CODEX_API = "openai-codex-responses";

/** How a session whose scope cannot be read gets one again. */
const UNTIL_RECORDED = "until /smart-router scope work or /smart-router scope personal records it again";
/** What a model picked by hand does in a work session: the same as anywhere. */
const BY_HAND = "A model picked by hand is sent as it is, in work scope too.";
/** What /smart-router prefer and tiers say of a session's order. */
const SESSION_ONLY = "This session only: the roster file is unchanged, and a new session starts from it.";

/**
 * What /smart-router scope personal asks a session in work scope, and its two answers. Pi's
 * selector starts on the first answer, so Enter keeps work scope. Pi's own confirm dialog is a
 * selector over Yes and No that starts on Yes, so it is not used here. A session the host's default
 * puts in work scope may have no turns yet, so the question says "any earlier turns".
 */
const MOVE_QUESTION = "Move this session to personal scope?\nAny earlier turns are work content, and the next requests would send them to personal accounts.";
const KEEP_WORK = "Keep this session in work scope";
const TO_PERSONAL = "Move it to personal scope (any earlier turns are work content)";

/** What gave a session its scope, as status, tiers and the scope command name it. */
const SOURCE_WORDS: Readonly<Record<ScopeSource, string>> = {
  latch: "latch",
  entry: "entry",
  launch: "launch",
  directory: "directory",
  default: "default",
  "roster-default": "roster-default: this host's defaultScope in the roster",
};

/** Extension commands that can send data off the machine, found by name. */
const EGRESS_COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ["warden", "pi-warden's judge sends redacted context to its backend while it is enabled"],
  ["subs", "Multi-Pass can move the session to another subscription"],
  ["btw", "pi-btw asks a model of its own"],
];
/** Tools that can send data off the machine: subagents, workflows, web fetch and search, and browsers. */
const EGRESS_TOOL = /subagent|workflow|web[_-]?(?:fetch|search)|browser/i;

function attempt<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/**
 * What can send data off this machine besides the models the router's own models route to
 * (design §5.2, §5.3): first a model picked by hand, which the router does not route, then the
 * classifier smart-router/auto asks about each message (and smart-router/local, `onLocal`, where
 * the roster says so), then other extensions' commands and tools, and Pi's own commands.
 */
export function egress(pi: Pick<ExtensionAPI, "getAllTools" | "getCommands">, classifier?: string, onLocal = false): string {
  const commands = new Set(attempt(() => pi.getCommands(), []).filter((command) => command.source === "extension").map((command) => command.name));
  const parts = ["a model picked by hand with /model, which is sent as it is"];
  if (classifier !== undefined) {
    parts.push(`the classifier ${classifier} (smart-router/auto${onLocal ? " and smart-router/local send" : " sends"} it each message and the recent conversation, redacted)`);
  }
  parts.push(...EGRESS_COMMANDS.filter(([name]) => commands.has(name)).map(([name, what]) => `/${name} (${what})`));
  const tools = [...new Set(attempt(() => pi.getAllTools(), []).map((tool) => tool.name).filter((name) => EGRESS_TOOL.test(name)))].sort();
  if (tools.length > 0) parts.push(`the tools ${tools.join(", ")}`);
  parts.push("Pi's own /share, /export and /bug");
  return `Besides the models the smart-router models route to, these can send data off this machine: ${parts.join("; ")}.`;
}

const stamp = (ms: number): string => {
  const time = new Date(ms);
  return `${clock(ms)}:${String(time.getSeconds()).padStart(2, "0")}`;
};

function rosterLine(roster: Loaded<Roster>): string {
  const at = clock(roster.loadedAt);
  switch (roster.kind) {
    case "ok":
      return `${roster.path}: valid, loaded at ${at}`;
    case "missing":
      return `${roster.path}: missing, checked at ${at}`;
    case "unsafe":
    case "invalid":
      return `${roster.path}: ${roster.kind} (${roster.error}), checked at ${at}`;
  }
}

/**
 * A decision, and on a version 2 run's planned request, its level's words (levelText): its scope,
 * the level it needs, the model that took it after the arrow, and what decided the level.
 */
function describeEntry(entry: HistoryEntry): string {
  const trigger = entry.trigger === undefined ? "" : `, ${entry.trigger}`;
  const { level } = entry;
  const tier = level === undefined ? "" : ` [${levelText(level, parseRef(entry.ref)?.id ?? entry.ref)}]`;
  return `${stamp(entry.at)} ${PROVIDER}/${entry.virtual} ${entry.reason}: ${entry.role} → ${entry.ref} (${entry.code}${trigger})${entry.foreign ? ", foreign" : ""}${tier}`;
}

const catalogModel = (rc: ResolveContext, ref: string): Model<Api> | undefined => {
  const parsed = parseRef(ref);
  return parsed === undefined ? undefined : rc.catalog.find(parsed.provider, parsed.id);
};

function price(model: Model<Api> | undefined): string {
  const cost = model?.cost;
  if (cost === undefined || (!(cost.input > 0) && !(cost.output > 0))) return "";
  return ` ($${cost.input}/$${cost.output} per 1M)`;
}

/** A candidate and the resolver's verdict on it. */
function verdict(ref: string, rc: ResolveContext): string {
  const resolution = resolveCandidate(ref, rc);
  return `${ref} ${resolution.ok ? "ok" : resolution.reason}`;
}

/** Each role's candidates with their verdicts and prices: auto's roles as `auto` resolves them, in the session's scope, and the local role as smart-router/local does. */
function roleLines(host: CommandHost, ctx: ExtensionContext, roster: Roster, auto: ResolveContext): string[] {
  const localRole = roster.local?.role;
  const locals = new Set(localRoles(roster.local));
  const local = host.resolver(ctx, roster, "local");
  const reached = autoRoles(roster, auto.scope);
  const chains = SCOPES.filter((scope) => scopeSection(roster, scope)?.fallback !== undefined);
  return roster.roles.map((role) => {
    const isLocal = locals.has(role.name);
    const rc = isLocal ? local : auto;
    const tags = [
      role.name === localRole ? "the local role" : isLocal ? "a local tier role" : undefined,
      ...chains.filter((scope) => scopeSection(roster, scope)?.fallback?.includes(role.name)).map((scope) => `a ${scope} fallback`),
      ...SCOPES.flatMap((scope) => TIERS.filter((tier) => scopeSection(roster, scope)?.levels[tier].fallback?.includes(role.name)).map((tier) => `a ${scope} ${tier} fallback`)),
      !isLocal && !reached.has(role.name) ? "smart-router/auto never routes here" : undefined,
      role.thinking === "selected" ? undefined : `thinking ${role.thinking}`,
    ].filter((tag) => tag !== undefined);
    const candidates = role.models.map((ref) => `${verdict(ref, rc)}${price(catalogModel(rc, ref))}`);
    return `  ${role.name}${tags.length > 0 ? ` (${tags.join("; ")})` : ""}: ${candidates.join(", ")}`;
  });
}

function authSource(ctx: ExtensionContext, provider: string): string {
  return attempt(() => {
    const status = ctx.modelRegistry.getProviderAuthStatus(provider);
    return status.configured ? `configured${status.source === undefined ? "" : ` (${status.source})`}` : "not configured";
  }, "unknown");
}

/** Each subscription provider's binding, checked as routing checks it in the session's scope, which version 1 ignores. */
function accountLines(ctx: ExtensionContext, roster: Roster, labels: Loaded<Labels> | undefined, scope: Scope): string[] {
  const providers = new Set(roster.accounts.keys());
  for (const role of roster.roles) {
    for (const ref of role.models) {
      const provider = parseRef(ref)?.provider;
      if (provider !== undefined && subscriptionKind(provider) !== undefined) providers.add(provider);
    }
  }
  if (providers.size === 0) return [];
  return [
    "Accounts:",
    ...[...providers].sort().map((provider) => {
      const binding = roster.accounts.get(provider);
      const bound =
        binding === undefined
          ? "no binding"
          : binding.kind === "account"
            ? `an account, bound by its id${"scope" in binding ? ` to the ${binding.scope} scope` : ""}`
            : binding.kind === "multi-pass"
              ? `bound to the Multi-Pass label "${binding.label}"`
              : `a native login acknowledged as "${binding.label}"`;
      const check = checkAccount(provider, roster, labels, scope);
      const verdict = !check.ok
        ? `refused: ${check.reason}`
        : check.kind === "multi-pass"
          ? `Multi-Pass labels it "${check.label}"`
          : check.kind === "native"
            ? "the router cannot verify a native login; run /smart-router status after every /login, /logout or /subs change"
            : check.kind === "account"
              ? "its id names the account"
              : "no binding needed";
      return `  ${provider}: ${bound}; ${verdict}; auth ${authSource(ctx, provider)}`;
    }),
  ];
}

function routingLine(roster: RosterV1): string {
  const { routing } = roster;
  const fallbacks = [...routing.fallback].map(([from, to]) => `${from} → ${to}`);
  return `Routing: default ${routing.default}, trivial ${routing.trivial}, complex ${routing.complex}, planning ${routing.planning}; ${
    fallbacks.length === 0 ? "no fallback" : `fallback ${fallbacks.join(", ")}`
  }`;
}

/** Fallbacks that move a run onto Codex's API from another: the system prompt may have been rewritten for the source model. */
function codexWarnings(host: CommandHost, ctx: ExtensionContext, roster: RosterV1): string[] {
  const rc = host.resolver(ctx, roster, "auto");
  const usesCodex = (name: string): boolean => roster.roles.find((role) => role.name === name)?.models.some((ref) => catalogModel(rc, ref)?.api === CODEX_API) ?? false;
  return [...roster.routing.fallback]
    .filter(([from, to]) => usesCodex(to) && !usesCodex(from))
    .map(
      ([from, to]) =>
        `Warning: the fallback ${from} → ${to} moves a run onto the ${CODEX_API} API mid-run, with a system prompt pi-cache-optimizer may have rewritten for ${from}, which Codex can refuse.`,
    );
}

/**
 * The session's scope, under a version 2 roster, and whenever smart-router/auto refuses it, such as a
 * latched process's whose roster has no work scope. A version 1 roster in personal scope has none.
 */
function scopeLine(roster: Roster, scope: ScopeState): string | undefined {
  if (scope.kind === "unreadable") return `Scope: unreadable (${scope.reason}), so smart-router/auto refuses every request ${UNTIL_RECORDED}.`;
  const named = `Scope: ${scope.scope} (${SOURCE_WORDS[scope.source]})`;
  if (!servesScope(roster, scope.scope)) return `${named}, which ${rosterNamed(roster.version)} does not serve, so smart-router/auto refuses every request.`;
  return roster.version === 2 ? named : undefined;
}

/**
 * Why smart-router/auto refuses a session in work scope, if it does, and the way out: a roster that
 * did not load, or one that serves no work scope, as status's Scope line reads it (servesScope).
 * Outside the latch, /smart-router scope personal is a way out too.
 */
function workRefusal(roster: Loaded<Roster>, scope: ScopeState & { readonly kind: "ok" }): string | undefined {
  if (roster.kind !== "ok") return "It is in work scope, but the roster did not load, so smart-router/auto and smart-router/work refuse its requests until it is fixed; see /smart-router status.";
  if (servesScope(roster.value, "work")) return undefined;
  const give = `give the roster a work scope${roster.value.version === 1 ? " (version 2)" : ""}`;
  return `It is in work scope, which ${rosterNamed(roster.value.version)} does not serve, so smart-router/auto and smart-router/work refuse its requests: ${give}${scope.source === "latch" ? "" : ", or run /smart-router scope personal"}.`;
}

/**
 * Bring the selection into line with a scope the command has just given the session: any of the
 * router's own models gives way to the scope's own, so that the command and the model say the same
 * scope. A model picked by hand stays, and is sent as it is. The line to add to the answer, if any,
 * and whether it is a warning.
 */
async function alignSelection(host: CommandHost, ctx: ExtensionContext, target: VirtualId): Promise<{ readonly line: string; readonly warned: boolean } | undefined> {
  if (ctx.model === undefined) return undefined;
  const own = ownModel(ctx.model);
  // Only a move into work scope says what a model picked by hand does there.
  if (own === undefined) return target === "work" ? { line: `The selection stays ${describeModel(ctx.model)}. ${BY_HAND}`, warned: false } : undefined;
  return own === target ? undefined : select(host, ctx, target);
}

/** Select one of the router's own models, and say so. */
async function select(host: CommandHost, ctx: ExtensionContext, target: VirtualId): Promise<{ readonly line: string; readonly warned: boolean }> {
  const model = ctx.modelRegistry.find(PROVIDER, target);
  const done = model !== undefined && (await host.pi.setModel(model));
  return done
    ? { line: `The selection is now ${PROVIDER}/${target}.`, warned: false }
    : { line: `${PROVIDER}/${target} could not be selected; choose it with /model.`, warned: true };
}

/**
 * Each scope's tiers, low to super, with each tier's own candidates and the verdicts they get in
 * that scope, and, when any scope declares a fallback chain, each scope's chain in its order, or
 * that it has none.
 */
function levelLines(host: CommandHost, ctx: ExtensionContext, roster: RosterV2): string[] {
  const anyChain = SCOPES.some((scope) => roster.scopes[scope]?.fallback !== undefined);
  const modelsOf = (name: string): readonly string[] => roster.roles.find((role) => role.name === name)?.models ?? [];
  const result = SCOPES.flatMap((scope) => {
    const section = roster.scopes[scope];
    if (section === undefined) return [];
    const rc = host.resolver(ctx, roster, "auto", scope);
    const tiers = TIERS.map((tier) => {
      const level = section.levels[tier];
      const own = modelsOf(level.role).map((ref) => verdict(ref, rc));
      const fallback = (level.fallback ?? []).flatMap(modelsOf).map((ref) => verdict(ref, rc));
      return `${tierLabel(tier)} → ${[...(own.length === 0 ? ["disabled: no models"] : own), ...fallback].join(", ")}`;
    });
    const lines = [`Levels (${scope}): ${tiers.join("; ")}`];
    if (section.fallback !== undefined) {
      const chain = section.fallback.map((name) => `${name} → ${modelsOf(name).map((ref) => verdict(ref, rc)).join(", ")}`);
      lines.push(`Fallback (${scope}), after any level's own models, in this order: ${chain.join("; ")}`);
    } else if (anyChain) {
      lines.push(`Fallback (${scope}): none, so a level with no available model passes its run up or refuses it`);
    }
    return lines;
  });
  if (roster.local?.levels !== undefined) {
    const rc = host.resolver(ctx, roster, "local");
    const levels = roster.local.levels;
    const tiers = TIERS.map((tier) => {
      const role = levels[tier];
      return `${tierLabel(tier)} → ${role === null ? "refused: no models" : modelsOf(role).map((ref) => verdict(ref, rc)).join(", ")}`;
    });
    result.push(`Levels (local): ${tiers.join("; ")}`);
  }
  return result;
}

/** The accounts cooling now, one line each however many models wait for them, then the local models skipped because their servers could not be reached. */
function holdLines(rc: ResolveContext): string[] {
  const accounts = rc.cooldowns
    .accounts(rc.now)
    .map(({ provider, until }) => `Cooling: the account ${provider}, every model of it, until ${clock(until)} after a usage-limit or authentication error`);
  return accounts.concat(
    (rc.holds?.active(rc.now) ?? []).map((hold) => `${hold.failing === true ? "Failing" : "Unreachable"}: ${hold.ref} is ${describeHold(hold).detail}; it is tried again sooner if nothing else can take a request`),
  );
}

/** Said when the session's last request on smart-router/auto went to a model of a scope's fallback chain. */
function onFallbackLine(roster: RosterV2, last: HistoryEntry | undefined): string | undefined {
  if (last === undefined || !routesLevels(last.virtual)) return undefined;
  const matches = SCOPES.filter((name) => {
    const section = roster.scopes[name];
    return section?.fallback?.includes(last.role) === true || TIERS.some((tier) => section?.levels[tier].fallback?.includes(last.role) === true);
  });
  const scope = last.level !== undefined && matches.includes(last.level.scope) ? last.level.scope : matches.length === 1 ? matches[0] : undefined;
  if (scope === undefined) return undefined;
  return `On a fallback: the last request went to ${last.ref}, in the ${scope} fallback role ${last.role}; each new run tries its level's own models first.`;
}

function classifierLine(roster: RosterV2): string {
  const settings = roster.classifier;
  return settings === undefined
    ? "Classifier: none, so the heuristics alone weigh every prompt's demand"
    : `Classifier: ${jevModels(settings).join(", ")}, ${settings.timeoutMs} ms${settings.local === true ? "; asked on smart-router/local too" : ""}`;
}

/**
 * The prompt sources in effect, when the roster has a classifier and any of them is John's own: an
 * inline instruction or a file. A roster that only gives its levels' describe texts inline, as
 * every roster before 1.4.0-jw.4 does, shows the one line that says so.
 */
function promptStatus(host: CommandHost, roster: RosterV2): string[] {
  if (roster.classifier === undefined) return [];
  const uses = promptUses(roster, host.readPrompt);
  if (uses.every((use) => use.source === "inline" || use.source === "built-in") && uses[0]?.source === "built-in") {
    return ["Prompts: the built-in instructions, and each level's describe from the roster"];
  }
  const problem = promptProblem(uses);
  return ["Prompts:", ...promptLines(uses), ...(problem === undefined ? [] : [`Prompt problem: ${problem}`])];
}

/** The classifier smart-router/auto can ask about a message: a version 2 roster's. */
function classifierOf(roster: Loaded<Roster>): string | undefined {
  const settings = roster.kind === "ok" && roster.value.version === 2 ? roster.value.classifier : undefined;
  return settings === undefined ? undefined : jevModels(settings).join(", ");
}

/** The models Jev is asked through: each scope's own, named with its scope, and the shared one where a scope has none. */
function jevModels(settings: JevSettings): string[] {
  const own = SCOPES.flatMap((scope) => (settings.models?.[scope] === undefined ? [] : [`${settings.models[scope]} in ${scope} scope`]));
  return own.length === SCOPES.length ? own : own.length === 0 ? [settings.model] : [...own, `${settings.model} otherwise`];
}

/**
 * The terms of the run the latest history entry belongs to, as the session record keeps them from
 * that run's choice (runTerms): a planned run's demand and cost, or a run without a prompt's need,
 * level and cost, however many requests the run has made. None when the latest entry is a direct
 * or foreign request, which belongs to no run of the owner's loop; none for a run whose first
 * request chose no level (a version 1 run, smart-router/local's without per-tier roles); and none while a model picked by
 * hand is selected, which is sent as it is, by no run's choice.
 */
function termsLines(session: SessionView | undefined, selection: ExtensionContext["model"]): string[] {
  const latest = session?.history.at(-1);
  const terms = session?.runTerms;
  if (latest === undefined || latest.reason === "direct" || latest.foreign || terms === undefined || ownModel(selection) === undefined) return [];
  return terms.kind === "plan" ? decisionLines(terms.level) : needRunLines(terms.run, terms.tier);
}

export function statusText(host: CommandHost, ctx: ExtensionContext): string {
  const { roster, labels } = host.refresh();
  const session = host.session(ctx);
  const lines = [
    "pi-smart-router status",
    `Roster: ${rosterLine(roster)}`,
    `Selection: ${describeModel(ctx.model)}, thinking ${attempt(() => host.pi.getThinkingLevel(), "unknown")}`,
  ];
  const scope = roster.kind === "ok" ? scopeLine(roster.value, host.scopeOf(ctx)) : undefined;
  if (scope !== undefined) lines.push(scope);
  if (host.personalOnly()) lines.push("Policy: personal-only; work scope is disabled for the router models and classifier. Hand-selected models and other extensions are not blocked.");
  if (roster.kind === "ok") {
    const { value } = roster;
    const auto = host.resolver(ctx, value, "auto");
    // Every order shown is the one in effect for this session: the roster's, or /smart-router prefer's.
    const view = orderedRoster(value, host.order(ctx));
    lines.push("Roles on this host, cheapest first:", ...roleLines(host, ctx, view, auto), ...accountLines(ctx, value, labels, auto.scope));
    if (view.version === 1) lines.push(routingLine(view), ...codexWarnings(host, ctx, view));
    else lines.push(...orderLines(view, host.order(ctx)), ...levelLines(host, ctx, view), classifierLine(view), ...promptStatus(host, view));
    lines.push(...holdLines(auto));
  }
  const last = session?.history.at(-1);
  lines.push(`Last decision: ${last === undefined ? "none yet" : describeEntry(last)}`);
  // The terms behind the decision of the run the latest entry belongs to: the demand or a run
  // without a prompt's need, and what each candidate would cost. The run's later requests do not
  // hide them, and a run that had no level of its own shows none rather than an older run's.
  lines.push(...termsLines(session, ctx.model));
  // The effort the owner loop's latest request carried, and why; none while a model picked by hand
  // is selected, which is sent as it is.
  if (session?.effort !== undefined && ownModel(ctx.model) !== undefined) lines.push(`Thinking sent on the latest request: ${session.effort.level} (${effortWords(session.effort)})`);
  const onFallback = roster.kind === "ok" && roster.value.version === 2 ? onFallbackLine(roster.value, last) : undefined;
  if (onFallback !== undefined) lines.push(onFallback);
  lines.push(egress(host.pi, classifierOf(roster), roster.kind === "ok" && roster.value.version === 2 && roster.value.classifier?.local === true));
  return lines.join("\n");
}

/** How an order reads: its providers, first to last. */
const orderWords = (providers: readonly string[]): string => providers.join(", then ");

/** The provider order in effect in each scope the roster has, and whose it is; none when every scope keeps the roster's own order. */
function orderLines(roster: RosterV2, session: SessionOrder | undefined): string[] {
  return ORDER_SCOPES.flatMap((scope) => {
    if (!hasOrderScope(roster, scope)) return [];
    const all = orderFor(roster, session, scope);
    const tiers = TIERS.flatMap((tier) => {
      const own = session?.[scope]?.tiers?.[tier];
      return own === undefined ? [] : [`${tierLabel(tier)} ${orderWords(own)}`];
    });
    if (all === undefined && tiers.length === 0) return [];
    const whole = all === undefined ? "as the roster lists each role" : `${orderWords(all.providers)} (${all.source === "session" ? "this session, by /smart-router prefer" : "the roster's providerOrder"})`;
    return [`Provider order (${scope}): ${whole}${tiers.length === 0 ? "" : `; this session, ${tiers.join("; ")}`}`];
  });
}

/**
 * /smart-router tiers: each scope the roster has, its tiers low to super, and each tier's models in
 * the order this session tries them: the tier's own, then its local fallback, then the scope's
 * chain. It reads the roster alone, as check does; status adds what each model can do on this host.
 */
export function tiersText(host: CommandHost, ctx: ExtensionContext, only?: OrderScope): Answer {
  const { roster } = host.refresh();
  if (roster.kind !== "ok") return warning(`pi-smart-router: the roster did not load, ${rosterLine(roster)}`);
  if (roster.value.version !== 2) return warning("pi-smart-router: a version 1 roster has no scopes or tiers; /smart-router status shows its routing table.");
  const session = host.order(ctx);
  const view = orderedRoster(roster.value, session);
  if (view.version !== 2) return warning(USAGE);
  const modelsOf = (name: string): readonly string[] => view.roles.find((role) => role.name === name)?.models ?? [];
  const listed = (names: readonly string[]): string => names.flatMap((name) => modelsOf(name).map((ref) => `${ref} (role ${name})`)).join(", then ");
  const scope = host.scopeOf(ctx);
  const lines = [`pi-smart-router tiers: this session is in ${scope.kind === "ok" ? `${scope.scope} scope (${SOURCE_WORDS[scope.source]})` : "a scope that cannot be read"}, on ${describeModel(ctx.model)}.`];
  const order = orderLines(view, session);
  lines.push(...(order.length === 0 ? ["Provider order: as the roster lists each role, in every scope."] : order));
  for (const name of ORDER_SCOPES) {
    if ((only !== undefined && only !== name) || !hasOrderScope(view, name)) continue;
    if (name === "local") {
      const { local } = view;
      if (local === undefined) continue;
      lines.push(`local (${PROVIDER}/local):`);
      if (local.levels === undefined) lines.push(`  every run   ${modelsOf(local.role).join(", then ")}  (role ${local.role})`);
      else for (const tier of TIERS) {
        const role = local.levels[tier];
        lines.push(`  ${tierLabel(tier).padEnd(6)} ${role === null ? "refused: no models" : `${modelsOf(role).join(", then ")}  (role ${role})`}`);
      }
      continue;
    }
    const section = view.scopes[name];
    if (section === undefined) continue;
    lines.push(`${name} (${PROVIDER}/${name}, and ${PROVIDER}/auto in a ${name} session):`);
    for (const tier of TIERS) {
      const level = section.levels[tier];
      const own = modelsOf(level.role);
      const fallback = listed(level.fallback ?? []);
      lines.push(`  ${tierLabel(tier).padEnd(6)} ${own.length === 0 ? "disabled: no models" : own.join(", then ")}  (role ${level.role})${fallback === "" ? "" : `; then its local fallback ${fallback}`}`);
    }
    if (section.fallback !== undefined) lines.push(`  then, for every tier, the fallback chain: ${listed(section.fallback)}`);
  }
  return info(lines.join("\n"));
}

/** The provider a word names among those an order may list: its id, else the one id that contains the word. */
function providerNamed(word: string, providers: readonly string[]): string | { readonly problem: string } {
  if (providers.includes(word)) return word;
  const lower = word.toLowerCase();
  const matches = providers.filter((provider) => provider.toLowerCase().includes(lower));
  if (matches.length === 1 && matches[0] !== undefined) return matches[0];
  return { problem: matches.length === 0 ? `"${word}" names none of them` : `"${word}" names ${matches.join(" and ")}; write one in full` };
}

/**
 * /smart-router prefer: put one provider's models first, or give a whole order, in every tier of a
 * scope or in one tier, for this session. The scope is the session's, or the local roles' on
 * smart-router/local, unless the command names one. A tier keeps its models; an order may name only
 * providers of the models it governs, so it can bring no account into a scope that did not hold it,
 * and the account, scope and local checks of every pick apply as before.
 */
export function prefer(host: CommandHost, ctx: ExtensionContext, words: readonly string[]): Answer {
  const { roster } = host.refresh();
  if (roster.kind !== "ok") return warning(`pi-smart-router: the roster did not load, ${rosterLine(roster)} Nothing was changed.`);
  const { value } = roster;
  if (value.version !== 2) return warning("pi-smart-router: a version 1 roster has no tiers to order. Nothing was changed.");
  const rest = [...words];
  if (rest.length === 1 && rest[0] === "reset") {
    const changed = host.setOrder(ctx, undefined);
    return info(`pi-smart-router: the provider order is the roster's again in every scope.${changed ? " The models were registered again with their new limits." : ""}`);
  }
  let scope: OrderScope | undefined;
  if (isOrderScope(rest[0])) scope = rest.shift() as OrderScope;
  if (scope === undefined) {
    const state = host.scopeOf(ctx);
    const own = ownModel(ctx.model);
    if (own === "local") scope = "local";
    else if (own === "personal" || own === "work") scope = own;
    else if (state.kind === "ok") scope = state.scope;
    else return warning(`pi-smart-router: this session's scope cannot be read (${state.reason}), so name the scope: /smart-router prefer personal|work|local ... Nothing was changed.`);
  }
  if (!hasOrderScope(value, scope)) return warning(`pi-smart-router: the roster has no ${scope === "local" ? "local section" : `${scope} scope`}. Nothing was changed.`);
  const first = rest[0]?.toLowerCase();
  const tier = isTier(first) ? first : undefined;
  if (tier !== undefined) rest.shift();
  if (rest.length === 0) return tiersText(host, ctx, scope);
  if (rest.length === 1 && rest[0] === "reset") {
    const mine = host.order(ctx)?.[scope];
    const kept: ScopeOrder | undefined = tier === undefined || mine === undefined ? undefined : { ...(mine.all === undefined ? {} : { all: mine.all }), tiers: Object.fromEntries(Object.entries(mine.tiers ?? {}).filter(([name]) => name !== tier)) };
    const changed = host.setOrder(ctx, withScopeOrder(host.order(ctx), scope, kept));
    const shown = tiersText(host, ctx, scope);
    return info(`pi-smart-router: the ${scope} provider order${tier === undefined ? "" : ` of ${tierLabel(tier)}`} is the roster's again.${changed ? " The models were registered again with their new limits." : ""}\n${shown.text}`);
  }
  const available = providersOf(value, scope, tier);
  const where = `the ${scope} scope${tier === undefined ? "" : `'s ${tierLabel(tier)} tier`}`;
  if (available.length === 0) return warning(`pi-smart-router: ${where} has no models to order. Nothing was changed.`);
  const providers: string[] = [];
  for (const word of rest) {
    const named = providerNamed(word, available);
    if (typeof named !== "string") return warning(`pi-smart-router: ${where} has models of ${available.join(", ")}, and ${named.problem}. An order names only providers a tier already has. Nothing was changed.`);
    if (providers.includes(named)) return warning(`pi-smart-router: ${named} is named twice. Nothing was changed.`);
    providers.push(named);
  }
  const mine = host.order(ctx)?.[scope];
  const next: ScopeOrder = tier === undefined
    // An order for every tier replaces the single tiers' too: it is the whole scope's from now on.
    ? { all: providers }
    : { ...(mine?.all === undefined ? {} : { all: mine.all }), tiers: { ...mine?.tiers, [tier]: providers } };
  const changed = host.setOrder(ctx, withScopeOrder(host.order(ctx), scope, next));
  const shown = tiersText(host, ctx, scope);
  const head = `pi-smart-router: ${where} now tries ${orderWords(providers)} first. ${SESSION_ONLY}${changed ? " The models were registered again with their new limits." : ""}`;
  return info(`${head}\n${shown.text}`);
}

export function historyText(host: CommandHost, ctx: ExtensionContext, count: number): string {
  const entries = host.session(ctx)?.history.slice(-count) ?? [];
  if (entries.length === 0) return "pi-smart-router: no routing decisions in this session yet.";
  return [`pi-smart-router: the last ${entries.length} routing decisions, oldest first:`, ...entries.map((entry) => `  ${describeEntry(entry)}`)].join("\n");
}

const info = (text: string): Answer => ({ text, type: "info" });
const warning = (text: string): Answer => ({ text, type: "warning" });

/**
 * The session's scope, as /smart-router scope answers it. A session with no entry while the host's
 * default is unknown, which only a roster that does not load leaves, is held in work scope until
 * the roster loads or a scope is recorded.
 */
function scopeAnswer(scope: ScopeState): Answer {
  if (scope.kind === "ok") return info(`pi-smart-router: scope ${scope.scope} (${SOURCE_WORDS[scope.source]}).`);
  if (scope.fromDefault === true) {
    return warning(`pi-smart-router: this session has no scope entry, and ${scope.reason}. It is held in work scope until the roster loads or /smart-router scope work or /smart-router scope personal records one.`);
  }
  return warning(`pi-smart-router: this session's scope cannot be read (${scope.reason}), so smart-router/auto refuses it ${UNTIL_RECORDED}.`);
}

/**
 * Personal to work takes effect at once: the entry is recorded, and the answer says when
 * smart-router/auto refuses the scope. Changing the scope asks for no routing, so the selection
 * stays: the answer says what a model picked by hand, or smart-router/local, does in work scope.
 */
async function scopeWork(host: CommandHost, ctx: ExtensionContext, roster: Loaded<Roster>): Promise<Answer> {
  if (host.personalOnly()) return warning("pi-smart-router: work scope is disabled for the router on this personal-only host; nothing was changed. Hand-selected models and other extensions are not blocked.");
  host.pi.appendEntry(SCOPE_ENTRY, scopeEntry("work", "command", host.now()));
  const scope = host.scopeOf(ctx);
  const answer = scopeAnswer(scope);
  const lines = [answer.text];
  let warned = answer.type !== "info";
  // A scope that cannot be read, which only a Pi without bounded history gives here, is answered above.
  const refused = scope.kind === "ok" ? workRefusal(roster, scope) : undefined;
  const selection = await alignSelection(host, ctx, "work");
  if (selection !== undefined) {
    lines.push(selection.line);
    warned ||= selection.warned;
  }
  if (refused !== undefined) {
    lines.push(refused);
    warned = true;
  }
  return warned ? warning(lines.join("\n")) : info(lines.join("\n"));
}

/**
 * Work to personal asks first, and says that any earlier turns are work content, whatever put the
 * session in work scope, the host's default included; a scope that cannot be read counts as work,
 * as routing treats it. Under the latch it is refused.
 * `moved`: whether the session is in personal scope afterwards by this call's entry.
 */
async function toPersonal(host: CommandHost, ctx: ExtensionContext, asked: string): Promise<{ readonly moved: boolean; readonly answer: Answer }> {
  const scope = host.scopeOf(ctx);
  if (scope.kind === "ok" && scope.source === "latch") {
    return { moved: false, answer: warning("pi-smart-router: PI_SMART_ROUTER_SCOPE pins every session of this process to work scope, so this one cannot be moved to personal.") };
  }
  const fromWork = scope.kind !== "ok" || scope.scope === "work";
  if (fromWork) {
    if (!ctx.hasUI) return { moved: false, answer: warning(`pi-smart-router: ${asked} asks for confirmation, and this mode has no dialogs, so the session stays in work scope.`) };
    // Only the one answer moves the session: Escape, a timeout, a cancelled dialog and anything else keep work scope.
    const answer = await ctx.ui.select(MOVE_QUESTION, [KEEP_WORK, TO_PERSONAL]);
    if (answer !== TO_PERSONAL) return { moved: false, answer: info("pi-smart-router: the session stays in work scope.") };
  }
  host.pi.appendEntry(SCOPE_ENTRY, scopeEntry("personal", "command", host.now()));
  const answer = scopeAnswer(host.scopeOf(ctx));
  return { moved: true, answer: fromWork ? warning(answer.text) : answer };
}

/** /smart-router scope personal: the move, then the selection brought into line with it. */
async function scopePersonal(host: CommandHost, ctx: ExtensionContext): Promise<Answer> {
  const { moved, answer } = await toPersonal(host, ctx, "/smart-router scope personal");
  if (!moved) return answer;
  const selection = await alignSelection(host, ctx, "personal");
  if (selection === undefined) return answer;
  return { text: `${answer.text}\n${selection.line}`, type: selection.warned ? "warning" : answer.type };
}

/**
 * smart-router/personal was selected by hand. In a session that is not in personal scope it asks
 * what /smart-router scope personal asks: the selection alone never moves work content to personal
 * accounts. Declined, the session stays a work session and smart-router/personal refuses its
 * requests. Nothing to say for a session already in personal scope.
 */
export async function selectPersonal(host: CommandHost, ctx: ExtensionContext): Promise<Answer | undefined> {
  const scope = host.scopeOf(ctx);
  if (scope.kind === "ok" && scope.scope === "personal") return undefined;
  const { moved, answer } = await toPersonal(host, ctx, "Selecting smart-router/personal in a work session");
  if (moved) return answer;
  return warning(`${answer.text}\nsmart-router/personal routes only a session in personal scope, so it refuses this session's requests: choose smart-router/work or smart-router/auto with /model.`);
}

/**
 * /smart-router scope local: select smart-router/local, which routes only to the local roles. The
 * session's own scope, personal or work, stays as it is and is what the session returns to.
 */
async function scopeLocal(host: CommandHost, ctx: ExtensionContext): Promise<Answer> {
  const scope = host.scopeOf(ctx);
  const kept = scope.kind === "ok" ? `The session's own scope stays ${scope.scope} (${SOURCE_WORDS[scope.source]}).` : "The session's own scope still cannot be read.";
  if (ownModel(ctx.model) === "local") return info(`pi-smart-router: smart-router/local is already selected, so this session routes only to the local models. ${kept}`);
  const selection = await select(host, ctx, "local");
  const text = `pi-smart-router: ${selection.line} ${selection.warned ? "" : "This session now routes only to the local models. "}${kept}`;
  return selection.warned ? warning(text) : info(text);
}

/** The scope subcommands, which read the roster as it is now: its work directories, then its default, decide a session without an entry. */
async function scopeCommand(host: CommandHost, ctx: ExtensionContext, option: string | undefined): Promise<Answer | undefined> {
  if (option !== undefined && option !== "status" && option !== "work" && option !== "personal" && option !== "local") return undefined;
  const { roster } = host.refresh();
  if (option === "work") return scopeWork(host, ctx, roster);
  if (option === "personal") return scopePersonal(host, ctx);
  if (option === "local") return scopeLocal(host, ctx);
  const answer = scopeAnswer(host.scopeOf(ctx));
  // smart-router/local routes locally whatever the scope, so status says so beside the scope.
  return ownModel(ctx.model) === "local" && answer.type === "info" ? info(`${answer.text} smart-router/local is selected, so this session routes only to the local models.`) : answer;
}

/**
 * A correction of the last run: a label only, appended as a record of its own, and nothing is sent
 * again. A correction of a correction corrects the same run.
 *
 * Pi runs a command at once while a run streams, and a run has no record until the router's
 * agent_settled handler writes it, though the footer already shows it. So a run whose level the
 * router bound to it when it started is the run corrected until then, by the `at` and scope its
 * record will carry, whatever Pi says of idleness meanwhile: after the run ends, another extension's
 * agent_settled handler can still be running. Otherwise the run is the latest on this branch. A
 * pending level that no run took, such as a message's that a later extension handled, is never the
 * run corrected.
 */
function was(host: CommandHost, ctx: ExtensionContext, tier: Tier): Answer {
  const pending = host.session(ctx)?.pendingLevel;
  const inFlight = pending?.started === true ? pending : undefined;
  let previous: LevelRecord | undefined;
  if (inFlight !== undefined) {
    previous = levelRecord(inFlight, undefined, false);
  } else {
    const latest = boundedHistory(ctx.sessionManager)?.getLatestCustomEntry(LEVEL_ENTRY, { scope: "active" });
    if (latest === undefined || latest === null) return warning("pi-smart-router: no routed run to correct in this session yet.");
    previous = readLevelRecord(latest);
    if (previous === undefined) return warning("pi-smart-router: the latest smart-router.level entry is not one the router wrote, so there is no run to correct.");
  }
  host.pi.appendEntry(LEVEL_ENTRY, correctionRecord(previous, tier, host.now()));
  return info(`pi-smart-router: recorded that the last run should have been ${tierLabel(tier)}.`);
}

/**
 * The roster as it is on disk now, read back: what each selection and scope routes to, or why the
 * router refuses it. A check only: nothing is selected, recorded or sent.
 */
function check(host: CommandHost): Answer {
  const { roster } = host.refresh();
  const head = `pi-smart-router check: ${rosterLine(roster)}`;
  if (roster.kind !== "ok") {
    return warning(`${head}\nEvery smart-router model refuses every request until it is fixed. Nothing was changed.`);
  }
  const uses = roster.value.version === 2 ? promptUses(roster.value, host.readPrompt) : [];
  const problem = promptProblem(uses);
  const lines = [head, ...(problem === undefined ? [] : [`PROMPT NOT USABLE: ${problem}`]), "", ...describeRouting(roster.value, uses)];
  return problem === undefined ? info(lines.join("\n")) : warning(lines.join("\n"));
}

function reload(host: CommandHost, ctx: ExtensionContext): Answer {
  const { roster, labels, limitsChanged } = host.reload(ctx);
  const parts = [`pi-smart-router: reloaded the roster, ${rosterLine(roster)}`];
  if (labels !== undefined) parts.push(`Multi-Pass's labels ${labels.kind === "ok" ? "read" : `${labels.kind} (${labels.error})`}`);
  if (limitsChanged) parts.push("and registered the models again with their new limits");
  const text = `${parts.join("; ")}.`;
  return roster.kind === "ok" ? info(text) : warning(text);
}

/** What the command answers, for the arguments after /smart-router. */
export async function run(host: CommandHost, ctx: ExtensionContext, args: string): Promise<Answer> {
  const words = args.trim().split(/\s+/).filter((word) => word !== "");
  const [sub = "status", option, extra] = words;
  if (sub === "status" && option === undefined) return info(statusText(host, ctx));
  if (sub === "prefer") return prefer(host, ctx, words.slice(1));
  if (sub === "tiers" && option === undefined) return tiersText(host, ctx);
  if (sub === "history" && extra === undefined) {
    const count = option === undefined ? HISTORY_DEFAULT : Number(option);
    if (Number.isSafeInteger(count) && count >= 1) return info(historyText(host, ctx, Math.min(count, HISTORY_LIMIT)));
  }
  if (sub === "scope" && extra === undefined) {
    const answer = await scopeCommand(host, ctx, option);
    if (answer !== undefined) return answer;
  }
  if (sub === "was" && extra === undefined) {
    // Status and the notices show tiers in capitals, so a tier is taken in any case.
    const tier = option?.toLowerCase();
    if (isTier(tier)) return was(host, ctx, tier);
  }
  if (sub === "check" && option === undefined) return check(host);
  if (sub === "reload" && option === undefined) return reload(host, ctx);
  return warning(USAGE);
}

export function smartRouterCommand(host: CommandHost): Omit<RegisteredCommand, "name" | "sourceInfo"> {
  return {
    description: "Smart Router: status, history [n], scope [work|personal|local|status], prefer [scope] [tier] PROVIDER...|reset, tiers, was low|medium|high|super, check, reload",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      let answer: Answer;
      try {
        answer = await run(host, ctx, args);
      } catch (error) {
        answer = { text: `pi-smart-router: /smart-router failed: ${firstLine(error)}`, type: "error" };
      }
      ctx.ui.notify(answer.text, answer.type);
    },
  };
}

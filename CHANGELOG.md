# Changelog

All notable changes to this fork are recorded here, in the form of
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). A version is `<upstream base>-jw.<n>`:
the base is the latest upstream release merged into the fork's history, and `jw.<n>` counts the
fork's releases on that base. Releases are signed tags; nothing is published to npm.

## [Unreleased]

## [1.6.0-jw.1] - 2026-12-27

### Changed

- **Upstream v1.6.0.** Rebases the fork's commits onto upstream `a99503e8` and updates the
  upstream README. Upstream's v1.5.1 model-scope fix and v1.6.0 fleet mapping and benchmark
  changes address discovery and ranking that this fork replaces with explicit roster roles.
  The vendored triage, typed questions and adaptive-reasoning policy did not change.

## [1.5.0-jw.2] - 2026-12-13

### Added

- **Per-session tier query.** A Pi extension can ask `pi-smart-router:session-tiers:v1` for the
  eligible models in each tier of its own session, in routing order. The query excludes fallback
  roles and sends no prompt.

- **Initial session scope.** A trusted launcher can initialize the scope before the first prompt,
  without reclassifying a restored conversation or changing the roster default.
- **Per-session scope query.** `src/scope-query.ts` exports `sessionScope(ctx)` for an extension
  sharing the Pi process. It reads the unique live router owner for that session and returns its
  current scope or `unreadable`; it never substitutes personal when the owner cannot be identified.
  Consumers decide whether to use it and must handle an unreadable scope themselves.
- **Named accounts.** Pi can give every account of a service a provider of its own (`accountOf` in
  its `models.json`: `openai-codex-j`, `openrouter-p`). A version 2 roster binds any such provider
  by its id, with `scope` alone and no label, and a keyed provider can be bound too. The scope
  rules read the binding, never the provider's name.
- **`classifier.models`**: a model for Jev in each scope, so a work session's text is classified
  through a work account and a personal session's through a personal one.
- **`classifier.local`**: asks Jev on `smart-router/local`, through the model of the session's
  scope. Off unless the roster says `true`; it needs `local.levels`.
- **`defaultScope`**: a version 2 roster's default scope for its host, `"personal"` or `"work"`.
  A session with no scope entry, under no work directory and outside the latch, is in that scope,
  which status and `/smart-router scope` name `roster-default`; without the key it is personal, as
  before. The default records nothing, so a roster that changes it moves such a session at the next
  roster load; leaving work scope still asks first. Selecting `smart-router/work` records work
  scope, with its notice, in a session the default already puts in work scope too, at the
  selection, at session start or at the next idle prompt, so that session stays a work session
  whatever the default later says; `smart-router/auto` records nothing. A default the roster has
  no section for is an error, and the checker reads the default back. While the roster fails to
  load, the last valid roster's default holds; when no roster the process loaded says it, a session
  it would decide is held in work scope as unreadable, never personal. A version 1 roster refuses
  the key.

### Changed

- **The roster may be root's.** Home Manager can install it as a link to a file in the Nix store,
  which root owns with mode 0444; the router refused that as unsafe. A roster owned by you or by
  root is now read, by the router and by the standalone checker alike, and is still refused when
  another user owns it, when its group or others may write it, or on a platform without uids. Its
  prompt files and Multi-Pass's labels must still be yours. `--no-owner-check` is unchanged.
- **A work level or chain takes models of any work-bound account**, not only Codex and Claude
  Code. An unbound provider is still refused there.
- **A tagged prompt whose level is unavailable is refused**, where it used to be passed up to the
  next level. Its tag names the level; its chain is still tried first, and it still passes up for
  size with compaction disabled. An untagged run steps up as before.
- **Leaving work scope asks of "any earlier turns"**, where it said "its earlier turns": a session
  the host's default puts in work scope may have none yet.
- **The manual's Hera example is Hera's named-account roster** (`openai-codex-j/-p`,
  `claude-code-j/-p`, `google-j/-p`, `xai-p`, `openrouter-j/-p`, `factory-j/-p`), held to the
  fixture `test/fixtures/roster-hera-v2-accounts.json`. The Multi-Pass examples stay, labelled as
  the binding for hosts without named accounts.

### Fixed

- A file's change time is now part of what tells the router it changed. A path in the Nix store
  keeps one modification time, so a roster written where a collected store path's inode number was
  reused, with the same size, read as unchanged in a running Pi.
- A new `/goal` or `/sisyphus` draft tries the highest usable tier on untagged and `#super`
  messages, including steers. An explicit `#low`, `#medium` or `#high` on idle input takes the
  ordinary tagged route through that turn's continuations; a fresh untagged message returns to
  draft routing. The same applies to command starts when Goal X forwards the tag. A draft without
  a lower tag tries every ranked tier before the scope-wide spare. An absent
  SUPER is silent; a configured but unusable SUPER gives one advisory with the reason and actual
  fallback. Scope and local restrictions still apply. Direct commands create goals without a model
  request; their continuations route normally.
- If a Google adapter rejects the thinking level before producing any output, the router can
  offer Pi another eligible model without cooling the first model for later runs.
- A Claude subscription whose allocation for one model is spent answers 429 with "would exceed
  your account's rate limit". The router read that as a throttle, so each of Pi's retries went back
  to the same model until they ran out, and the run ended without trying the tier's next model.
  That text is now the failed model's limit: the model alone is cooled, the retry moves to the
  next model of the tier and then the fallback chain, and the account's other models stay in use.
  Any other rate limit is still a throttle and moves nothing.
- A run that ended on a throttle (a 429, a rate limit, an overloaded service) after Pi's retries
  were spent stopped there, showing only the provider's error. On a Pi with the `recover` boundary
  it now goes on with the tier's next model, then the fallback chain. Nothing is cooled, so the
  next run starts on its own model again. While Pi still has retries, a throttle stays on its
  model, as before.

## [1.5.0-jw.1] - 2026-11-23

The fork's base is now upstream v1.5.0 (`f22cbe9e`), merged into its history with the port's tree
kept. What v1.5.0 added is fitted to the four levels; [docs/upstream-1.5.0.md](docs/upstream-1.5.0.md)
says how, and which differences remain. The README's upstream part is upstream's at v1.5.0.

### Added

- **Failover within a run**, on a Pi with the virtual-model `recover` boundary (jwiegley/pi; npm's
  Pi 1.5.2 has none, and there nothing changes). A request that ended in a repetitive length stop,
  in an error with an explicit 4xx or 5xx status that is the model's own, or in a usage limit or a
  refused credential goes on with the role's next model, then the scope's fallback chain. A
  content-filter refusal never moves, `smart-router/local` stays local, and a work session never
  reaches the personal chain. A usage limit that Pi does not retry used to end the run with a
  notice to send it again; it now does so only when no alternate answers.
- **Repetitive output** is detected by upstream's test and is not counted as an answer or in the
  cost ledger, on resume either.
- **A model whose requests keep failing** with errors of its own is passed over for 30 seconds
  after the third in a row. It is a preference like the hold for an unreachable server, never a
  refusal, and `/smart-router status` lists it as `Failing`.
- **The deep-session floor on each request.** In a session over 100,000 tokens or 1,000 entries, a
  main-loop request that would go to a model of the LOW level goes to MEDIUM's choice, when a model
  that is not a LOW one can take it. A tagged run is left alone.
- **A re-check after a move to another provider.** The first tool result's request after a retry
  or a failover changed provider chooses the run's model again, once.
- **`classifier.typedJudgment`**, off by default. When `true`, the one request to Jev also asks
  upstream's six typed questions. `capability_deserved` (0 to 3, LOW to SUPER) can replace the
  level, `destructive` at 0.7 or above takes the risky floor, and a `task_kind` of plan, debug or
  review makes a prompt a planning one for its demand; the other three are recorded. The run's
  record keeps the answers and the guards `typed-judgment` and `destructive`.

### Changed

- The local-unreachable rule reads a 502 only where an error text begins, so a 502 quoted inside an
  error body holds no server.

## [1.4.0-jw.6] - 2026-11-23

Session-level provider ordering, scoped models, and tiered local routing. No roster migration is
required. To try another provider first without changing the roster, use `/smart-router prefer`;
`/smart-router tiers` shows the effective order.

### Added

- **A provider order.** `/smart-router prefer PROVIDER...` puts those providers' models first in
  every tier of the session's scope, so `/smart-router prefer claude` and `/smart-router prefer
  codex` switch a session between the two. A tier keeps exactly the models the roster gives it;
  only their order changes. It takes a scope (`personal`, `work`, `local`) and a tier, and `reset`
  returns to the roster's order. The order is the session's alone: the router keeps it in memory
  and writes no file and no entry, so a new session starts from the roster as written. An order
  may name only providers the scope's tiers already hold, so it brings no account into a scope.
  John asked for this on 2026-11-23, in place of an order chosen from measured quota.
- `providerOrder` in a version 2 roster gives each of the three scopes a default order. A roster
  without it routes as before.
- `/smart-router tiers` lists each scope, its tiers and each tier's own models, local fallback and
  fallback chain, in the order the session tries them. `/smart-router status` and `/smart-router
  check` show the order in effect and whose it is.
- **`smart-router/personal` and `smart-router/work`** route by level as `smart-router/auto` does,
  each in its one scope. Selecting `smart-router/work` records work scope, as `/smart-router scope
  work` does. Selecting `smart-router/personal` by hand in a work session asks what
  `/smart-router scope personal` asks; declined, the session stays a work session and the model
  refuses with "Nothing was sent". The session's scope decides which accounts a request may
  reach, never the selection, and every pick checks it again.
- `/smart-router scope local` selects `smart-router/local` and records no scope.

- Version 2 rosters can declare ordered local roles for each tier and share those roles as fallback
  candidates in personal and work scopes. `smart-router/local` classifies offline, and refuses a
  prompt whose tier is explicitly empty instead of routing down. Every local candidate still passes the provider and
  LAN-host checks.
- Claude Code and its numbered native provider instances require explicit account bindings; work
  scope can use only work-bound instances. The router cannot independently verify a native login.
- `PI_SMART_ROUTER_PERSONAL_ONLY=1` restricts the router to a readable personal scope and refuses
  work or unreadable scope before routing or Jev. Hand-selected models and other extensions remain
  outside that restriction. An inherited work latch is preserved and refused, not reinterpreted.

### Fixed

- A run under way keeps its level when the session's scope changes. `/smart-router scope work`
  given during a personal SUPER run left the run with no model it could stay on, and its next
  request fell to the default role, MEDIUM, while the footer still said `super` and the run's level
  record said personal scope with a work MEDIUM model. Such a run now takes the level it had, in
  the scope it is in, by the climb a tagged run makes: that level's own models, its fallback chain,
  then a level above, never one below. When none can take it the request is refused with "Nothing
  was sent". The footer names the model the run is on, `/smart-router status` and the level record
  the scope and that model, and `/smart-router history` marks the move `run:level`. What
  pi-cache-optimizer is told agrees, and a retry's refusal of filtered content stands (John,
  2026-11-23).
- `smart-router/local` with per-tier local roles no longer refuses a run that starts without a plan
  with "no local tier was planned for this run". A run an extension starts (a mail notice, a goal
  continuation, a loop), and a prompt's run whose plan could not be matched to it, now take the
  level of the last three planned prompts or the session's last need, whichever has local models,
  at that tier's local role, and the tier of `local.role` where neither has or the session has
  planned nothing; `/smart-router status` and the cache optimizer's prediction say the same. The
  refusal stopped every such run in a session on the local model (John, 2026-11-22).

### Changed

- **`/smart-router scope work` and `scope personal` select that scope's model** when one of the
  router's own models is selected, so the command and the model name the same scope. Until now no
  command moved the selection. A model picked by hand still stays selected.
- Notices that named "smart-router/auto and smart-router/local" now say "every smart-router
  model", and `/smart-router reload` says "registered the models again".
- The router handles `model_select`, to record or ask about the scope of `smart-router/work` and
  `smart-router/personal`. It changes and blocks no selection there.
- **The footer is one short item**, `super high → gpt-6.2-astra`: the level the run needs, the
  thinking effort its latest request carried, and the model that request went to. John asked for
  this on 2026-11-19: "Just the model tier, the thinking level, and which model it's actually
  using." It replaces the two items of 1.4.0-jw.5, `thinking high (SUPER)` under
  `smart-router-effort` and `personal SUPER → gpt-6.2-astra (tag)` under `smart-router-level`. The
  one item keeps the key `smart-router-level`, and `smart-router-effort` is no longer set.
  - The footer no longer says the scope, what decided the level, what the cost rule compared, why
    the effort was sent, or the `fallback` and `escalated` marks. `/smart-router history` and
    `/smart-router status` say them, as before.
  - It follows every request the router routes, so a retry's model shows when the retry is sent
    and not when it answers.
  - A planned prompt shows `super → gpt-6.2-astra` until its first request is sent. A run without
    a level, as on `smart-router/local` or under a version 1 roster, shows its effort and model,
    `max → GLM-5.3-Flash-oQ4e-mtp`, where 1.4.0-jw.5 showed the effort item alone.
- **The README is upstream's again**, as it stands at v1.4.0 (`54bee53d`), with one added section,
  "This fork", that says how the fork differs: what it keeps of upstream, a table of the
  differences, how to install it, one example roster and its commands. John asked for this on
  2026-11-19: the README's size had got out of hand.
- **The fork's manual is `docs/manual.md`.** It is the README of 1.4.0-jw.5, changed only in its
  title, a pointer to the README and its relative links, so the README sections that the entries
  below cite are in the manual. The tests that held the README's rosters and redaction tables to
  the code now hold the manual's, and one more holds the README's roster to the checker.
- The package ships `README.md` as before and not `docs/`: the manual is in the repository only.

## [1.4.0-jw.5] - 2026-11-18

Weighted demand and cost-aware switching. On 2026-11-17 and 11-18 John asked that
`smart-router/auto` choose a model the way the original pi-smart-router set out to, "a weighting,
and Jev is one input into the 13-stage process", and that the session not "stay on the stronger
model unless the cache economics dictate that it's cheaper to do so". The design is
`docs/superpowers/specs/2026-11-18-weighted-demand-cost-switching-design.md`.

Upgrading from 1.4.0-jw.4: no roster change is needed. A roster without the new sections gets the
defaults, and the `stickyIdleMinutes` and `classifier.closeCall` that John's rosters carry are
accepted and ignored. These are visible without a roster change:

- An untagged prompt's level comes from its demand, Jev and the heuristics together, not from Jev
  alone or the keywords.
- A prompt that needs a stronger model than the current one moves up at once; otherwise the session
  leaves its model only when another adequate one costs more than 15% less for the coming work.
  Nothing holds it by time.
- The footer shows the demand and the costs compared, as in
  `personal MEDIUM → gpt-6.1-terra (demand 1.3; moved, $0.63 vs $2.00)`, and `/smart-router status`
  shows the terms behind the last decision.
- A run without a prompt, such as a goal continuation, takes the highest level of the branch's
  last three planned prompts, at least MEDIUM in a very deep session.
- A run whose last three tool calls in a row failed, whatever the tool and the text, moves one
  level up to that level's own model, with a notice, or stays when that model is not available.
- `/smart-router local on|off|status` is gone: `local` is an unknown subcommand, answered with the
  usage. `PI_SMART_ROUTER_LOCAL_ONLY` and an old session's pin entry are ignored, with no notice.
- Each request's thinking effort follows its turn type, as upstream's adaptive reasoning sets it:
  at `/thinking medium` (Pi's default) or `off`, `minimal` after a tool result, `low` for an
  ordinary turn, `medium` for planning, `high` on SUPER or in a run that moved up; any other level
  is never lowered, and a role's fixed `thinking` is kept. A change of effort costs that model's
  prompt cache. The footer's new `smart-router-effort` item says which effort and why.

Jev's request is unchanged, byte for byte, at `classifier.context.messages` of 5 or more; at 1 to
4 it may now carry earlier messages, since its read is the heuristics' 20-message window.

### Added

- **The demand.** An untagged prompt on `smart-router/auto` under a version 2 roster gets a number
  from 0 (LOW) to 3 (SUPER): Jev's expected level, weighted by its confidence, blended with
  upstream's heuristics, `(4·c·Jev + 1·heuristics) / (4·c + 1)`. Guards: under 60% confidence the
  heuristics can only raise it; within 0.1 under a cut (0.75, 1.5, 2.25) it takes the level above;
  a risky operation gets at least HIGH, as before; and a conversation over 100,000 tokens, or whose
  active context holds over 1,000 entries (Pi counts them from the last compaction, an extension's
  own entries included), gets at least MEDIUM. That floor holds for a prompt and for a run without a
  prompt, so once the session has planned a run a conversation known to be that large never routes
  to LOW without a tag; before that, a run without a prompt stays on the model used last. The size
  is unknown right after a compaction, after a move to another leaf and after an answer whose usage
  could not be read; until the next answer only the count of entries can raise the level, and after
  a compaction that count has started again. Without an answer from Jev, or when the conversation
  cannot be read, the heuristics decide alone. The heuristics count the latest 20 messages as Pi
  would send them to the model, and an extension's own entry, which is not a message entry, is not
  read (`src/demand.ts`).
- **The cost choice.** Among the first available model of the needed level and of each level above
  it, the run goes to the one its expected run costs least on (`src/cost.ts`): the first request
  at the cached-input price for what survives in the model's cache, by a survival table measured on
  Hera, and the rest at the input price; later requests mostly at the cached-input price; output at
  the output price; priced for a run shaped like the branch's recent runs, over a horizon that grows
  with lighter prompts in a row. Leaving the current model adds the cost of its cache, should its
  level be needed again. The current model keeps the run unless another is cheaper by more than the
  margin. A change of thinking effort counts as a lost cache. With a figure missing (no usage yet, a
  usage whose figures are not finite numbers of zero or more, a model without a price, a clock that
  went backwards, or right after a compaction or a move in the session tree), the needed level's
  own model takes the run and the footer says `cost unknown`.
- **The ledger** (`src/ledger.ts`): what each session has measured, kept in memory: each model's
  cached size, time and effort, keyed by `provider/id`; which providers report cache writes; the
  shape of the branch's last ten runs; the level each of its last ten runs needed; and the needs
  of its last three planned prompts, from which a run without a prompt takes its level. A resumed
  session seeds it from one bounded read, so a warm model is priced warm; an answer older than the
  branch's latest compaction seeds nothing. A compaction forgets the caches; a move to another leaf
  forgets the branch's figures too, even when the new leaf is an ancestor of the old one. A usage
  whose figures are not finite numbers of zero or more is recorded as nothing.
- **Escalation** (`src/stuck.ts`): after three failed tool calls in a row, whatever the tool and
  whatever the text, as upstream counts them below its top tier, the run's next request moves one
  level up, to that level's own model, once per run, never from SUPER and never for a tagged run,
  with the notice "pi-smart-router: this run's last three tool calls failed, so it moves up from
  MEDIUM to HIGH (gpt-6.1-sol)." and `escalated` in the footer and the record. A successful result
  among the last three means the run is not stuck. A stuck run never moves to a fallback chain and
  never looks further up: when the level above's own model is not available it stays, nothing is
  shown, and a later request of the same run can still move.
- **Two optional roster sections**, `demand` (`jevWeight`, `heuristicsWeight`, `minConfidence`,
  `closeCall`, `cuts`, `deepSessionFloor`, `weights`) and `switching` (`margin`, `horizonCap`,
  `cacheSurvival`), with the defaults above (`src/settings.ts`). The checker reads both back in
  words and refuses weights that are negative or all zero, cuts that do not ascend, and a survival
  table whose seconds do not rise or whose chances rise.
- **Thinking effort by turn type** (`src/effort.ts`; John, 2026-11-18: "Exactly as upstream: effort
  follows each request's turn type"). Upstream v1.4.0's adaptive reasoning, ported rule for rule:
  the turn type from the request's last message (a tool result; a user message holding "plan",
  "architect" or "design"; anything else), its table (`minimal`, `low`, `medium`, and `high` on
  SUPER's model or in a run that moved up for being stuck), and its merge: at `medium` or `off` the
  table's level is sent, any other level is never lowered and is raised when the turn asks for
  more, a floor and then a ceiling bound the table's level, and a model that does not reason, or
  supports no level up to the turn's, gets the selected level. A role's fixed `thinking` is kept.
  It applies to every routed request, a compaction's summary included, under both roster versions.
  The cost choice prices each candidate at the effort the request would be sent on it, so the
  request carries the effort its price assumed. The footer's `smart-router-effort` item and
  `/smart-router status` say which effort the latest request carried, and why, as in
  `thinking minimal (after a tool result)`. On John's ChatGPT-account models each change of effort
  between two requests to one model costs a full-price read of the conversation.
- **The `adaptiveReasoning` roster section**, version 2: `enabled` (default `true`), `minLevel`
  and `maxLevel`, each one of `minimal` to `max`, the floor never above the ceiling; upstream's
  defaults without it, and always under version 1, which has no off switch. The checker reads the
  rule back in words.
- **The review script**, `scripts/review-demand.ts`: it replays the rated runs of the session files
  it is given and reports how often the heuristics, Jev and the blend named the level John meant.
  It reads only those files, sends nothing, prints no prompt text, and is not shipped. It runs on
  John's sessions only at his word.
- **Upstream's low-intensity scoring**, vendored: `src/triage/tier-features.ts` from v1.4.0
  (`54bee53d`), changed only in its imports and a header, with its types in `src/triage/types.ts`.
  `scripts/vendor-drift.mjs` compares it with upstream, as it does the triage engine.
- **Records** of a level carry `need`, the run's `demand` and its `cost` terms, and `escalated`;
  the source `heuristics` marks a level the heuristics decided alone.
- **Footers** for every outcome: `(demand 1.2; stayed, $0.10 vs $0.16)`,
  `(demand 1.8; chose, $0.14 vs $0.31)`, `(demand 1.0; cost unknown)`, and for a run without a
  prompt `(run; moved, $0.23 vs $0.33)`, `(run; cost unknown)` and `(run)`; with `, jev <failure>`,
  `, floor`, `; escalated` and `; fallback` as marks. `/smart-router status` shows the terms of the
  run the last decision belongs to, a run without a prompt included, however many requests the run
  has made: the demand's terms, or a run without a prompt's need, where it came from and its level,
  every guard that applied, and each candidate's cost, cache and survival. A hand-picked model
  shows none. `/smart-router history` shows each planned run in the footer's form.

### Changed

- **Levels come from the blend.** The keywords no longer decide a version 2 level when Jev fails:
  the heuristics do. Jev's four probabilities are all used, not only its top choice. The footer's
  `(jev 82%)`, `(keywords; jev timeout)` and `(floor)` give way to the forms above.
- **`stickyIdleMinutes` and `classifier.closeCall` are accepted and ignored**, within their old
  ranges, and the checker says so: nothing holds a session by time, and `demand.closeCall` decides a
  close call on the demand's scale.
- **Compaction before a move.** With Pi's compaction enabled, a model too small for the conversation
  is still a candidate, priced with one summary request on the current model and the conversation
  the compaction leaves; if it wins, Pi compacts first. Pi writes the summary with a request of its
  own that no cache serves, so its input is priced at the writing model's uncached input price, on
  the conversation less what the compaction keeps (`keepRecentTokens`): an upper bound, which errs
  toward staying. Its output is priced at 4,000 tokens. When Pi's cut falls inside a turn it writes
  two summaries; the second one's output is not priced. The reasoning a summary may add, the wait
  before the answer and the detail a summary loses are not priced. With compaction disabled, such a
  model is passed over and a too-small level steps up, as before. A version 1 roster, which has no
  fit rule left, sends a request too large for its model as it is when compaction is disabled.
- **A run without a prompt**, and a prompt's run whose plan cannot be matched to it, takes the
  highest level of the branch's last three planned prompts (with none known, the level its session
  last needed), raised to the deep-session floor in a very deep session, through the same choice,
  instead of the model used last or the level's first model. A prompt another extension sends and
  the router plans, such as pi-idle-check's resend of the latest message, counts among those
  prompts; a run without a prompt does not. pi-cache-optimizer is told the model that choice will
  take. Such a run writes no level record.
- A level record writes `need` where earlier versions wrote `asked`; records with `asked` or
  `source: "keyword"` still read.
- **A version 1 role no longer prefers the model that answered last.** The preference went with the
  level hold: a new run planned onto the role of the model that answered last now takes that role's
  first available model, not the last responder. Within a run, requests still stay on the run's
  model.
- AGENTS.md: the classifier rule no longer mentions the pin, and `scripts/` holds development
  scripts that never run in a session.
- The package version is `1.4.0-jw.5`.

### Removed

- **The local-only pin**: `/smart-router local on|off|status`, `PI_SMART_ROUTER_LOCAL_ONLY` and the
  `smart-router.pin` entry, with every "under the pin" branch. `/smart-router local` is an unknown
  subcommand, answered with the usage, as any other. Nothing reads the variable and nothing looks
  for an old pin entry, and neither produces a notice; a session that holds one still loads and
  routes by level.
- **The level hold**, the five-minute rule, in both roster versions, with its history codes
  `hold:sticky` and `reopen:idle`.
- **The fit hold** (`hold:fit`), and, with compaction enabled, the step-up for fit.

### Decided on 2026-11-18

John answered the design's five open decisions and approved it for building on a local branch:

1. **Requests that follow a tool call** stay on the model the run started on.
2. **Jev joins "the 13-stage process" as a weight**: one weighted term beside upstream's own
   heuristics, after which the roster maps the result to a model.
3. **The local-only pin is removed**: "Let's drop this pin feature since we added it but it has no
   value."
4. **A stuck run moves up**: one level, after three identical failed tool calls in a row. His
   ruling after the build counts any three failures in a row, as upstream does below its top tier
   (below).
5. **Thinking effort by turn type**: "Yes, as upstream does." The same day the design found that a
   change of effort discards the prompt cache on his ChatGPT-account models, so this one was held
   for his word again with that finding before him. He chose the design's third choice, twice, the
   second time with the cache cost stated: "Exactly as upstream: effort follows each request's turn
   type." This release builds it (above).

### Decided during the build

The build met cases the design did not settle; the designer's calls on them, for John to confirm or
overrule, are in the design's last section, "Decided during the build", under these headings:

- The demand
- The cost choice
- Runs without a prompt, and a stuck run
- What John sees
- Thinking effort
- Rosters and the review script

On 2026-11-18 John overruled four of those calls, and the design's last section now carries his
rulings: a run is stuck when its last three tool calls in a row failed, whatever the tool and the
text, exactly as upstream counts them below its top tier; a stuck run goes one level up to that
level's own model or stays; a run without a prompt takes the highest level of the last three
prompts; and `PI_SMART_ROUTER_LOCAL_ONLY` and an old pin entry are ignored with no notice.

### Unchanged

- A tagged run takes its level at once and is never priced or raised.
- The roster's levels, fallback chains, scopes, account bindings and exclusions; a work session on
  `smart-router/auto` reaches only the work-bound Codex account.
- `smart-router/local` routes only to the local role, in every scope, with no demand and no cost.
- A model picked by hand is sent as it is.
- Jev is asked once per prompt, through Pi, after redaction, within its 1 s limit, never on
  `smart-router/local`, for a steer or follow-up, or for a run without a prompt.
- Runtime code opens no connection, starts no process, sets no timer and writes no file, and keeps
  no prompt text.

## [1.4.0-jw.4] - 2026-11-17

A scope's fallback chain, a roster checker, and Jev's prompts as files John edits. On 2026-11-17
John specified the routing he wants ("smart-router/auto on personal should also use: astra, sol,
terra, luna -- based on difficulty of the task -- and then when tokens run out there it should use
OpenRouter GLM-5.3-Flash and Qwen3.8, with a final fallback to GLM-5.3-Flash on Hera, Qwen3.8 on
Nyx with a fallback to Qwen3.8 on Hera. smart-router/local only uses those last three."), and asked
that "these decisions about which models to use ... should be very easy to change and reconfigure",
with Jev's instructions as "a set of prompts ... that is also very easy to modify".

Upgrading from 1.4.0-jw.3: no roster change is needed, and a roster that uses none of the new
fields parses to the same value, routes the same and sends Jev the same request, byte for byte.
These are visible without a roster change:

- `/smart-router status` has one more line, for the prompt sources, and lines for accounts that
  are cooling and models that are held; the usage text names `check`.
- A usage limit on one model of a subscription account now cools the account's other models with
  it, for the time the error names when it names one.
- A local model whose server cannot be reached gives way to the next one and is passed over for
  five minutes while another can take the request; a retry that names a limit tries each
  candidate once per run.
- A run that ends unanswered on its account's limit shows a notice that says to send it again and
  where it will go.
- Jev's request is unchanged, byte for byte, unless a prompt is edited.

A run's record may carry `fallback` or the Jev failure `prompt`, both only under the new fields.

### Added

- **`scopes.<scope>.fallback`**, a list of roles: the scope's fallback chain. On
  `smart-router/auto`, outside the pin, a level tries its own models and then each chain role's
  models, in the order written. One chain serves every level of its scope, and its roles are no
  level's, so a model still sits in exactly one role.
  - A level takes the chain before it passes its run up, so the run keeps its level: its record's
    `tier` does not change, and the record carries `fallback` when a chain model answered.
  - A chain model holds no level, and each new run starts from its level's first model, so a
    session returns to the level's own model as soon as that can take requests again, as version
    1's fallback role returned to its primary. A retry after a usage-limit or authentication error
    goes on through the chain and never back to an earlier role or to the level.
  - The chain is the declaring scope's alone. A personal chain takes no work-bound model, and a
    work chain takes only work-bound Codex models, for which the built-in `openai-codex-3/*`
    exclusion is lifted as for a work level. A work scope without the field behaves as before.
  - A chain may name the local role, which is how `smart-router/auto` reaches the local models.
    `smart-router/local` never uses a chain.
  - A run planned onto a chain model shows a notice and `; fallback` in the footer; status lists
    each scope's chain with its models' verdicts and says when the last request went to one; a
    refusal names the chain's roles as fallbacks.
- **A local server that cannot be reached gives way.** John's routing ends "Qwen3.8 on Nyx with a
  fallback to Qwen3.8 on Hera", and a connection failure used to retry the same model. Now a
  request to a local model (the roster's local providers on its local hosts) that fails before any
  output because a connection to its server could not be made holds that model for
  **`unreachableMinutes`**, a new roster field (1 to 60, default 5), and goes to the candidate
  written after it that is not held, round its role once, then on along the scope's chain.
  - A hold is a preference, never a refusal: when every candidate is held, a retry stays on the
    model it has under Pi's backoff, a new run takes the first held model in the written order,
    and an answer from a held model lifts its hold. With one local model, nothing changes.
  - Unreachable: a refused or reset connection, a name that does not resolve, no route, a connect
    timeout, the SDK's generic connection error, a failed TLS handshake or certificate
    verification, a socket closed before an answer, or 502. Not: a request or read that timed out,
    503, 504, 500, a stream cut off, a rate limit, "overloaded", any failure after output has
    started, or a cloud model's connection failure. Those keep their model.
  - Holds are apart from cooldowns and apply to local-role models too. `smart-router/local` and
    the pin stay in the local role and its policy. Status shows `unreachable-until-HH:MM` and an
    `Unreachable:` line. Five minutes, not less, so that a session does not flap between two
    hosts, each move a cold prefill.
- **A notice when a run ends on its account's limit.** Pi does not retry Codex's usage-limit text
  or a spent credit, so the request that hits the limit fails. The router says so at that moment:
  a run with nothing done is to be sent again, and the notice names where that goes; a run that
  had already answered or run tools stopped partway, and is to be asked to continue, not sent
  again; and when nothing else can take it, the notice says when the account is back. It does not
  resend by itself: the hook Pi 1.5.2 offers for that, `agent_before_settle`, was built and
  removed, because registering it stopped Pi's cache warming in the behaviour suite and makes Pi
  rebuild a session's context at every run's end.
- **`--no-owner-check`** for the standalone checker, for a build-time check of a roster in the Nix
  store. The router itself never reads a file another user owns.
- **`/smart-router check`** and the standalone **`node src/check-cli.ts <roster.json>`**: the
  roster read back with the router's own parser. For each selection and scope, the models in the
  order tried, the fallback chain, what the pin leaves, the local set, the source of each of Jev's
  prompts and the account bindings; or the first error with its place. The standalone checker
  imports nothing of Pi's and needs no session and no credentials; it exits 0, 1 or 2.
- **Jev's prompts are editable.** `classifier.instructions` (inline) or
  `classifier.instructionsFile` (a file's name) replaces the built-in question, and a level takes
  `describeFile` in place of `describe`. Prompt files are plain text or Markdown in
  `<agentDir>/smart-router/`, read with the roster's safe reader, refreshed with the roster, with
  HTML comments left out of what is sent. Status shows each prompt's source.
- README: "A fallback chain", with John's routing as the worked example and the note that a
  fallback sends the conversation to another vendor and to LAN models; "Jev's prompts"; and
  "Changing the routing", with the commonest edits as before and after, and "Checking a roster".

### Changed

- **A pinned session on `smart-router/auto`**, in a scope whose fallback chain names the local
  role, now routes to the local role's models, in the role's order and inside the pin's policy. It
  was refused, and still is in every other scope, with the text that names `smart-router/local`.
  The chain's cloud roles are never used under the pin.
- **A limit cools what it is about.** A usage limit, a quota, billing or a 401 is the account's: on
  a subscription provider (`openai-codex`, `anthropic`, `github-copilot`, or a Multi-Pass alias) it
  cools every model of that provider id, not only the one that failed, under version 1 rosters too.
  Spent credit (402, "payment required", "insufficient credits"), which was not recognised at all,
  cools every model of the provider id on any provider, so OpenRouter out of credit no longer
  blocks the way to the local models. A 403 and a model that is not found cool the one model. A
  limit that names its wait ("Try again in ~42 min", "2 hours 30 min") cools for that long, at
  most a day; others for `cooldownMinutes`. The account is cooled only by an account error's own
  words, or by 401 or 402 where the error text begins, not by a number or a word inside an
  unrelated error. A provider id is one account, so the work and personal accounts never
  cool each other. In a work session, a limit on one work model now refuses the other work levels
  for that time, where a run stepped up to another model of the same exhausted account; the
  refusal says when the account is tried again, and does not offer another work Codex model. Status shows one `Cooling:` line for an account.
- **A retry that names a limit tries each candidate once per run.** Local-role models are never
  cooled, and such a retry went back and forth between two of them.
- **A session keeps its level on the chain, and returns from it.** A chain model stands for the
  level the session's last planned run took, so a session at SUPER stays at SUPER through the
  sticky window and resumes there. A run that starts without a prompt (a goal continuation, a
  loop's) now goes back to that level's own model at its first request once the model is
  available; it stayed on the chain model for as long as such runs kept starting. A resumed
  session takes its level from its latest level record.
- **A run keeps its level when no candidate fits** and every level would take the same chain
  model; it was recorded at SUPER, stepped up.
- **Jev's prompts are redacted** like the message, whatever their source, since a prompt file can
  be a link to any file John owns. A prompt may hold no control character, and a placeholder's own
  text is no longer repeated in the error.
- `smart-router/auto` declares the smallest context window and output budget among the first
  available model of every role it reaches, which now includes each fallback chain's roles.
- A prompt file that cannot be used (missing, unsafe, empty, too long, an unclosed comment, a
  `{{placeholder}}` or a `TODO` line) stops no route: Jev is not asked in the scopes that need it,
  the keywords decide, and the record and footer say `jev prompt`.
- AGENTS.md: the runtime reads the prompt files too, a prompt reaches nothing but Jev, and
  `src/check-cli.ts` is not runtime code.
- The package version is `1.4.0-jw.4`.

### Unchanged

- An invalid, missing or unsafe roster still makes both models refuse every request, with no last
  valid copy kept in use: such a copy would keep sending to a model or account an edit had just
  removed. The checker is the remedy.
- `smart-router/local` routes only to the local role, in the role's order, never to a cloud model,
  in every scope, pinned or not.
- A work session on `smart-router/auto` reaches only the work-bound Codex account. No chain can
  name a personal-account, OpenRouter or local model for it.
- Jev is asked once per routed run, never under the pin, on `smart-router/local`, for a steer or a
  follow-up. Its request has one question whose choices are exactly the four levels; no prompt can
  add a label, name a model, change the scope or lift the pin.
- A model picked by hand is never changed, reverted, refused or locked.
- Local-role models are never cooled. A cloud model's connection failure, a timeout, and a failure
  after output has started still retry the same model.
- A rate limit (429, "too many requests") still cools nothing, holds nothing and triggers no
  fallback: Pi retries the same model, and the next run goes to the same model.
- Cooldowns and holds are kept per router instance, that is per session, in memory.

## [1.4.0-jw.3] - 2026-11-17

`smart-router/local` routes in a session whose scope cannot be read, without the pin. On 2026-11-17
John decided "Let local route there too": selecting `smart-router/local` means local routing in
every scope state, personal, work or unreadable, pinned or not, so it has no scope refusal left.

Upgrading from 1.4.0-jw.2: no roster change is needed. One thing behaves differently: in a session
that is not pinned and whose scope cannot be read (a malformed `smart-router.scope` entry, a custom
message of that type, or scope entries whose read fails), `smart-router/local` now sends the
conversation to the roster's local models, where it sent nothing before.

### Changed

- In a session whose scope cannot be read, outside the pin, `smart-router/local` routes to the
  roster's local role: the run's first request, continuations, retries, compactions and summaries,
  and requests of sessions that share the route. It plans the run and tells pi-cache-optimizer of
  its pick as it does in either scope. It did refuse: "smart-router/local: this session's scope
  cannot be read (...). Nothing was sent. Record it again with /smart-router scope work or
  /smart-router scope personal, or choose a work Codex model with /model." That refusal is removed;
  the text remains `smart-router/auto`'s.
- Such a run resolves in work scope, the narrower one, as a pinned session's already did. Its
  requests are local-only and carry no account, and every pick still passes the check that it is
  in the local role and inside the roster's local policy. Routing it records neither a scope nor a
  pin, so the scope stays unreadable until a `/smart-router scope` command records one.
- This holds whatever scopes the roster serves, under a version 1 roster too.
- `/smart-router local off` on `smart-router/local` in a session whose scope cannot be read now
  says "smart-router/local routes to the local models without the pin in every scope, so its next
  requests go to them. Its scope cannot be read (...), so smart-router/auto refuses its requests
  until /smart-router scope work or /smart-router scope personal records it again." It did say that
  `smart-router/local` refuses its requests, as `smart-router/auto` does.
- The package version is `1.4.0-jw.3`.

### Unchanged

- `smart-router/auto` still refuses a session whose scope cannot be read, pinned or not, until a
  scope is recorded again: it cannot tell which account to use. Jev is not asked there, and a tag
  has no effect.
- `smart-router/local` never routes to a model outside the local role and the roster's local
  policy, in any scope state: with no local model it refuses rather than fall back.
- Both models still refuse while the roster does not load, and on a Pi without bounded session
  history, where the pin cannot be read either.
- A model picked by hand is never changed, reverted, refused or locked, and the router selects a
  model only at `/smart-router local on`. Selecting `smart-router/local` does not pin.

## [1.4.0-jw.2] - 2026-11-16

`smart-router/local` routes in work scope without the pin. On 2026-11-16 John decided "Let
smart-router/local route in work scope": selecting `smart-router/local` is itself the request for
local routing, so a work session on it routes to the local role's models exactly as a pinned one
does.

Upgrading from 1.4.0-jw.1: no roster change is needed. One thing behaves differently, and John
accepted it with the decision: in a work session that is not pinned, on the shared work machines
too, `smart-router/local` now sends the conversation to the roster's local models, which are not
the work account, where it sent nothing before.

### Changed

- In work scope, outside the pin, `smart-router/local` routes to the roster's local role: the run's
  first request, continuations, retries, compactions and summaries, and requests of sessions that
  share the route. It plans the run and tells pi-cache-optimizer of its pick as it does in personal
  scope. It did refuse: "smart-router/local: this session is in work scope, where
  smart-router/local answers only while the session is pinned to local models. Nothing was sent.
  ...". That refusal and its text are removed.
- This holds whatever scopes the roster serves. Under a version 1 roster, or a version 2 roster
  without a work scope, a work session's `smart-router/local` routes to the local role too, while
  `smart-router/auto` still refuses that session.
- `/smart-router scope work` with `smart-router/local` selected, and `/smart-router local off` in a
  work session on it, now say "In work scope smart-router/local routes to the local models without
  the pin, so its next requests go to them, not to the work account." The first is an information
  notice now, unless `smart-router/auto` refuses the scope; it was a warning.
- The package version is `1.4.0-jw.2`.

### Unchanged

- `smart-router/local` never routes to a model outside the local role and the roster's local
  policy, in any scope: with no local model it refuses, "smart-router/local: no local model can
  take this request (...). Nothing was sent. Start the local model server and send the prompt
  again, or choose smart-router/auto or a work Codex model with /model."
- Outside the pin, `smart-router/local` still refuses a session whose scope cannot be read, as
  `smart-router/auto` does, until a scope is recorded again.
- `smart-router/auto` in work scope still goes only to the work-bound Codex account.
- A model picked by hand is never changed, reverted, refused or locked, and the router selects a
  model only at `/smart-router local on`. Selecting `smart-router/local` does not pin.

## [1.4.0-jw.1] - 2026-11-16

The fork's 1.3.0-jw.3 carried onto upstream v1.4.0. Upstream's v1.4.0 tag (`54bee53d`) is merged
into the fork's history by a merge that keeps the fork's tree, as upstream main (`58e87b59`) was
for 1.3.0-jw.1. No commit is rewritten, and `main` fast-forwards. The router behaves as it did in
1.3.0-jw.3.

Upgrading from 1.3.0-jw.3: nothing is required. No roster, command, notice, refusal or handler
changes. Of the shipped files, only `package.json` and `README.md` differ, in the version and in
the statement of the upstream base.

### Changed

- The upstream base is v1.4.0. The 35 upstream commits from `58e87b59` to v1.4.0 bump upstream's Pi
  development dependencies from `^1.3.0` to `^1.5.2`, add a model-mapper rule and benchmark aliases
  for Kimi K3 and K3.1 Pro, list Gemini 4 `carbon` and `hydrogen` as ungrounded, add a SWE-Marathon
  benchmark source, keep curated benchmark rows through a live ingest, and keep release records
  under `spine-tasks/`. Of the 47 files they change, 44 belong to what this port removed: the model
  mapper, the benchmark profiles with their ingest scripts, fixtures and tests, two documents and
  `spine-tasks/`. The other three, `README.md`, `package.json` and `package-lock.json`, the port
  had replaced with its own. So none of upstream's changes is in this fork, and nothing among them
  selects, reverts or blocks a model or adds an event handler.
- Development and the tests use Pi 1.5.2: `@earendil-works/pi-ai` and
  `@earendil-works/pi-coding-agent` are pinned at exactly 1.5.2, from 1.5.0. That is the version
  upstream's lock resolves, and the version of jwiegley/pi that John's nix-config builds. In the
  lock, the eight `@earendil-works` packages move to 1.5.2, and `lovely-mermaid` 0.3.3 takes the
  place of `grok-mermaid` 0.2.3 as a dependency of pi-coding-agent; the lock still holds 124
  packages, and the two that declare an install script are unchanged.
- The peer ranges stay `>=1.5.0`, and the router still needs jwiegley/pi 1.5.0 or later. Pi 1.5.2
  from npm lacks the bounded session reads, as 1.5.0 does, so the router still refuses every request
  on upstream Pi.
- A version's base, in this file's first paragraph, is the latest upstream release merged into the
  fork's history. It read "the upstream release the fork started from".
- The package version is `1.4.0-jw.1`.

## [1.3.0-jw.3] - 2026-11-16

A model picked by hand always stays selected. On 2026-11-16 John decided that in every context,
work scope and the local-only pin included, a model he selects with `/model` or by cycling stays
selected and is sent as it is, and that the router routes only while the selection is
`smart-router/auto` or `smart-router/local`.

Upgrading from 1.3.0-jw.2: no roster change is needed. Three things behave differently:

- In a work session, a personal-account or OpenRouter model picked by hand now receives the
  conversation under that account, and under the pin a cloud model picked by hand receives it too.
  John accepted this with the decision.
- A session that starts pinned, by a pin carried into a fork or `/new`, at resume, or under
  `PI_SMART_ROUTER_LOCAL_ONLY`, is no longer switched to `smart-router/local`. On
  `smart-router/auto` its requests are refused until you choose `smart-router/local`; on a cloud
  model, that model is sent as it is.
- The router no longer registers `before_provider_request` and `cache_warming_decision` handlers.

### Changed

- The selection is never changed, reverted, blocked or locked by an event. `model_select` only
  shows or clears the pin's status item; `turn_start`, `session_before_compact` and
  `session_before_tree` only heal the registration and answer nothing; `input` refuses no prompt;
  `session_start` switches no restored selection.
- The router's policies are in the routes of its own two models. In work scope, outside the pin,
  `smart-router/local` refuses: "smart-router/local: this session is in work scope, where
  smart-router/local answers only while the session is pinned to local models. Nothing was sent.
  Run /smart-router local on to pin the session to local models, choose smart-router/auto or a work
  Codex model with /model, or run /smart-router scope personal." Under the latch the last way out
  is left off, and a scope that cannot be read is refused with the scope's own text. Until now
  that request was routed to a LAN model, and the work guard emptied it.
- Under the pin, `smart-router/auto`'s refusal ends "Choose smart-router/local with /model, or run
  /smart-router local off." It ended "Start the local model server and send the prompt again, or
  run /smart-router local off."
- `/smart-router local on` is the only place where the router selects a model. When
  `smart-router/local` cannot be selected, it says "The selection … could not be switched to
  smart-router/local and stays as it is. Choose smart-router/local with /model: the pin routes only
  the router's own two models, and a model picked by hand is sent as it is."
- `/smart-router scope work` no longer selects `smart-router/auto`. With a model picked by hand
  selected it adds "The selection stays …. A model picked by hand is sent as it is, in work scope
  too."; with `smart-router/local` selected it warns that its next requests are refused.
- `/smart-router local off` no longer selects `smart-router/auto` in work scope, and says the same
  of the selection it leaves. Its question there reads "It is in work scope, so smart-router/auto's
  next requests go to the work account."
- The pin's status item, `local models`, shows only while the pin covers the selection: either of
  the router's models, or a physical model inside the pin's policy.
- Status and local status begin their last line "The pin covers smart-router/auto and
  smart-router/local only", and list "a model picked by hand with /model, which is sent as it is"
  first among what can still send data off the machine.
- On a Pi without bounded session reads, both models refuse every request, and no selection is
  switched.
- The package version is `1.3.0-jw.3`.

### Removed

- The pin's guard and the work guard: the revert of a selection outside the policy, the switch and
  the abort at `turn_start`, the refused prompt, the cancelled compaction and tree summary, the
  emptied provider payload, the stopped cache warming, and the switch of a restored selection at
  session start.
- The lock: its state in each session's record, the one-second revert window, the status text
  `local models: locked`, the `Lock:` line of status and local status, and the notices "so … was
  not kept", "so it is locked", "so the session is no longer locked", "so the prompt was not sent",
  "so compaction was cancelled", "so the navigation with a summary was cancelled", "so the request
  was emptied and the run stopped", "so the run was stopped before anything was sent", "was
  switched to smart-router/local", "was switched to smart-router/auto", "the … guard failed (…), so
  it denied", and the commands' "could not be switched to smart-router/auto, so prompts are refused
  until you choose smart-router/auto or a work Codex model".
- The process slot's memory of the last valid roster's account bindings, which only the work guard
  read. It keeps the work directories.
- `src/guards.ts`; `src/selection.ts` holds what is left.

### Security

- The pin and work scope no longer hold the selection. They hold the requests routed through
  `smart-router/auto` and `smart-router/local`, and those still go only where each policy allows,
  or are refused with "Nothing was sent". A model picked by hand, and a model another extension
  selects, is outside both: its turns, compactions, summaries and warm requests go to it whole.
- No OpenRouter model answers a request routed through a work session's `smart-router/auto`. The
  sentence of 1.3.0-jw.2 that none answers a request "picked by hand" no longer holds.
- The README's "A model picked by hand" gives the behaviour by tested example.

## [1.3.0-jw.2] - 2026-11-12

Four intelligence levels on `smart-router/auto`, classified by Jev through Pi's model registry, and
a personal or work scope for every session. Version 1 rosters route personal sessions as before,
with the keyword classifier alone, apart from the removal of tags and the binding of a plan to its
message; they serve no work scope.

Upgrading from 1.3.0-jw.1: nothing is required. To route by level, write a version 2 roster (see the
README). On a work machine, write its version 2 work roster before setting
`PI_SMART_ROUTER_SCOPE=work`: a latched process with a version 1 roster, or with no roster loaded,
sends nothing unless pinned.

### Added

- Roster schema version 2: the four levels `low`, `medium`, `high` and `super` of each scope it
  serves, personal, work or both, each with a role and the description Jev reads; account bindings
  with a `scope`; the work scope's `directories`; and an optional `classifier` (model
  `openrouter/typesafe/jev-1.14`, `timeoutMs` 1000, `closeCall` 0.15, and caps on what Jev reads).
  Validation keeps work levels to work-bound Codex models and personal levels off work-bound
  accounts, requires a work or Positron label on a work binding and refuses one on a personal
  binding, and refuses a classifier model that an exclusion matches. The built-in `openai-codex-3/*`
  exclusion is lifted only in work scope, for a work level's work-bound model.
- Levels: a version 2 run on `smart-router/auto` goes to LOW, MEDIUM, HIGH or SUPER in the
  session's scope. A trailing tag (`#super`, `#high`, `#medium`, `#low`, or `#s`, `#h`, `#m`, `#l`)
  sets the level and always wins; otherwise Jev's answer, with a close call going to the higher
  level; otherwise the keyword classifier's signal (planning SUPER, complex HIGH, default MEDIUM,
  trivial LOW). An untagged run that names a risky operation goes to HIGH at least. Holds compare
  levels and are a preference. A run takes its level's first available candidate, so that a level
  returns to its first model, Codex on John's rosters, as soon as that model is available; a level
  that cannot take the run, or is too small for it, passes it to the next one up, with a notice.
- Jev: one classifier request per routed run, through `ctx.modelRegistry.findOfType` and
  `ctx.modelRegistry.classify` with `{ timeoutMs, maxRetries: 0 }`. An untagged run waits for the
  answer; a tagged run records it as an opinion and never waits. Jev reads the message and up to
  `context.messages` earlier messages (six by default), text only, redacted and then capped. A
  failure, timeout or malformed answer falls back to the keywords.
- Scope: personal or work per session, from the latch `PI_SMART_ROUTER_SCOPE=work`, then the
  session's `smart-router.scope` entry, then the roster's work directories, read on every read and
  recorded once as an entry, then personal. A fork or `/new` carries it; work to personal asks for
  confirmation, and the latch refuses it.
- The work guard: in work scope, outside the pin, the selection stays on `smart-router/auto` or a
  model of the work account, by routing's own account check, Multi-Pass's label included. It runs
  at every hook the pin's guard uses, switches back to `smart-router/auto` with notices in work
  scope's words, and locks a session that something keeps switching away.
- Records: a run that still holds a level when it settles leaves one `smart-router.level` session
  entry, with no prompt text and no digest, and `/smart-router was low|medium|high|super` appends a
  correction; nothing is sent again. The router can drop a level before its run settles, and a run
  can record a level that another message planned, so a record is a label to check against its
  session: see the README's "Records and training".
- `/smart-router scope [work|personal|status]` and `/smart-router was`.
- The footer's level item, under its own status key `smart-router-level`. History lines of a
  version 2 run gain its scope and level, and status shows the scope, each scope's levels and the
  classifier.
- Tests: units for tags, tiers, redaction, Jev's request and answer, version 2 validation, scope,
  the work guard, plan binding and records, and behaviour scenarios that run them in Pi 1.5's own
  runtime with a fake classifier registered through pi-ai's provider `classifiers` hook.

### Changed

- A trailing level tag is removed from every message before any model sees it, whatever the roster
  or the selection; where it cannot set its run's level, as under a version 1 roster, a notice says
  it has no effect. A message that is only a tag is not sent.
- A run's plan is bound to the message that made it, under version 1 too: a run takes only its own
  message's plan. The router matches a keyed digest of the message's text with the prompt the run
  starts with, or, for a prompt that Pi expanded or an extension rewrote, gives the run the plan of
  the one idle message since the latest prompt's run started; with two such messages, the run goes
  unplanned. The README lists where a plan can still bind wrongly.
- The guards serve two policies: the pin's first, then work scope's. Each lock records the policy
  that set it.
- `smart-router/auto` refuses a session in a scope the roster does not serve, as a work session is
  under a version 1 roster, and a session whose scope cannot be read.
- Under version 2, continuations and summaries with no model to stay on go to the scope's medium
  level, no fallback is declared, and the declared limits come from every level of both scopes.
- The process slot keeps the last valid roster's work directories and account bindings, for the
  scope and the work guard while a reload fails.
- The source scan also forbids `setImmediate` and `AbortSignal.timeout`.
- The package version is `1.3.0-jw.2`.

### Security

- The router opens no network connection of its own and sets no timer. When a version 2 roster has
  a classifier, it asks Pi's model registry for one classifier request per routed run on
  smart-router/auto, with a per-attempt timeout and no retries. It never does so under the pin, on
  smart-router/local, for a steer or follow-up, or without a classifier.
- The message and the earlier messages go through redaction before any cap, in both scopes.
  Redaction is pattern matching: it hides the shapes its tests pin, and other spellings of the same
  secret can stay. It looks for passwords in URLs, `Authorization` headers, JWTs, private-key
  blocks, keys with a vendor's prefix, values after secret names and flags, long mixed-case runs,
  and basic credentials in command lines and config files: curl's `-u`, `--user` and `-U` and
  `--proxy-user`, mysql's `-p`, netrc passwords, XML elements with a secret name, Python auth pairs
  and cookie values. Its time grows in proportion to the text. The README's "What redaction hides"
  gives a tested example of each kind, and lists known gaps and text that is hidden though it is no
  secret. Status lists the classifier among what can still send data off the machine.
- The router keeps no prompt text: it binds plans by HMAC-SHA-256 digests under a key each instance
  draws at random, and records hold neither text nor digest.
- No OpenRouter model answers the requests that go through a work session's route, routed or picked
  by hand, the default goal-x auditor's included; Jev's request is the one OpenRouter use in work
  scope. A `pi --fork` copies a scope that an entry set; pi-subagents children start without it,
  and extensions with models of their own are outside work scope (see "What work scope does not
  cover" in the README). `smart-router/auto` never routes a personal session to a work-bound
  account. In personal scope, outside the pin, a model picked by hand is sent as it is.
- Scope reads fail closed: an unreadable or malformed scope entry makes `smart-router/auto` refuse,
  the work guard holds the session as work scope, and a fork or `/new` from it starts in work scope.
  A work session under a version 1 roster is refused twice, when its request is prepared and by
  the check every pick passes.
- Work directories are compared as text on whole path segments; nothing is resolved or opened.

## [1.3.0-jw.1] - 2026-11-08

The first release of the fork: beettlle/pi-smart-router v1.3.0 (`f31b2304`), rewritten for the
virtual models of Pi 1.5 (jwiegley/pi 1.5.0). It keeps upstream's deterministic prompt classifier
and replaces everything else.

Upgrading from upstream: uninstall upstream's npm package first, since both register the provider
`smart-router`. Then write a roster, `<agentDir>/smart-router.json` (schema version 1, new in this
release; see the README). Upstream's configuration files, its `.pi-smart-router/` state
directories, its ONNX models and its SQLite database are not read, and can be deleted.

### Added

- `smart-router/auto` and `smart-router/local`, registered as Pi virtual models. The factory
  registers both first, synchronously, and never throws; until the router is built, and for good if
  building it fails, both refuse every request, and no handler is wired to a half-built router.
- The roster: one user-owned JSON file per host under Pi's agent directory, with ordered roles of
  exact `provider/id` refs, a routing table for default, trivial, complex and planning runs,
  one-hop fallbacks, account bindings and a local section. Validation is strict and fails closed.
- Account bindings for subscription providers: a Multi-Pass alias must carry the label Multi-Pass
  stores for it, read from Multi-Pass's own file; a native login carries an acknowledgement, shown
  as unverified. Labels with the word `work` or `positron` (a whole word, in any case) are refused
  everywhere.
- The local policy: the local role, its providers and its hosts, which must pass a built-in
  local-host rule (loopback, private, link-local and unique-local addresses, `.lan`, `.local` and
  `.home.arpa` names).
- The local-only pin: `/smart-router local on|off|status`, recorded as a session entry with the
  local policy in force, carried into forks and `/new`, enforced at resume, and pinning every
  session of a process when `PI_SMART_ROUTER_LOCAL_ONLY` is set at load. Its guards switch a
  disallowed selection back, stop runs before their requests are prepared, cancel compaction and
  summaries, empty provider payloads and stop cache warming, and lock the session against an
  extension that keeps switching away. The pin blocks no tools.
- `/smart-router [status]`, `history [n]` and `reload`.
- A `pi.routing.registry.v1` adapter, so that pi-cache-optimizer judges each session's requests by
  the physical model they reach.
- A process-wide owner registry, so that a nested session sharing the model runtime cannot take over
  its parent's routes, and a route left by an ended session heals itself or refuses.
- Declared limits recomputed from the roster at every session start.
- A `LICENSE` file with the MIT text; upstream declared MIT but shipped no license file.
- Tests: unit suites, a source scan, package checks, and a behaviour suite that runs the router in
  Pi 1.5's own runtime with faux providers, sandboxed (`npm run check:sandbox`, or the Nix build).

### Changed

- Routing classifies the text you typed: upstream's planning patterns, including its repo-hygiene
  and destructive-intent triggers, run on the text with file names and paths blanked out, and
  upstream's triage engine, kept verbatim, decides complex and trivial. The text is capped at its
  first 16 KiB and last 4 KiB.
- One decision per run, made when the prompt arrives and taken by the run's first request.
  Stickiness comes from the session's latest physical response: a run moves up the ladder at once
  and down only after `stickyIdleMinutes` (default 5) of idleness, and only when the conversation
  fits the lower role.
- Cooldowns (default 30 minutes) come from the session's own error responses, so autonomous runs
  fall back too. Content-filter refusals never cool a model or trigger a fallback, and local-role
  models are never cooled.
- Both models offer every thinking level; a role sends the session's level or a fixed one, and Pi
  clamps it to the routed model.
- Every failure refuses with a text that names the virtual model, says "Nothing was sent", gives the
  way out, and that Pi does not retry. Nothing falls back silently to a cloud model.
- The package: version `1.3.0-jw.1`, private, an ES module with `pi.extensions: ["./index.ts"]`, no
  runtime dependencies, optional peers `@earendil-works/pi-coding-agent` and `@earendil-works/pi-ai`
  `>=1.5.0`, shipping `index.ts`, `src/**/*.ts`, `README.md` and `LICENSE` only. It requires
  jwiegley/pi 1.5.0 or later, for bounded session reads.

### Removed

- The fake `smart-router/auto` provider with its own `streamSimple`, the delegation and failover
  state machine, and limit sync by re-registration. Pi's own agent loop, retries and compaction take
  their place.
- The model-scope shim, which ran `which pi`, searched the working directory's ancestors,
  `~/.pi/agent/npm` and `$HOMEBREW_PREFIX`, and imported a resolver it found there.
- The fleet built from `enabledModels` or every model with regex tiers, a second `ModelRuntime` and
  `ModelRegistry`, and `SettingsManager.create(cwd)`, which read the project's settings.
- All state and configuration under the working directory (`.pi-smart-router/` and two dozen files).
- Hugging Face, ONNX and HyDRA matching, with its unpinned download of about 90 MB into the working
  directory at extension load, and its native `onnxruntime` and `sharp`.
- SQLite (`better-sqlite3` and its write queue).
- Telemetry, dataset export, contributions, feedback and the `pi-smart-router` CLI.
- The LiteLLM price fetch, the price broker and its cache, staleness notices, peak-pricing clocks, the
  quota feed and virtual cost; `status` shows catalog prices instead.
- The hardware probe (`pmset`, PowerShell, `/sys`) and the LM Studio and Ollama probes; the roster's
  local section replaces them.
- The planning delegate, on by default, which made hidden frontier calls and injected a synthetic
  user message, and typed judgment, which made hidden calls to a local endpoint.
- The adaptive reasoning override and the conciseness hint; per-role `thinking` replaces them.
- Learned tiers: low intensity, P(success), isotonic calibration, expected cost, tier features,
  prewarming and workload heat.
- The session pinner with SAAR, sub-routing, `force_model_id` and cache break-even economics; derived
  stickiness replaces them.
- Loop escalation, deferred: a mid-run switch loses prompt caches and thinking signatures.
- Safe cloud defaults and every catch that routed to the cloud, headroom and zero-output escalation,
  Gemini replay, and the failover notice injected into assistant text.
- The Gemini tool-history guard, the Cursor quota logic and the unevicted cache markers.
- The commands `mode`, `pricing`, `export`, `feedback`, `plan`, `doctor`, `stats` and `unpin`, the
  fleet-mode entry, the status line and the pricing notice.
- Maintainer skills, the release and npm-deprecate workflows, the spine, review, stet and gitnexus
  agent tooling, the `spine-tasks/` directory, and the agent instructions that ran `npx` and `bunx`.
- The `dist` build, `bin`, `exports`, `main`, `allowScripts`, `minPiVersion`, and the dependencies
  `@huggingface/transformers`, `better-sqlite3`, `yaml` and `zod`.

### Security

- No network connection, child process, timer or file write; the source scan enforces an import
  allow-list and forbids dynamic code.
- Only two files are read, both under Pi's agent directory, which must be absolute: the roster and
  Multi-Pass's labels. Each is opened once and checked on that descriptor: a regular file, owned by
  the user, not group- or world-writable, read up to a size cap.
- The roster has no field for secrets; unknown and prototype keys are rejected.
- Built-in exclusions (`openai-codex-3/*`, `hermes/*`, `openrouter/openrouter/auto`,
  `smart-router/*`) no roster can remove, account bindings, refused labels and the local-host rule.
- The pin records its policy and its reads fail closed. Its guards on the agent loop (the switch
  before a request is prepared, the selection guard and the payload barrier) hold in any extension
  load order; cancelling compaction needs the router to load before an extension that compacts
  remotely, such as pi-openai-codex-compat.
- No whole-history session reads: only the fork's bounded readers.
- No install script runs: the repository's `.npmrc` sets `ignore-scripts`. The reviewed dev lock has
  two packages that declare one (`@google/genai` and `protobufjs`), and a package test pins that
  list.
- Tests run offline in an isolated root with a network and process tripwire, and the behaviour
  suite runs only in a sandbox.

[1.6.0-jw.1]: https://github.com/jwiegley/pi-smart-router/compare/v1.5.0-jw.2...v1.6.0-jw.1
[1.5.0-jw.2]: https://github.com/jwiegley/pi-smart-router/compare/v1.5.0-jw.1...v1.5.0-jw.2
[1.5.0-jw.1]: https://github.com/jwiegley/pi-smart-router/compare/v1.4.0-jw.6...v1.5.0-jw.1
[1.4.0-jw.6]: https://github.com/jwiegley/pi-smart-router/compare/v1.4.0-jw.5...v1.4.0-jw.6
[1.4.0-jw.3]: https://github.com/jwiegley/pi-smart-router/compare/v1.4.0-jw.2...v1.4.0-jw.3
[1.4.0-jw.2]: https://github.com/jwiegley/pi-smart-router/compare/v1.4.0-jw.1...v1.4.0-jw.2
[1.4.0-jw.1]: https://github.com/jwiegley/pi-smart-router/compare/v1.3.0-jw.3...v1.4.0-jw.1
[1.3.0-jw.3]: https://github.com/jwiegley/pi-smart-router/compare/v1.3.0-jw.2...v1.3.0-jw.3
[1.3.0-jw.2]: https://github.com/jwiegley/pi-smart-router/compare/v1.3.0-jw.1...v1.3.0-jw.2
[1.3.0-jw.1]: https://github.com/jwiegley/pi-smart-router/compare/f31b2304...v1.3.0-jw.1

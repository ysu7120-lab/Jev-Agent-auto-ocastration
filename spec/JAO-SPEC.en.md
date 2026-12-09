# JAO Standard v0.4 — Jev Agent Auto-Orchestration (English summary)

The normative text is the Korean [JAO-SPEC.md](JAO-SPEC.md); this is a faithful condensed version. The JSON files beside it (`intents.*.json`, `routing-policy.default.json`, `vectors.json`) are language-neutral and normative.

## 0. Purpose

Classify every request with Jev (TypeSafe's System One decision model: typed, calibrated answers in 70–500 ms, $0.042 per million input tokens) and decide **where** it runs, **who** takes it, on **which model tier** and at **what effort**, so that

1. the most expensive model is not used for everything (token saving), and
2. heavy reading and topic changes leave the main conversation (context protection); subagents hand back a summary only.

The standard is harness-independent; `plugins/jao-orchestrator/` is the Claude Code reference implementation.

## 1. Terms

| Term | Meaning |
|---|---|
| main session | The loop the user talks to. Its model changes only downwards on light turns (§5 10a–10b, §7); never with `main.routeModel` off. |
| kind | The nature of the work, 8 classes (§3). Not the topic. |
| depth | How much step-by-step reasoning is needed, 0–3. |
| placement | `inline` (main handles it) · `delegate` (subagent, wait) · `background` (background subagent) · `session` (recommend a new session). |
| role | `scout` · `worker` · `expert` · `writer`. |
| tier | `fast` (haiku) · `balanced` (sonnet) · `deep` (opus) · `apex` (fable, off by default). |
| effort | `low` · `medium` · `high` · `xhigh`. |
| handback | What a subagent returns: at most 15 lines, paths rather than content. |

## 2. Flow

prompt → **[1] classify** (one Jev call, six parallel questions) → **[2] decide** (policy §5) → **[3] apply** (hidden hint to the model, main effort, model/effort on Agent calls) → **[4] handback** (≤ 15 lines). Every failure is fail-open: the request is left untouched. The router never blocks a turn.

## 3. Classification

State: `{ "request": "<prompt>", "recent": ["<previous request>", ...], "offer": "<the assistant's last proposal (optional)>" }` — `recent` is the user's last 4 requests, newest first, 160 chars each; without it the `continuity` question is not sent. `offer` (on by default via `approval.sendOffer`) is sent only when the prompt is a short approval (≤ `approval.maxChars`, starting with one of the question set's `approval_cues`): the tail of the assistant's last message, 300 chars, so the questions judge the approved work rather than the word "yes". A harness that knows the assistant's explicit question (the desktop app's end-of-turn ask and button labels) sends that in preference. Everything every question must see goes in **state**, and instructions refer to `state.request` / `state.recent` by name.

**Self-consistency**: Jev is sampled, not deterministic — a request near the 0.5 floor can decide one turn and fail open the next. An implementation may send the same request k times (3 recommended) in parallel and average the `probabilities`, scores and nouls into A: the kind is the argmax of the mean distribution and `kindConf` is recomputed from it as Jev defines it, (p_max − 1/8)/(1 − 1/8), so 0.5 means a top probability of 0.5625. A single sample is used as it is. Plugin option `classifySamples` (default 3, about $0.0003 a turn).

| id | type | asks | answer |
|---|---|---|---|
| `kind` | choice (8) | the nature of the work | `choice`, `confidence`, `probabilities` |
| `depth` | score (4 levels) | reasoning needed | `score` 0–3, `confidence` |
| `heavy` | noul | must read many files/documents | probability |
| `risky` | noul | hard-to-reverse real change | probability |
| `prose` | noul | deliverable is writing, not code | probability |
| `continuity` | noul | same topic as the recent requests | probability (only with `recent`) |

Kinds: `chat` (small talk) · `lookup` (one fact, or one value found inside a file or folder without changing or judging anything) · `edit` (local change to something that exists) · `build` (create a defined deliverable) · `analyze` (reason to a judgment) · `research` (broad reading across sources) · `plan` (decide direction) · `operate` (carry something out).

Writing rule: describe options by the work to be done, never by topic; state the tie-break ("the nature that accounts for most of the work") in the instructions; give language-specific cue phrases as examples.


## 4. Roster

| role | does | default tier / effort | tools |
|---|---|---|---|
| `scout` | read-only exploration, research, lookup; returns a compressed brief | fast / low | read, search, web, MCP connectors (no file writes or outbound sends) |
| `worker` | well-specified implementation and edits; returns change summary + verification | balanced / medium | all |
| `expert` | root-cause analysis, review, comparison, data analysis; returns evidence + conclusion; saves any artifact (table, chart, figures file) as a new file and returns the path | deep / high | read, search, run, write new files, MCP connectors (no changes to existing files, no outbound sends) |
| `writer` | documents, reports, email, translation (Korean-first); saves the draft and returns the path | balanced / medium | read, write, MCP document tools (no shell, no outbound sends) |

The four roles are defaults: the policy's `roles` map defines the set, and a domain pack adds roles there and points to them from `kinds.<k>.role` / `roleWhen`. Step 4 tries `roleWhen` in the order prose → heavy → deep → offTopic and applies only the first that is true; a role missing from `roles` yields role = null, agent = null, and a delegate/background placement drops to inline (nobody to delegate to means no delegation, never a substitute role). The hook treats every agent named in `roles` as roster. Roster agents inherit MCP connector tools; read-only is kept by denying file tools plus a prompt rule against outbound sends. `expert` never changes an existing file (Edit denied) but may write analysis artifacts as new files; there is no fifth analyst role.

The decision's model/effort override the role defaults at call time.

## 5. Policy (decision procedure)

Input: answers `A`, current `C = { mainEffort, mainModel, prevMainModel }`, policy `P`. Output: decision `D` or **none**.

```
1  no kind, or A.kindConf < P.thresholds.minKindConfidence (0.5) → none (fail-open)
2  flags: heavy = A.heavy ≥ 0.7 ; risky = A.risky ≥ 0.7 ; prose = A.prose ≥ 0.7
          offTopic = A.continuity present and < 0.3 ; deep = A.depth ≥ 2.5 ; shallow = A.depth ≤ 0.5
3  base = P.kinds[kind]; placement/tier/role from base
   effort = A.depthConf ≥ 0.5 ? effortByScore[floor(A.depth + 0.5)] : base.effort
3a (P.modifiers.delegate.baseRequiresHeavy — default true; skipped when false) placement ∈ {delegate, background} and !heavy → placement = inline;
     delegation that a flag triggers in steps 5-6 is unchanged. The gain of delegating is tool traffic kept out of the main context, so delegate only when the request must read a lot
4  first true of prose → heavy → deep → offTopic that base.roleWhen names → role (legacy proseRole = roleWhen.prose)
5  any flag in base.delegateWhen → placement = delegate
6  offTopic: kind ∈ substantialKinds and !shallow → placement = session (role kept as fallback)
             kind ∈ lightKinds → placement = delegate
7  deep → tier one step up (capped at deep unless apexEnabled); shallow → one step down (floor fast)
8  risky → tier = max(tier, deep); effort = max(effort, high); placement = inline; confirm = true
9  base.neverDelegate → placement = inline
9a placement ∈ {delegate, background}, P.roles[role].tierAtLeastMain, and C.mainModel names one of P.tiers' aliases:
     main tier ≥ top tier (apex if apexEnabled, else deep) → placement = whenMainIsTop.placement (inline),
                                                             effort = max(effort, whenMainIsTop.effort (xhigh)), mainIsTop = true
     otherwise → tier = max(tier, main tier)
     unknown main model → the rule does not apply (fail-open). Step 3's effort rule is unchanged.
   inline → role = null
10 main effort: inline/session → target = effort, gate = A.depthConf
                delegate/background → target = P.main.delegateEffort (medium), gate = A.kindConf
                raise needs gate ≥ 0.3, lower needs gate ≥ 0.6; equal → no change; non-level current → no change
10a main model (only when P.main.routeModel — default on):
                placement ≠ inline or advisory → no change
                main tier = tierOfModel(C.mainModel); decided tier = tier
                main tier unknown: modelSwitchGuard false → model = P.tiers[tier]; true → no change (fail-open)
                decided tier = main tier → no change
                P.main.modelSwitchGuard (default true): decided tier above main → no change (raising is 9a expert's job);
                                                                decided tier ≥ deep (a hard turn) → no change
10b main model of an UNDECIDED turn (only when P.main.routeModel and P.main.stickyModel — default on):
                a turn steps 1-9 could not decide normally falls back to the main's model; when the previous turn had switched down (10a) that return rewrites the main model's whole cache; many of those returns are on turns the lower model could handle
                base tier = tierOfModel(C.mainModel), previous tier = tierOfModel(C.prevMainModel); either unknown → no change
                previous tier ≥ base tier → no change (nothing was switched down)
                A.depth unknown → no change (fail-open)
                A.depth ≥ P.main.stickyMaxDepth (1.0) → no change (a possibly hard question is answered by the model the user chose)
                kept tier = max(previous tier, P.main.stickyFloorTier (balanced)); kept tier ≥ base tier → no change
                otherwise → model = P.tiers[kept tier]
                C.prevMainModel is the model the previous turn actually ran on (after 10a/10b); an implementation keeps it as session state that survives a new process per turn (`-p --resume`) — the plugin keeps it in `$.state` as `prevMainModel` with `lasts: transcript`.
                otherwise → model = P.tiers[tier]
11 subagent: model = P.tiers[tier], effort, agent = P.roles[role].agent
```

`floor(x + 0.5)`, not `round`: languages disagree on .5. A classifier without confidence (a harness's built-in one) yields an **advisory** decision: suggest and raise only, never lower or enforce.

Default matrix:

| kind | placement | delegates when | role | tier | effort |
|---|---|---|---|---|---|
| chat | inline | — | — | fast | low |
| lookup | inline | heavy, offTopic | scout | fast | low |
| edit | inline | heavy, offTopic, deep | worker (writer if prose) | balanced | low |
| build | **delegate** | when heavy (§5 3a, default); else inline | worker (writer if prose) | balanced | medium |
| analyze | inline | heavy, offTopic | expert | deep (≥ main; main already top → inline at xhigh) | high |
| research | **background** | when heavy (§5 3a, default); else inline | scout | fast | low |
| plan | inline | — (offTopic → session) | — | deep | xhigh |
| operate | inline | never | — | balanced | medium (risky → deep/high + confirm) |

An implementation is "JAO policy conformant" when it passes every case in `vectors.json`.

## 6. Placement protocol

**6.1 Hint (L1).** A hidden context block beside the prompt: a first line of labels and numbers only (`[JAO] kind=build(0.98) depth=2.0 heavy=0.29 risky=0.45 prose=0.10 continuity=0.91`), the placement with agent/model/effort, and guidance. Inline decisions get no hint unless `confirm`. Hints are recommendations; the model may decline with a one-line reason.

**6.2 Brief (main → subagent).** Goal (one sentence) · context (only the facts needed; files as paths) · completion criteria · return format (≤ 15 lines: result / changes or evidence / verification / open items). Never the whole conversation.

**6.5 Coexistence.** §5 11 and §6.2–6.3 apply to the roster (`P.roles`) only. An implementation never changes the model or effort of an agent defined by the person, the project, another plugin or another harness, and never rewrites a tool call's input (a reviewer that saw the original may refuse the call). An agent that defines its own output format is briefed without the return format and its result is relayed as is; general-purpose agents with no format of their own keep §6.2–6.3.

**6.6 Turns nobody asked for.** A delivery that is not a person's request (a background task's notification, a subagent's report, an observer's report) is not classified. When it starts a turn, that turn continues the model the previous turn ran on, if that is below the main model and `main.routeModel` is on.

**6.3 Handback (subagent → main).** ≤ 15 lines, paths over content; the main model rewrites it in its own words and never pastes the subagent's reasoning into the main context. Option `P.handback.relayVerbatim` (off by default): a handback within the cap that is fit for the user as is is relayed verbatim under a one-line lead-in, saving main output tokens; the hint's guidance changes accordingly.

**6.4 `session`.** With a session tool (desktop app): offer a new session. Without: suggest a new terminal or `/clear` in one line and ask. If the user stays, delegate to the fallback role.

## 7. Main-session protection rules

1. Switch the main model only downwards and only with the guard: easy and ordinary inline turns go to a lower tier (§5 10a), raising and deep turns are blocked by `main.modelSwitchGuard`, undecided turns keep the previous lower model (§5 10b); a return to the main model rewrites its cache, so the switch pays off in light sessions; `routeModel=false` leaves the model alone and adjusts effort only. 2. Reading happens outside (scout/expert). 3. Topic change → separate (session for substantial work, subagent for light work). 4. Risky execution stays in main, with confirmation, never auto-delegated. 5. Handback ≤ 15 lines.

## 8. Conformance levels

| level | name | requires |
|---|---|---|
| L0 | manual | the skill only; the model follows §4/§6 itself |
| L1 | hint | Jev classification + §5 decision + §6.1 hint + decision log |
| L2 | enforce | L1 + main effort + model/effort on Agent calls + roster agent definitions |
| L3 | auto-delegate | L2 + the harness spawns the subagent itself and injects the handback (reserved; out of v0.1 scope) |

The reference implementation is **L2**.

## 9. Harness mapping (Claude Code)

`prompt.submit` (classify via `$.http.fetch`, `recent` via `$.session.messages()`, hint via `context`) · `turn.step` (`effort`) · the hint (`model`, `effort` for the main model to write on the Agent call) · `agent.spawn` (`model`, roster agents only; a tool call's input is never rewritten) · plugin `agents/*.md` (roster) · `skills/jao/SKILL.md` (protocol) · `$.ui.status`/`$.ui.log`/`/jao`. No key → `$.model.classify` for kind only (advisory).

Porting elsewhere needs: a pre-submit hook, a way to attach hidden instructions, model/effort on subagent creation, and optionally per-turn effort.

## 10. Compatibility

Question ids, kind names and placement names change only with a MAJOR bump; thresholds and wording with a MINOR.

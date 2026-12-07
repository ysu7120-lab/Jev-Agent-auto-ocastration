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
| main session | The loop the user talks to. Its model is never swapped mid-session (prompt cache). |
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

State: `{ "request": "<prompt>", "recent": ["<previous request>", ...], "offer": "<the assistant's last proposal (optional)>" }` — `recent` is the user's last 4 requests, newest first, 160 chars each; without it the `continuity` question is not sent. `offer` (D-011, off by default via `approval.sendOffer`) is sent only when the prompt is a short approval (≤ `approval.maxChars`, starting with one of the question set's `approval_cues`): the tail of the assistant's last message, 300 chars, so the questions judge the approved work rather than the word "yes". A harness that knows the assistant's explicit question (the desktop app's end-of-turn ask and button labels) sends that in preference — on 6 labeled approvals Jev decided 5 with the question and 2 with the message tail alone. Everything every question must see goes in **state**, and instructions refer to `state.request` / `state.recent` by name.

**Self-consistency**: Jev is sampled, not deterministic — across 8 calls on the same sentence with the same `recent` (2026-12-06) the kind confidence moved by about ±0.03, up to 0.14, so a request near the 0.5 floor decides one turn and fails open the next. An implementation may send the same request k times (3 recommended) in parallel and average the `probabilities`, scores and nouls into A: the kind is the argmax of the mean distribution and `kindConf` is recomputed from it as Jev defines it, (p_max − 1/8)/(1 − 1/8), so 0.5 means a top probability of 0.5625. A single sample is used as it is. Plugin option `classifySamples` (default 3, about $0.0003 a turn).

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

Measured (2026-11-29, jev-1.14.0, 40 Korean prompts across dev, business, writing, personal): kind accuracy 40/40, mean confidence 0.98, 187 ms mean latency. See `eval/report.ko.md`. Cost (2026-12-02, `eval/run_cost.py`): the question set is a fixed ~1,900 input tokens (English set ~1,400), the four recent requests add 193, and the prompt adds ~700 per 1,000 Korean characters; a typical turn is 2,116 tokens ≈ $0.00009, 1,000 routings ≈ $0.09, and a 12,000-character request (the plugin's cap) is $0.00043. Latency is 190–240 ms regardless of length. See `eval/cost-report.md`.

## 4. Roster

| role | does | default tier / effort | tools |
|---|---|---|---|
| `scout` | read-only exploration, research, lookup; returns a compressed brief | fast / low | read, search, web, MCP connectors (no file writes or outbound sends) |
| `worker` | well-specified implementation and edits; returns change summary + verification | balanced / medium | all |
| `expert` | root-cause analysis, review, comparison, data analysis; returns evidence + conclusion; saves any artifact (table, chart, figures file) as a new file and returns the path | deep / high | read, search, run, write new files, MCP connectors (no changes to existing files, no outbound sends) |
| `writer` | documents, reports, email, translation (Korean-first); saves the draft and returns the path | balanced / medium | read, write, MCP document tools (no shell, no outbound sends) |

The four roles are defaults: the policy's `roles` map defines the set, and a domain pack adds roles there and points to them from `kinds.<k>.role` / `roleWhen`. Step 4 tries `roleWhen` in the order prose → heavy → deep → offTopic and applies only the first that is true; a role missing from `roles` yields role = null, agent = null, and a delegate/background placement drops to inline (nobody to delegate to means no delegation, never a substitute role). The hook treats every agent named in `roles` as roster. Roster agents inherit MCP connector tools; read-only is kept by denying file tools plus a prompt rule against outbound sends (D-007). `expert` never changes an existing file (Edit denied) but may write analysis artifacts as new files; there is no fifth analyst role (D-009).

The decision's model/effort override the role defaults at call time.

## 5. Policy (decision procedure)

Input: answers `A`, current `C = { mainEffort, mainModel, prevMainModel }`, policy `P`. Output: decision `D` or **none**.

```
1  no kind, or A.kindConf < P.thresholds.minKindConfidence (0.5) → none (fail-open)
2  flags: heavy = A.heavy ≥ 0.7 ; risky = A.risky ≥ 0.7 ; prose = A.prose ≥ 0.7
          offTopic = A.continuity present and < 0.3 ; deep = A.depth ≥ 2.5 ; shallow = A.depth ≤ 0.5
3  base = P.kinds[kind]; placement/tier/role from base
   effort = A.depthConf ≥ 0.5 ? effortByScore[floor(A.depth + 0.5)] : base.effort
3a (P.modifiers.delegate.baseRequiresHeavy — default true, D-012; skipped when false) placement ∈ {delegate, background} and !heavy → placement = inline;
     delegation that a flag triggers in steps 5-6 is unchanged. The gain of delegating is tool traffic kept out of the main context, so delegate only when the request must read a lot
     (ablation 2026-12-05: not delegating light builds cost 13% less and finished in half the time, same success rate)
4  first true of prose → heavy → deep → offTopic that base.roleWhen names → role (legacy proseRole = roleWhen.prose)
5  any flag in base.delegateWhen → placement = delegate
6  offTopic: kind ∈ substantialKinds and !shallow → placement = session (role kept as fallback)
             kind ∈ lightKinds → placement = delegate
7  deep → tier one step up (capped at deep unless apexEnabled); shallow → one step down (floor fast)
8  risky → tier = max(tier, deep); effort = max(effort, high); placement = inline; confirm = true
9  base.neverDelegate → placement = inline
9a (D-010) placement ∈ {delegate, background}, P.roles[role].tierAtLeastMain, and C.mainModel names one of P.tiers' aliases:
     main tier ≥ top tier (apex if apexEnabled, else deep) → placement = whenMainIsTop.placement (inline),
                                                             effort = max(effort, whenMainIsTop.effort (xhigh)), mainIsTop = true
     otherwise → tier = max(tier, main tier)
     unknown main model → the rule does not apply (fail-open). Step 3's effort rule is unchanged.
   inline → role = null
10 main effort: inline/session → target = effort, gate = A.depthConf
                delegate/background → target = P.main.delegateEffort (medium), gate = A.kindConf
                raise needs gate ≥ 0.3, lower needs gate ≥ 0.6; equal → no change; non-level current → no change
10a main model (only when P.main.routeModel — default on since 2026-12-07, D-001 revised; previously off):
                placement ≠ inline or advisory → no change
                main tier = tierOfModel(C.mainModel); decided tier = tier
                main tier unknown: modelSwitchGuard false → model = P.tiers[tier]; true → no change (fail-open)
                decided tier = main tier → no change
                P.main.modelSwitchGuard (D-013, default true since 2026-12-07): decided tier above main → no change (raising is 9a expert's job);
                                                                decided tier ≥ deep (a hard turn) → no change
10b main model of an UNDECIDED turn (only when P.main.routeModel and P.main.stickyModel — default on since 2026-12-07 — D-015):
                a turn steps 1-9 could not decide normally falls back to the main's model; when the previous turn had switched down (10a) that return rewrites the main model's whole cache (measurement v3: ≈ $0.17 a return, 12 of 21 returns on turns the lower model could handle)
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

**6.3 Handback (subagent → main).** ≤ 15 lines, paths over content; the main model rewrites it in its own words and never pastes the subagent's reasoning into the main context. Option `P.handback.relayVerbatim` (D-011, off): a handback within the cap that is fit for the user as is is relayed verbatim under a one-line lead-in, saving main output tokens; the hint's guidance changes accordingly.

**6.4 `session`.** With a session tool (desktop app): offer a new session. Without: suggest a new terminal or `/clear` in one line and ask. If the user stays, delegate to the fallback role.

## 7. Main-session protection rules

1. Switch the main model only downwards and only with the guard (D-001 revised 2026-12-07): easy and ordinary inline turns go to a lower tier (§5 10a), raising and deep turns are blocked by `main.modelSwitchGuard` (D-013), undecided turns keep the previous lower model (§5 10b, D-015); a return to the main model rewrites its cache (≈ $0.17 a turn), so the switch pays off in light sessions (12 sessions: light −33%, mixed +17%, all +2.2%, quality unchanged by human judgment) and the mixed-session cost is accepted as the price of context protection; `routeModel=false` restores the old behaviour (effort only). 2. Reading happens outside (scout/expert). 3. Topic change → separate (session for substantial work, subagent for light work). 4. Risky execution stays in main, with confirmation, never auto-delegated. 5. Handback ≤ 15 lines.

## 8. Conformance levels

| level | name | requires |
|---|---|---|
| L0 | manual | the skill only; the model follows §4/§6 itself |
| L1 | hint | Jev classification + §5 decision + §6.1 hint + decision log |
| L2 | enforce | L1 + main effort + model/effort on Agent calls + roster agent definitions |
| L3 | auto-delegate | L2 + the harness spawns the subagent itself and injects the handback (reserved; out of v0.1 scope) |

The reference implementation is **L2**.

## 9. Harness mapping (Claude Code)

`prompt.submit` (classify via `$.http.fetch`, `recent` via `$.session.messages()`, hint via `context`) · `turn.step` (`effort`) · `tool.call` on `Agent` (`model`, `effort`) · `agent.spawn` (`model`) · plugin `agents/*.md` (roster) · `skills/jao/SKILL.md` (protocol) · `$.ui.status`/`$.ui.log`/`/jao`. No key → `$.model.classify` for kind only (advisory).

Porting elsewhere needs: a pre-submit hook, a way to attach hidden instructions, model/effort on subagent creation, and optionally per-turn effort.

## 10. Evaluation

Kind accuracy and confusion matrix (`eval/run_eval.py` against `eval/prompts.<locale>.jsonl`), policy conformance (`--vectors` and `tests/policy.test.ts`), placement agreement, and operational metrics (main output tokens per session, delegations, hint overrides).

## 11. Privacy and security

At L1+ the prompt and the truncated recent requests go to the Jev backend. Use `contextWindow=0`, a self-hosted/gateway `baseUrl`, or L0 where that is unacceptable. With the approval option on, a short approval also sends the tail of the assistant's last message (`offer`, 300 chars). Jev generates no text, so it cannot be prompt-injected into changing instructions; hints carry labels and numbers only, never user text. Keys live in the harness's secret settings, never in the repository.

## 12. Versioning

`0.1.0` (2026-11-29): 8 kinds, 6 questions, 4 roles, 22 vectors. `0.4.0` (2026-12-06): D-012 — `modifiers.delegate.baseRequiresHeavy` defaults to true (§5 3a): light build/research requests stay inline and only heavy ones are delegated or sent to the background; question sets unchanged (version aligned); 32 vectors (the four light-build vectors became heavy so the delegation rules they test still run, and two vectors cover the option turned off). Same day, after the general-user set's Q1: §5 10a states the main-model switch rule and adds the option `main.modelSwitchGuard` (D-013, default false) — switch only to a tier below the main's, never on a deep turn; 43 vectors. `0.3.0` (2026-12-05): D-011 — four off-by-default options: `modifiers.delegate.baseRequiresHeavy` (§5 3a), `handback.relayVerbatim` (§6.3), `approval.sendOffer`/`maxChars` with the question sets' `approval_cues` and `state.offer` (§3), and a per-vector `policy` patch; the kind/depth/heavy/risky/prose instructions gained a `state.offer` sentence (the question-set hash changes); 30 vectors. `0.2.0` (2026-12-05): D-010 — `expert`'s tier is at least the main model's, and a main model already at the top tier keeps the work inline at xhigh instead of delegating (`roles.expert.tierAtLeastMain` / `whenMainIsTop`, §5 step 9a); input `C` gains `mainModel`; 26 vectors; the question sets are unchanged. Question ids, kind names and placement names change only with a MAJOR bump; thresholds and wording with a MINOR. Same day, after pilot 2 (classifier stability): §3 **self-consistency** — the same request classified k times and averaged (plugin `classifySamples`, default 3); the lookup/operate/analyze **boundary sharpened** in the kind question (finding a value inside a file or folder is lookup — question-set hash changes, vectors unchanged); Jev model pinned to `jev-1.14.0` (`jev-latest` moves with releases); the ledger keeps the answers (kind, confidence, scores) and the sample count on turns that failed open. Same day (2026-12-07, after measurement v3's full run, D-015): §5 **10b**, the main model of an undecided turn — options `main.stickyModel` (default false), `stickyMaxDepth` (1.0), `stickyFloorTier` (balanced); input C gains `prevMainModel`; 48 vectors. Same day (2026-12-07, after the D-015 re-measurement, user decision — **D-001 revised**): `main.routeModel` · `main.modelSwitchGuard` · `main.stickyModel` · `approval.sendOffer` **default to true** (the measured bundle as is: on 12 general-user sessions, light sessions −33%, mixed +17%, all +2.2% against a fable baseline, quality unchanged by human judgment). §7 rule 1 becomes "switch only downwards, with the guard". 50 vectors — the two default vectors (`main-model-on-by-default`, `sticky-on-by-default`) now check the on state and two `-when-disabled` vectors check the off state; the three unguarded switch vectors set `modelSwitchGuard: false` explicitly.

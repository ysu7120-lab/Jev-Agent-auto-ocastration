# jao-orchestrator

Claude Code mod that routes every request by **intent**, not by model name: it asks TypeSafe's Jev decision model six questions about the prompt (kind of work, reasoning depth, reading load, risk, prose vs code, topic continuity) and decides **where the work runs** (main loop, a roster subagent, a background subagent, or a new session), **on which model tier** and **at what effort**. It is the reference implementation of the [JAO standard](../../spec/JAO-SPEC.md) at conformance level L2, Korean-first with an English question set.

**Why:** subscription users tend to run one top model for everything and run out of tokens, while off-topic questions and heavy reading dilute the main conversation. JAO keeps the main model on the conversation, sends heavy and off-topic work to cheaper subagents, caps what comes back to 15 lines, and moves the main model down only on light turns (never on a deep turn, never upwards; `routeMainModel: false` keeps it fixed).

## What it does

| Hook | Effect | Switch |
|---|---|---|
| `prompt.submit` | Classifies the prompt with Jev and attaches a hidden `[JAO]` hint telling the model to delegate, to confirm a risky action, or to suggest a new session | `injectHints` |
| `turn.step` | Sets the main loop's effort for the turn (down on light or delegation turns, up on deep ones; asymmetric confidence bars) | `routeMainEffort` |
| `tool.call` (Agent) | Reads a call to a `jao-orchestrator:*` roster agent and remembers the decision's model for its spawn. The call's input is never rewritten: auto mode refuses a call whose input a hook changed | `routeSubagents` |
| `agent.spawn` | Sets that roster agent's model (an alias or a full id). Any other agent — built-in, your own, another plugin's — keeps its own model and effort (D-016) | `routeSubagents`, `enforceRoster` |
| `ui.render` (AbovePrompt, ToolUse) | A band above the prompt with the last decision in plain words (numbers and hide buttons), and a note under each Agent call's row saying what the router did to it | `showBand` |
| `/jao` | `status` · `on` · `off` · `last` · `stats` · `band` | — |

**Modes** (`mode`): `active` applies decisions; `shadow` classifies, logs and records every decision but changes nothing, so you can measure the router before trusting it; `off` does nothing. **Decision log** (`recordStats`): one JSONL line per classification under `<config root>/jao/stats.jsonl` with the question-set hash, policy version, prompt hash and length (never the text), the answers (kept also on turns that failed open under the confidence floor, so near-misses are visible), the decision, the sample count and whether a hint was attached; `/jao stats` summarises it. **Safeguards**: after `breakerLimit` consecutive classifier failures the router stops calling it for the session (`/jao on` resets); at most `maxSubagentRoutesPerTurn` non-roster Agent calls are reclassified per turn; a resumed agent keeps its model; the main model is never swapped.

Ships four roster agents (`scout` haiku/low, `worker` sonnet/medium, `expert` opus/high, `writer` sonnet/medium for Korean writing) and the `jao-protocol` skill, which teaches the main model the delegation brief and hand-back protocol. The four roles are defaults: the policy's `roles` map defines the set (`roleWhen` picks a role by condition). Roster agents inherit MCP connector tools; `scout` may not write files, `expert` may create new files (analysis artifacts) but never change existing ones, `writer` has no shell, and all are told never to send, post or order through a connector (D-007, D-009).

Everything fails open: a classifier error, a timeout or low confidence leaves the request untouched. The router never blocks a turn.

## Install

From a terminal session of Claude Code:

```
/plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-ocastration
```

From a shell:

```
claude plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-ocastration
```

In the desktop app: click **+** next to the prompt box → **Plugins** → **Add marketplace** with `ysu7120-lab/Jev-Agent-auto-ocastration` → **Add plugin**.

For development, run from the folder: `claude --plugin-dir plugins/jao-orchestrator`, or put the absolute path in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` for the desktop app. Needs Claude Code 2.1.330 or later (function hooks with `tool.call` rewrites of the Agent tool's `effort`).

## Configure

Options live under `pluginConfigs.<plugin id>.options` in `~/.claude/settings.json`; the plugin id is `jao-orchestrator@jao` when installed from this marketplace, `jao-orchestrator` with `--plugin-dir`. The TypeSafe key is the only thing you must set, either as `typesafeApiKey` here or as the `TYPESAFE_API_KEY` environment variable; without it the engine's built-in classifier is used and the router only suggests and raises, never lowers or enforces.

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "options": {
        "typesafeApiKey": "<your key from console.typesafe.ai>",
        "locale": "ko",
        "contextWindow": 4
      }
    }
  }
}
```

| Option | Default | Meaning |
|---|---|---|
| `typesafeApiKey` | — | Key for api.typesafe.ai (sensitive); empty falls back to the `TYPESAFE_API_KEY` environment variable |
| `provider` | `auto` | `auto` · `typesafe` · `builtin` |
| `typesafeBaseUrl` / `typesafeModel` | api.typesafe.ai / `jev-1.14.0` | A Jev-compatible endpoint and the model id, pinned to the release the thresholds were tuned on (`jev-latest` moves with TypeSafe releases) |
| `classifySamples` | `3` | Jev calls per classification, in parallel, averaged (spec §3.1). Jev is sampled: the same sentence moved ±0.03 in kind confidence across 8 identical calls (2026-12-06), enough to flip a request near the 0.5 floor; 3 samples narrow that by √3 at ≈ $0.0003 a turn. `1` = a single call |
| `mode` | `active` | `active` · `shadow` (classify and record only) · `off` |
| `recordStats` | `false` | Append a decision log (labels, numbers, hashes only) to `ledgerPath` or `<config root>/jao/stats.jsonl` |
| `ledgerPath` | — | Log file override |
| `breakerLimit` | `3` | Consecutive classifier failures before the router goes passthrough for the session |
| `locale` | `ko` | Question set and hint language (`ko` or `en`) |
| `fastModel` / `balancedModel` / `deepModel` / `apexModel` | haiku / sonnet / opus / fable | Tier → model alias or id |
| `apexEnabled` | `false` | Let depth ≥ 2.5 reach the apex tier (may bill extra-usage credit on subscriptions) |
| `routeMainEffort` | `true` | Adjust the main loop's effort |
| `routeMainModel` | `true` | Change the main loop's model on inline turns — **on by default since 0.8.0** (D-001 revised; with the guard and sticky options light sessions cost −33% against a fable baseline and quality is unchanged by human judgment; `false` restores the old behaviour). Switching down costs the cheap model's context write and switching back costs the expensive model's, so the saving is largest in light sessions (cold start $0.19 → $0.003 per low-level task) |
| `routeMainModelGuard` | `true` | D-013: with `routeMainModel` on, switch only to a tier below the current one and never on a deep turn — a fable main keeps fable on analyze/plan instead of dropping to opus. Found on the general-user set 2026-12-06 (13/60 turns); the Q2 session conditions turn it on with `routeMainModel` |
| `stickyMainModel` | `true` | D-015: with `routeMainModel` on, an undecided turn keeps the previous turn's lower model (never below sonnet, only while depth < `stickyMaxDepth`) instead of returning to the main model. Measured 2026-12-07: each return rewrote the main's cache (+$0.17 a turn) and 12 of 21 returns needed nothing above the cheap model; re-measured on the 12 general-user sessions as `JAO-main-sticky` |
| `stickyMaxDepth` | `1.0` | Depth ceiling for `stickyMainModel` (easy turns median 0.75, hard 1.48 on the general-user set) |
| `routeSubagents` | `true` | Set the decision's model on roster agents when they spawn; other agents are left alone |
| `enforceRoster` | `true` | Override a model the main model chose for a roster agent (effort is written by the main model from the hint, not changed) |
| `injectHints` | `true` | Attach the hidden routing hint |
| `hintInline` | `false` | Also hint on inline turns |
| `relayHandback` | `false` | D-011: tell the main model to relay a compliant handback (≤ 15 lines, fit for the user) verbatim under a one-line lead-in instead of rewriting it |
| `delegateHeavyOnly` | `true` | D-012 (default on since 0.8.0): a kind's own delegate/background placement (build, research) holds only when the request is heavy; flag-driven delegation is unchanged. Ablation 2026-12-05: light build tasks −13% cost, 42s → 21s, same success. `false` restores the pre-0.8 behavior |
| `delegateEffort` | `medium` | D-011: the main loop's effort on delegate/background turns (`low` · `medium` · `high` · `xhigh`) |
| `approvalContext` | `true` | D-011: on a short approval ("네, 시작", "go ahead") send the tail of the assistant's last message as `state.offer`, so the classifier judges the approved work rather than the word "yes" |
| `contextWindow` | `4` | Previous user requests sent for topic continuity (0 disables, nothing but the prompt leaves) |
| `minKindConfidence` | `0.5` | Below this, the request is left alone. On 93 human-labeled real prompts under 0.5 (2026-12-05), `0.4` would decide 42 more turns with 83% routing identical to the true kind; `0.3` decides 67 more at 78% |
| `timeoutMs` | `1200` | Classification latency budget |
| `logDecisions` | `true` | Transcript lines and a status line per decision |
| `logStyle` | `plain` | `plain` writes a sentence anyone can read; `technical` writes the numbers line (the pre-0.4 format); `both` writes the sentence with the numbers under it |
| `showBand` | `true` | The band above the prompt and the note under Agent rows. Hide the band with its button or `/jao band` (persisted); `/jao band` shows it again |

## What you see

With the default `logStyle: plain`, each request gets one short line in the transcript: what kind of work JAO took it for and at what effort (or where it goes, when it leaves this conversation). The reasons stay in the band's `numbers` view. The band above the prompt reads a fuller sentence above the prompt, with `numbers` and `hide` buttons, and an Agent call's row carries a dim note about what the router did to it.

```
JAO 0.8.5 · 준비 · Jev(typesafe) · 한국어 · active
JAO · 만들기 → worker 위임 (sonnet/high) · 0.2s
JAO · 결정 적용: worker sonnet/high
```

(`locale: en` writes the same lines in English: `JAO · build → worker (sonnet/high) · 0.2s`.) Other examples: `JAO · 분석(추론 high) · 0.2s` for a turn that stays here; `JAO · 이번 턴 모델 haiku 로 조정` only when the main model changes (an effort change the line above already shows is not repeated); `JAO · 일반 질문 → 평소대로 처리`; in `shadow` mode a ` · 관찰만(적용 안 함)` suffix; with the built-in classifier ` · 내장 분류기, 권고만`.

`logStyle: technical` writes the numbers line instead, the format of 0.1 to 0.3, and `both` writes the sentence with the numbers under it:

```
[jao] JAO 0.8.5 ready · ko · typesafe (https://api.typesafe.ai/v1/systemone, jev-1.14.0 × 3 samples) · routing main effort, subagents, hints
[jao] kind=build(0.98) depth=2.0 heavy=0.82 risky=0.45 prose=0.10 continuity=0.91 → delegate worker (sonnet/high) · 190ms
[jao] main loop → effort medium (build, delegate)
[jao] jao-orchestrator:worker → sonnet/high (decision for this turn)
```

`/jao status` prints the backend, tiers, switches and the last decision; `/jao last` the last eight, each as a sentence and its numbers; `/jao band` hides or shows the band; `/jao off` pauses routing (persisted; the band then reads `JAO · off (/jao on)`).

## Privacy

With a key set, the prompt text and (with `contextWindow` > 0) the user's last few requests, each cut to 160 characters, are sent to the Jev backend for classification (`classifySamples` identical requests in parallel, averaged). Set `contextWindow` to 0 to send only the prompt, point `typesafeBaseUrl` at your own Jev-compatible gateway, or set `provider` to `builtin` to send nothing. Hints and logs carry only labels and numbers, never the user's text.

## Develop

```
python tools/sync_intents.py                 # regenerate hooks/generated.ts from spec/*.json
claude plugin validate plugins/jao-orchestrator
```

The repository carries only what the plugin needs to run (the `spec/` standard, the plugin, the docs). Tests, the measurement harness and raw results stay local.

[PolyForm Noncommercial 1.0.0](../../LICENSE): free for personal, research and noncommercial-organization use; **no commercial use** without a separate agreement with the copyright holder. Part of [Jev-Agent-auto-ocastration](../../README.md).

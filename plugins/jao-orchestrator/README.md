# jao-orchestrator

Claude Code mod that routes every request by **intent**, not by model name: it asks TypeSafe's Jev decision model six questions about the prompt (kind of work, reasoning depth, reading load, risk, prose vs code, topic continuity) and decides **where the work runs** (main loop, a roster subagent, a background subagent, or a new session), **on which model tier** and **at what effort**. It is the reference implementation of the [JAO standard](../../spec/JAO-SPEC.md) at conformance level L2, Korean-first with an English question set.

**Why:** subscription users tend to run one top model for everything and run out of tokens, while off-topic questions and heavy reading dilute the main conversation. JAO keeps the main model on the conversation, sends heavy and off-topic work to cheaper subagents, caps what comes back to 15 lines, and never swaps the main model mid-session (that would invalidate the prompt cache).

## What it does

| Hook | Effect | Switch |
|---|---|---|
| `prompt.submit` | Classifies the prompt with Jev and attaches a hidden `[JAO]` hint telling the model to delegate, to confirm a risky action, or to suggest a new session | `injectHints` |
| `turn.step` | Sets the main loop's effort for the turn (down on light or delegation turns, up on deep ones; asymmetric confidence bars) | `routeMainEffort` |
| `tool.call` (Agent) | Pins the decision's model and effort on `jao-orchestrator:*` roster agents; classifies any other subagent's task and fills in a missing model/effort | `routeSubagents`, `enforceRoster` |
| `agent.spawn` | Sets the model of spawns no Agent call made (workflow agents) | `routeSubagents` |
| `ui.render` (AbovePrompt, ToolUse) | A band above the prompt with the last decision in plain words (numbers and hide buttons), and a note under each Agent call's row saying what the router did to it | `showBand` |
| `/jao` | `status` · `on` · `off` · `last` · `stats` · `band` | — |

**Modes** (`mode`): `active` applies decisions; `shadow` classifies, logs and records every decision but changes nothing, so you can measure the router before trusting it; `off` does nothing. **Ledger** (`recordStats`): one JSONL line per classification under `<config root>/jao/stats.jsonl` with the question-set hash, policy version, prompt hash and length (never the text), the answers, the decision and whether a hint was attached; `/jao stats` summarises it. **Safeguards**: after `breakerLimit` consecutive classifier failures the router stops calling it for the session (`/jao on` resets); at most `maxSubagentRoutesPerTurn` non-roster Agent calls are reclassified per turn; a resumed agent keeps its model; the main model is never swapped.

Ships four roster agents (`scout` haiku/low, `worker` sonnet/medium, `expert` opus/high, `writer` sonnet/medium for Korean writing) and the `jao` skill, which teaches the main model the delegation brief and hand-back protocol. The four roles are defaults: the policy's `roles` map defines the set (`roleWhen` picks a role by condition). Roster agents inherit MCP connector tools; `scout` may not write files, `expert` may create new files (analysis artifacts) but never change existing ones, `writer` has no shell, and all are told never to send, post or order through a connector (D-007, D-009).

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

Options live under `pluginConfigs` in `~/.claude/settings.json`, keyed by the plugin id: `jao-orchestrator@jao` when installed from this marketplace, `jao-orchestrator` with `--plugin-dir`. The TypeSafe key is the only thing you must set, either as `typesafeApiKey` here or as the `TYPESAFE_API_KEY` environment variable; without it the engine's built-in classifier is used and the router only suggests and raises, never lowers or enforces.

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "typesafeApiKey": "<your key from console.typesafe.ai>",
      "locale": "ko",
      "contextWindow": 4
    }
  }
}
```

| Option | Default | Meaning |
|---|---|---|
| `typesafeApiKey` | — | Key for api.typesafe.ai (sensitive); empty falls back to the `TYPESAFE_API_KEY` environment variable |
| `provider` | `auto` | `auto` · `typesafe` · `builtin` |
| `typesafeBaseUrl` / `typesafeModel` | api.typesafe.ai / `jev-latest` | A Jev-compatible endpoint; pin `jev-1.14.0` for stable results |
| `mode` | `active` | `active` · `shadow` (classify and record only) · `off` |
| `recordStats` | `false` | Append a decision ledger (labels, numbers, hashes only) to `ledgerPath` or `<config root>/jao/stats.jsonl` |
| `ledgerPath` | — | Ledger file override |
| `breakerLimit` | `3` | Consecutive classifier failures before the router goes passthrough for the session |
| `maxSubagentRoutesPerTurn` | `4` | Non-roster Agent calls reclassified per turn |
| `locale` | `ko` | Question set and hint language (`ko` or `en`) |
| `fastModel` / `balancedModel` / `deepModel` / `apexModel` | haiku / sonnet / opus / fable | Tier → model alias or id |
| `apexEnabled` | `false` | Let depth ≥ 2.5 reach the apex tier (may bill extra-usage credit on subscriptions) |
| `routeMainEffort` | `true` | Adjust the main loop's effort |
| `routeMainModel` | `false` | Change the main loop's model on inline turns (invalidates the prompt cache) |
| `routeSubagents` | `true` | Set model and effort on Agent calls |
| `enforceRoster` | `true` | Override a model/effort the main model chose for a roster agent |
| `injectHints` | `true` | Attach the hidden routing hint |
| `hintInline` | `false` | Also hint on inline turns |
| `contextWindow` | `4` | Previous user requests sent for topic continuity (0 disables, nothing but the prompt leaves) |
| `minKindConfidence` | `0.5` | Below this, the request is left alone |
| `timeoutMs` | `1200` | Classification latency budget |
| `logDecisions` | `true` | Transcript lines and a status line per decision |
| `logStyle` | `plain` | `plain` writes a sentence anyone can read; `technical` writes the numbers line (the pre-0.4 format); `both` writes the sentence with the numbers under it |
| `showBand` | `true` | The band above the prompt and the note under Agent rows. Hide the band with its button or `/jao band` (persisted); `/jao band` shows it again |

## What you see

With the default `logStyle: plain`, each request gets one sentence in the transcript: what kind of work JAO took it for, where it runs, and why. The same sentence heads the band above the prompt, with `numbers` and `hide` buttons, and an Agent call's row carries a dim note about what the router did to it.

```
JAO 0.5.0 · 준비 · Jev(typesafe) · 한국어 · active
JAO · 만들기(확실) → worker 에 위임 (sonnet/high), 요약만 받음 · 이유: 읽을 양이 많음 · 0.2s
JAO · 이번 턴 추론 medium 로 조정
JAO · 결정 적용: worker sonnet/high
```

(`locale: en` writes the same lines in English: `JAO · build(sure) → delegated to worker (sonnet/high), summary back · because: a lot to read · 0.2s`.) Other examples: `JAO · 실행(보통) → 이 대화에서 직접 처리 (추론 medium) · 0.2s`; `JAO · 분류하지 못함 → 평소대로 처리`; in `shadow` mode a ` · 관찰만(적용 안 함)` suffix; with the built-in classifier ` · 내장 분류기, 권고만`.

`logStyle: technical` writes the numbers line instead, the format of 0.1 to 0.3, and `both` writes the sentence with the numbers under it:

```
[jao] JAO 0.5.0 ready · ko · typesafe (https://api.typesafe.ai/v1/systemone, jev-latest) · routing main effort, subagents, hints
[jao] kind=build(0.98) depth=2.0 heavy=0.29 risky=0.45 prose=0.10 continuity=0.91 → delegate worker (sonnet/high) · 190ms
[jao] main loop → effort medium (build, delegate)
[jao] jao-orchestrator:worker → sonnet/high (decision for this turn)
```

`/jao status` prints the backend, tiers, switches and the last decision; `/jao last` the last eight, each as a sentence and its numbers; `/jao band` hides or shows the band; `/jao off` pauses routing (persisted; the band then reads `JAO · off (/jao on)`).

## Privacy

With a key set, the prompt text and (with `contextWindow` > 0) the user's last few requests, each cut to 160 characters, are sent to the Jev backend for classification. Set `contextWindow` to 0 to send only the prompt, point `typesafeBaseUrl` at your own Jev-compatible gateway, or set `provider` to `builtin` to send nothing. Hints and logs carry only labels and numbers, never the user's text.

## Develop

```
python tools/sync_intents.py                 # regenerate hooks/generated.ts from spec/*.json
claude plugin validate plugins/jao-orchestrator
claude plugin test plugins/jao-orchestrator  # policy tests + the spec's conformance vectors
python eval/run_eval.py --vectors            # the same vectors through the Python mirror
python eval/run_eval.py --env-file .env      # live Korean classification accuracy against Jev
```

MIT. Part of [Jev-Agent-auto-ocastration](../../README.md).

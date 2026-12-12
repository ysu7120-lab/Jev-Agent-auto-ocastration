# jao-orchestrator

## TL;DR

- Claude Code mod that routes every request by **intent**, not by model name. It is the reference implementation of the [JAO standard](../../spec/JAO-SPEC.md) at conformance level L2, Korean-first with an English question set.
- TypeSafe's Jev decision model answers six questions about each prompt (kind of work, reasoning depth, reading load, risk, prose vs code, topic continuity), then decides **where** it runs (main loop, roster subagent, background subagent, new session), **on which model tier** and **at what effort**.
- Heavy and off-topic work goes to cheaper subagents, what comes back is capped at 15 lines, and the main model moves down only on light turns (never on a deep turn, never upwards; `routeMainModel: false` keeps it fixed).
- Everything fails open: a classifier error, a timeout or low confidence leaves the request untouched.
- Only a TypeSafe key is required (`typesafeApiKey` or `TYPESAFE_API_KEY`); without it the built-in classifier only suggests and raises.

## What it does

| Hook | Effect | Switch |
|---|---|---|
| `prompt.submit` | Classifies the prompt and attaches a hidden `[JAO]` hint (delegate, confirm a risky action, or suggest a new session) | `injectHints` |
| `turn.step` | Sets the main loop's effort for the turn (down on light or delegation turns, up on deep ones) | `routeMainEffort` |
| `tool.call` (Agent) | Remembers the decision's model for a `jao-orchestrator:*` roster agent. The call's input is never rewritten (auto mode refuses a call whose input a hook changed) | `routeSubagents` |
| `agent.spawn` | Sets the roster agent's model. Any other agent (built-in, your own, another plugin's) keeps its own model and effort (D-016) | `routeSubagents`, `enforceRoster` |
| `ui.render` | Band above the prompt with the last decision in plain words; a note under each Agent call's row | `showBand` |
| `/jao` | `status` · `on` · `off` · `last` · `stats` · `band` | — |

**Modes** (`mode`)

| Mode | Behavior |
|---|---|
| `active` | Applies decisions |
| `shadow` | Classifies, logs and records every decision, changes nothing (measure before trusting) |
| `off` | Does nothing |

**Safeguards:** after `breakerLimit` consecutive classifier failures the router stops calling it for the session (`/jao on` resets); at most `maxSubagentRoutesPerTurn` non-roster Agent calls are reclassified per turn; a resumed agent keeps its model.

**Roster agents** (the policy's `roles` map defines the set; `roleWhen` picks a role)

| Agent | Model / effort | Role and limits |
|---|---|---|
| `scout` | haiku / low | Read-only exploration; may not write files |
| `worker` | sonnet / medium | Implementation and edits |
| `expert` | opus / high | Deep analysis; may create new files (analysis artifacts), never change existing ones |
| `writer` | sonnet / medium | Korean writing; no shell |

All roster agents inherit MCP connector tools and are told never to send, post or order through a connector (D-007, D-009). The `jao-protocol` skill teaches the main model the delegation brief and hand-back protocol.

## Install

1. In a Claude Code terminal session:
   ```
   /plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
   ```
2. Or from a shell:
   ```
   claude plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
   ```
3. Or in the desktop app: **+** next to the prompt box → **Plugins** → **Add marketplace** with `ysu7120-lab/Jev-Agent-auto-orchestration` → **Add plugin**.

Development: `claude --plugin-dir plugins/jao-orchestrator`, or put the absolute path in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` for the desktop app. Needs Claude Code 2.1.330 or later.

## Configure

Options live under `pluginConfigs.<plugin id>.options` in `~/.claude/settings.json`; the plugin id is `jao-orchestrator@jao` when installed from this marketplace, `jao-orchestrator` with `--plugin-dir`.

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

### Classifier and mode

| Option | Default | Description |
|---|---|---|
| `typesafeApiKey` | — | Key for api.typesafe.ai (sensitive); empty falls back to `TYPESAFE_API_KEY` |
| `provider` | `auto` | `auto` · `typesafe` · `builtin` |
| `typesafeBaseUrl` / `typesafeModel` | api.typesafe.ai / `jev-1.14.0` | Jev-compatible endpoint and model id, pinned to the release the thresholds were tuned on (`jev-latest` moves) |
| `classifySamples` | `3` | Jev calls per classification, in parallel, averaged (spec §3.1); `1` = single call |
| `mode` | `active` | `active` · `shadow` · `off` |
| `recordStats` | `false` | Append a decision log (labels, numbers, hashes only) to `ledgerPath` or `<config root>/jao/stats.jsonl` |
| `ledgerPath` | — | Log file override |
| `breakerLimit` | `3` | Consecutive failures before passthrough for the session |
| `locale` | `ko` | Question set and hint language (`ko` or `en`) |
| `contextWindow` | `4` | Previous user requests sent for topic continuity (0 = only the prompt leaves) |
| `minKindConfidence` | `0.5` | Below this the request is left alone |
| `timeoutMs` | `1200` | Classification latency budget |
| `approvalContext` | `true` | D-011: on a short approval ("go ahead") send the assistant's last message tail as `state.offer` |

### Models and effort

| Option | Default | Description |
|---|---|---|
| `fastModel` / `balancedModel` / `deepModel` / `apexModel` | haiku / sonnet / opus / fable | Tier → model alias or id |
| `apexEnabled` | `false` | Let depth ≥ 2.5 reach the apex tier (may bill extra-usage credit on subscriptions) |
| `routeMainEffort` | `true` | Adjust the main loop's effort |
| `routeMainModel` | `true` | Change the main model on inline turns (on since 0.8.0, D-001 revised; `false` restores the old behavior) |
| `routeMainModelGuard` | `true` | D-013: switch only to a tier below the current one, never on a deep turn |
| `stickyMainModel` | `true` | D-015: an undecided turn keeps the previous turn's lower model (never below sonnet, only while depth < `stickyMaxDepth`) |
| `stickyMaxDepth` | `1.0` | Depth ceiling for `stickyMainModel` |
| `delegateEffort` | `medium` | D-011: main loop's effort on delegate/background turns (`low` · `medium` · `high` · `xhigh`) |

### Delegation and hints

| Option | Default | Description |
|---|---|---|
| `routeSubagents` | `true` | Set the decision's model on roster agents at spawn; other agents are left alone |
| `enforceRoster` | `true` | Override a model the main model chose for a roster agent (effort is not changed) |
| `delegateHeavyOnly` | `true` | D-012 (on since 0.8.0): a kind's own delegate/background placement holds only when the request is heavy |
| `injectHints` | `true` | Attach the hidden routing hint |
| `hintInline` | `false` | Also hint on inline turns |
| `relayHandback` | `false` | D-011: relay a compliant handback (≤ 15 lines) verbatim under a one-line lead-in |

### Optional extensions (all off by default)

Three features beyond routing, each its own switch (D-018 – D-020). They use the same Jev key and endpoint as the router, and each needs a TypeSafe key: the built-in classifier cannot answer their questions.

| Option | Default | Description |
|---|---|---|
| `renderEnabled` | `false` | `/jao render [md\|html\|json] [n]`: the n-th latest answer is cut into blocks by a parser, Jev picks a catalog component for each block that has a real alternative (callout, steps, key-value table, list), a renderer lays it out as markdown, a self-contained HTML file, or a json-render-style spec |
| `renderMinConfidence` · `renderMaxBlocks` · `renderDir` | `0.5` · `24` · — | Confidence bar for a pick, blocks asked per answer, folder for the HTML file (default `<config root>/jao/render`) |
| `backendEnabled` | `false` | Registers the `jao_backend_scaffold` tool and `/jao backend`: the model writes a JSON *decision spec* (Jev questions + routing rules), the plugin validates it against a catalog and generates a dependency-free Node service with tests |
| `compactWithJev` | `false` | When the conversation is compacted (`/compact` or the automatic threshold) every tool call and result is scored by Jev; stale ones are dropped or cut to their head, everything kept stays verbatim. Falls back to the engine's summary on any failure or when too little is saved |
| `compactKeepThreshold` · `compactPreserveRecent` · `compactMinReduction` | `0.5` · `6` · `0.25` | Keep bar · newest messages never touched · smallest saving worth applying |
| `compactMaxStateTokens` · `compactMaxRequestTokens` · `compactTruncateHead` | `25000` · `30000` · `300` | Size the conversation is shrunk to for Jev · size of one request · characters kept of a cut result |
| `extensionTimeoutMs` | `8000` | Latency budget of `/jao render`'s request (compaction waits 3×) |

**Render.** Jev cannot write text, so it never does: it only chooses *how* a block is shown, and the block's own words are copied by the parser. A spec is `{ root, elements }` with components from a fixed catalog (`Page` `Heading` `Text` `List` `Steps` `Table` `KeyValue` `Code` `Callout` `Divider`); anything else is refused, and both renderers escape every value and emit no link, image or script. A failed Jev call leaves each block in the markup it came in.

**Backend.** The model is constrained to a vocabulary of decision patterns from TypeSafe's pattern guide: a cheap `noul` screen first (`stage` 1) so the expensive questions (`stage` 2) are only paid for when a step that is reached needs them, confidence-gated routing (`confidenceBelow`), thresholds (`gte`/`lt`), choice matching (`is`/`in`). `/jao backend` prints the format, `/jao backend example` a full spec, `/jao backend new <dir> [spec.json]` generates by hand. The tool writes only `decision-spec.json`, `server.mjs`, `server.test.mjs` and `README.md` under a relative folder, and never over existing files unless asked. In the generated folder `node --test` runs the spec's `examples` against a fake Jev (no key, no network); `node server.mjs` serves it.

**Compaction.** Method after [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) (MIT): two `noul` questions per tool call — keep the call? keep its full result? — over a copy of the conversation in which tool results are reduced to their sizes. Text of either role is never rewritten; the first message and the newest `compactPreserveRecent` are pinned. Subagent transcripts and `precompute` runs are left to the engine.

### Display

| Option | Default | Description |
|---|---|---|
| `logDecisions` | `true` | Transcript lines and a status line per decision |
| `logStyle` | `plain` | `plain` (a sentence) · `technical` (numbers line, pre-0.4 format) · `both` |
| `showBand` | `true` | Band above the prompt and note under Agent rows; hide with its button or `/jao band` (persisted) |

## What you see

| Surface | What it shows |
|---|---|
| Transcript line | One short line per request: kind of work and effort, or where it goes |
| Model-change line | Only when the main model changes |
| Band above the prompt | Fuller sentence of the last decision, with `numbers` and `hide` buttons |
| Agent row note | Dim note on what the router did to the call |

```
JAO 0.9.0 · 준비 · Jev(typesafe) · 한국어 · active
JAO · 만들기 → worker 위임 (sonnet/high) · 0.2s
JAO · 결정 적용: worker sonnet/high
```

`locale: en` writes the same in English (`JAO · build → worker (sonnet/high) · 0.2s`). With `logStyle: technical`:

```
[jao] kind=build(0.98) depth=2.0 heavy=0.82 risky=0.45 prose=0.10 continuity=0.91 → delegate worker (sonnet/high) · 190ms
```

| Command | Effect |
|---|---|
| `/jao status` | Backend, tiers, switches, last decision |
| `/jao last` | Last eight decisions, each as a sentence and its numbers |
| `/jao band` | Hide or show the band |
| `/jao off` / `/jao on` | Pause (persisted) or resume routing |
| `/jao stats` | Summary of the decision log |

## Privacy

With a key set, the prompt and (with `contextWindow` > 0) the last few user requests, each cut to 160 characters, go to the Jev backend. Set `contextWindow` to 0 (prompt only), point `typesafeBaseUrl` at your own gateway, or set `provider` to `builtin` (nothing sent). Hints and logs never carry the user's text. The optional extensions send more, and only when switched on: `/jao render` sends the block text of the answer being rendered, `compactWithJev` sends the conversation with every tool result reduced to its size on each compaction, and a generated backend sends each route's `state` fields to the Jev API when it runs.

## Develop

```
python tools/sync_intents.py                 # regenerate hooks/generated.ts from spec/*.json
claude plugin validate plugins/jao-orchestrator
```

The repository carries only what the plugin needs to run (the `spec/` standard, the plugin, the docs). Tests, the measurement harness and raw results stay local.

[PolyForm Noncommercial 1.0.0](../../LICENSE): free for personal, research and noncommercial-organization use; **no commercial use** without a separate agreement with the copyright holder. Part of [Jev-Agent-auto-orchestration](../../README.md).

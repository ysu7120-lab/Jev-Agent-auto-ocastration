/**
 * jao-orchestrator — Claude Code mod. Reference implementation of the JAO
 * standard (spec/JAO-SPEC.md), conformance level L2.
 *
 * On every prompt it asks Jev (TypeSafe's System One decision model) six
 * questions in one call — the nature of the work, its reasoning depth,
 * whether it reads a lot, whether it is irreversible, whether the deliverable
 * is prose, and whether it continues the current topic — and turns the
 * answers into a decision: where the work runs (inline, a subagent, a
 * background subagent, a new session), which roster role takes it, on which
 * model tier and at what effort.
 *
 * What it does with the decision, each on its own switch:
 *   prompt.submit  attaches a hidden context block telling the main model
 *                  to delegate (or to confirm a risky action)      injectHints
 *   turn.step      sets the main loop's effort for the turn       routeMainEffort
 *   tool.call      reads an Agent call to a roster role (never rewrites its
 *   (Agent)        input) and remembers the decision's model for its spawn
 *   agent.spawn    sets that roster agent's model                 routeSubagents
 *                  Any other agent (built-in, the person's own, another
 *                  plugin's) keeps its own model and effort: D-016
 *   /jao           status · on · off · last · stats · band
 *   ui.render      a band above the prompt with the last decision in plain
 *   (AbovePrompt,  words, and a note under each Agent call's row saying what
 *   ToolUse)       the router did to it                              showBand
 *
 * What it writes in the transcript is shaped by `logStyle`: `plain` (a
 * sentence a newcomer can read), `technical` (the numbers line) or `both`.
 * All wording lives in ui-text.ts.
 *
 * Modes (option `mode`): `active` applies decisions; `shadow` classifies and
 * records them but changes nothing, for measuring before trusting; `off`
 * does nothing. With `recordStats` on, every classification appends one line
 * of labels and numbers (never the user's text) to a JSONL ledger under the
 * Claude config folder, so decisions can be audited and thresholds tuned.
 *
 * Safeguards: the main loop's model changes only downwards, never on a deep
 * turn, and an undecided turn keeps the previous lower model (D-013, D-015;
 * `routeMainModel: false` leaves the model alone); a classifier that fails
 * `breakerLimit` times in a row is not called again this session
 * (passthrough); an Agent call's input is never rewritten (auto mode refuses
 * a call whose input a hook changed) and only roster agents are routed; a
 * resumed agent keeps its model.
 *
 * Every failure path is fail-open: a classifier error, a timeout or a low
 * confidence leaves the request exactly as the engine built it. The router
 * never blocks a turn.
 *
 * Privacy: with a key set, the prompt text (and, when contextWindow > 0,
 * the user's last few requests, truncated) is sent to the Jev backend. With
 * no key, the engine's built-in classifier answers and nothing leaves the
 * machine. The key comes from the plugin's options or TYPESAFE_API_KEY.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderNode } from 'claude-code'
import { DEFAULT_POLICY, INTENTS, SPEC_VERSION } from './generated'
import { DEFAULT_BASE_URL, DEFAULT_MODEL, averageAnswers, builtinAnswers, endpoint, parseAnswers, requestBody, requestHeaders } from './jev'
import {
  KINDS,
  bareCommand,
  continuedMainModel,
  isRequestOrigin,
  breaker,
  decide,
  describeDecision,
  describeStatus,
  fnv1a,
  hintText,
  isApproval,
  lastAssistantTail,
  ledgerRow,
  mainEffortFor,
  mainModelFor,
  stickyMainModel,
  parseMode,
  pendingDecisions,
  recentFrom,
  summaryLine,
} from './policy'
import type { Answers, Decision, Effort, IntentSet, LedgerRow, Locale, Mode, Policy } from './types'
import type { BandState } from '../types'
import {
  agentNoteText,
  bandText,
  mainLoopText,
  offText,
  plainDecision,
  plainStatus,
  readyText,
} from './ui-text'
import type { AgentNote } from './ui-text'

const TAG = '[jao]'
const ROSTER_PREFIX = 'jao-orchestrator:'
/** The plugin's own version (plugin.json); SPEC_VERSION is the standard's. */
const PLUGIN_VERSION = '0.8.5'
const CONTEXT_CHARS = 160
/** How much of the assistant's last message goes out as `state.offer` on a short approval (D-011). */
const OFFER_CHARS = 300
/** The desktop app's end-of-turn question tool; its `ask` is the best `state.offer` a harness can give. */
const WRAP_UP_TOOL = 'mcp__ccd_turn__wrap_up'
const LEDGER_MAX_LINES = 5000
const AGENT_NOTES_MAX = 200

// The band's values live in $.state so a write redraws it (contract: ../types).
const band = atom({ plugin: 'jao-orchestrator', key: 'band' } as const, null)
const bandNumbers = atom({ plugin: 'jao-orchestrator', key: 'bandNumbers' } as const, false)
const BAND_HIDDEN_KEY = 'jao.bandHidden'
/** §5 10b input: the previous turn's main model, kept with the conversation (each `-p --resume` turn is a new process). */
const PREV_MAIN_MODEL = { plugin: 'jao-orchestrator', key: 'prevMainModel' } as const
/** Whether the previous request's hint sent the work elsewhere, kept with the conversation like the model above. */
const PREV_HINT_AWAY = { plugin: 'jao-orchestrator', key: 'prevHintAway' } as const

interface Config {
  /** Resolved backend; `resolveBackend` may lift `builtin` to `typesafe` from the environment. */
  provider: 'typesafe' | 'builtin'
  /** The `provider` option as given: `auto`, `typesafe` or `builtin`. */
  forced: string
  apiKey: string
  url: string
  jevModel: string
  timeoutMs: number
  /** Jev calls per classification, averaged (§3.1 self-consistency); 1 = one call. */
  classifySamples: number
  locale: Locale
  intents: IntentSet
  /** Hash of the question set actually sent, for the ledger. */
  specHash: string
  mode: Mode
  recordStats: boolean
  ledgerPath: string
  breakerLimit: number
  routeMainEffort: boolean
  routeMainModel: boolean
  routeSubagents: boolean
  enforceRoster: boolean
  injectHints: boolean
  hintInline: boolean
  contextWindow: number
  logDecisions: boolean
  logStyle: LogStyle
  showBand: boolean
  policy: Policy
}

/** How the transcript lines read: a sentence, the numbers line, or the sentence with the numbers under it. */
type LogStyle = 'plain' | 'technical' | 'both'

/** One remembered decision for `/jao last`: the sentence and its numbers. */
interface Remembered {
  plain: string
  numbers: string
}

/** What the module keeps between hooks. Single slots: main-loop turns run one at a time. */
interface State {
  /** Read from $.store once per process; /jao on|off writes both. */
  enabled: boolean | null
  /** Whether TYPESAFE_API_KEY has been looked up in the environment. */
  envChecked: boolean
  /** Samples that reached the last classification (for the ledger). */
  lastSamples: number
  announced: boolean
  turnDecision: Decision | null
  appliedTurnId: string | undefined
  applied: { model?: string; effort?: Effort } | null
  recentDecisions: Remembered[]
  /** What the router did to each Agent call, by tool_use_id, for the note under its row. */
  agentNotes: Map<string, AgentNote>
  /** The model a roster Agent call's spawn is to run on, by the call's prompt (tool.call → agent.spawn). */
  subagentCache: Map<string, string>
  /** The turn about to start was not asked by a person (a background task's notification): it continues the previous turn's model (D-017). */
  continuation: boolean
  breaker: ReturnType<typeof breaker>
  /** The ledger file once its folder is known; '' until resolved, null when unavailable. */
  ledgerFile: string | null
  /** The main loop's model as last seen on turn.step; null before the first turn (D-010 rules then do not apply). */
  mainModel: string | null
  /** The model the previous turn actually ran on, after any §5 10a/10b change; null before the first turn (§5 10b input). */
  prevMainModel: string | null
  /** The last hint told the model to delegate or open a session; null until read from the conversation. */
  prevHintAway: boolean | null
  /** The last prompt's classifier answers, kept for an undecided turn's §5 10b check; cleared once the turn consumes them. */
  lastAnswers: Answers | null
  /** The question the assistant asked at the end of the last turn (desktop wrap-up ask + button labels); preferred `state.offer` for a short approval (D-011). */
  lastOffer: string | null
}

function readConfig(options: Record<string, unknown>): Config {
  const text = (key: string, fallback: string) =>
    typeof options[key] === 'string' && options[key] ? (options[key] as string) : fallback
  const number = (key: string, fallback: number) =>
    typeof options[key] === 'number' ? (options[key] as number) : fallback
  const flag = (key: string, fallback: boolean) =>
    typeof options[key] === 'boolean' ? (options[key] as boolean) : fallback

  const apiKey = text('typesafeApiKey', '')
  const forced = text('provider', 'auto')
  const provider: Config['provider'] =
    forced === 'builtin' ? 'builtin' : forced === 'typesafe' ? (apiKey ? 'typesafe' : 'builtin') : apiKey ? 'typesafe' : 'builtin'
  const locale: Locale = text('locale', 'ko') === 'en' ? 'en' : 'ko'
  const routeMainEffort = flag('routeMainEffort', true)
  const routeMainModel = flag('routeMainModel', DEFAULT_POLICY.main.routeModel)
  const effortOption = (key: string, fallback: Effort): Effort => {
    const v = text(key, '')
    return v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' ? v : fallback
  }

  const policy: Policy = {
    ...DEFAULT_POLICY,
    tiers: {
      fast: text('fastModel', DEFAULT_POLICY.tiers.fast),
      balanced: text('balancedModel', DEFAULT_POLICY.tiers.balanced),
      deep: text('deepModel', DEFAULT_POLICY.tiers.deep),
      apex: text('apexModel', DEFAULT_POLICY.tiers.apex),
    },
    apexEnabled: flag('apexEnabled', DEFAULT_POLICY.apexEnabled),
    thresholds: {
      ...DEFAULT_POLICY.thresholds,
      minKindConfidence: number('minKindConfidence', DEFAULT_POLICY.thresholds.minKindConfidence),
    },
    main: {
      ...DEFAULT_POLICY.main,
      routeEffort: routeMainEffort,
      routeModel: routeMainModel,
      delegateEffort: effortOption('delegateEffort', DEFAULT_POLICY.main.delegateEffort),
      // D-013 option: with routeMainModel on, only switch below the main's tier and never on a deep turn
      modelSwitchGuard: flag('routeMainModelGuard', DEFAULT_POLICY.main.modelSwitchGuard ?? false),
      // D-015 option (§5 10b): an undecided turn keeps the previous turn's lower model (depth under stickyMaxDepth, never below the floor tier)
      stickyModel: flag('stickyMainModel', DEFAULT_POLICY.main.stickyModel ?? false),
      stickyMaxDepth: number('stickyMaxDepth', DEFAULT_POLICY.main.stickyMaxDepth ?? 1.0),
    },
    // D-011 options, all off by default: see docs/DECISIONS.md
    handback: { ...DEFAULT_POLICY.handback, relayVerbatim: flag('relayHandback', DEFAULT_POLICY.handback.relayVerbatim ?? false) },
    modifiers: {
      ...DEFAULT_POLICY.modifiers,
      delegate: { baseRequiresHeavy: flag('delegateHeavyOnly', DEFAULT_POLICY.modifiers.delegate?.baseRequiresHeavy ?? false) },
    },
    approval: {
      maxChars: DEFAULT_POLICY.approval?.maxChars ?? 30,
      sendOffer: flag('approvalContext', DEFAULT_POLICY.approval?.sendOffer ?? false),
    },
  }

  const intents = INTENTS[locale]
  return {
    provider,
    forced,
    apiKey,
    url: endpoint(text('typesafeBaseUrl', DEFAULT_BASE_URL)),
    jevModel: text('typesafeModel', DEFAULT_MODEL),
    timeoutMs: number('timeoutMs', 1200),
    classifySamples: Math.min(5, Math.max(1, Math.floor(number('classifySamples', 3)))),
    locale,
    intents,
    specHash: fnv1a(JSON.stringify(intents.questions)),
    mode: parseMode(options.mode),
    recordStats: flag('recordStats', false),
    ledgerPath: text('ledgerPath', ''),
    breakerLimit: Math.max(1, Math.floor(number('breakerLimit', 3))),
    routeMainEffort,
    routeMainModel,
    routeSubagents: flag('routeSubagents', true),
    enforceRoster: flag('enforceRoster', true),
    injectHints: flag('injectHints', true),
    hintInline: flag('hintInline', false),
    contextWindow: Math.max(0, Math.floor(number('contextWindow', 4))),
    logDecisions: flag('logDecisions', true),
    logStyle: ((v) => (v === 'technical' || v === 'both' ? v : 'plain'))(text('logStyle', 'plain')),
    showBand: flag('showBand', true),
    policy,
  }
}

async function isEnabled($: EngineInterface, config: Config, state: State): Promise<boolean> {
  if (config.mode === 'off') return false
  if (state.enabled === null) {
    const stored = await $.store.get('jao.enabled')
    state.enabled = stored === undefined ? true : stored !== false
  }
  return state.enabled
}

/**
 * With no `typesafeApiKey` option and `provider` not forced to `builtin`, the
 * TYPESAFE_API_KEY environment variable stands in, once per process.
 */
async function resolveBackend($: EngineInterface, config: Config, state: State): Promise<void> {
  if (state.envChecked) return
  state.envChecked = true
  if (config.provider !== 'builtin' || config.forced === 'builtin') return
  try {
    const key = (await $.env.get('TYPESAFE_API_KEY'))?.trim()
    if (key) {
      config.apiKey = key
      config.provider = 'typesafe'
    }
  } catch {
    // no environment access: stay on the built-in classifier
  }
}

/** Writes one transcript line in the configured style: the sentence, the technical line, or both. */
function say($: EngineInterface, config: Config, plain: string, technical: string): void {
  if (config.logStyle !== 'technical' && plain) $.ui.log(plain)
  if (config.logStyle !== 'plain') $.ui.log(config.logStyle === 'both' ? `  ${technical}` : `${TAG} ${technical}`)
}

/** Said once, the first time a hook runs: a router that loaded and one that never loaded are otherwise told apart only by silence. */
function announce($: EngineInterface, config: Config, state: State): void {
  if (state.announced) return
  state.announced = true
  if (!config.logDecisions) return
  const backend =
    config.provider === 'typesafe'
      ? `typesafe (${config.url}, ${config.jevModel})`
      : 'built-in classifier (no key: advisory only)'
  const switches = [
    config.routeMainEffort && 'main effort',
    config.routeMainModel && 'main model',
    config.routeSubagents && 'subagents',
    config.injectHints && 'hints',
  ].filter(Boolean)
  const technical = `JAO ${PLUGIN_VERSION} ready · ${config.locale} · ${config.mode} · ${backend} · routing ${switches.join(', ') || 'nothing'}${config.recordStats ? ' · ledger on' : ''}`
  const plain = readyText({ version: PLUGIN_VERSION, provider: config.provider, mode: config.mode }, config.locale)
  say($, config, plain, technical)
}

/** Asks the band and the Agent rows to draw again (the state they read is not an atom). A host without it still routes. */
function redraw($: EngineInterface): void {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // nothing to redraw on this host
  }
}

/** Hides or shows the band for good (persisted); `/jao band` and the band's own button call it. */
async function setBandHidden($: EngineInterface, hidden: boolean): Promise<void> {
  await $.store.set(BAND_HIDDEN_KEY, hidden)
  redraw($)
}

/** One classification: Jev when a key is set, else the engine's classifier. Null on any failure; none at all once the breaker is open. */
async function classify(
  $: EngineInterface,
  config: Config,
  state: State,
  request: string,
  recent: readonly string[],
  offer: string | null = null,
): Promise<Answers | null> {
  await resolveBackend($, config, state)
  if (state.breaker.open) return null
  const fail = (why: string): null => {
    const opened = state.breaker.failed()
    if (config.logDecisions) {
      $.ui.log(
        opened
          ? `${TAG} ${why}; ${state.breaker.failures} failures in a row, classifier off for this session (/jao on resets)`
          : `${TAG} ${why}; leaving the request alone`,
      )
    }
    return null
  }
  if (config.provider === 'typesafe') {
    try {
      const body = requestBody(config.intents, config.jevModel, request, recent, offer)
      // §3.1 self-consistency: `classifySamples` calls in parallel, the answers
      // averaged. A sample that errors is dropped; only a turn with no answer at
      // all counts against the breaker. One shared timeout covers them all.
      const sample = async (): Promise<Answers> => {
        const response = await $.http.fetch(config.url, { method: 'POST', headers: requestHeaders(config.apiKey), body })
        if (!response.ok) throw new Error(`jev responded ${response.status}`)
        const answers = parseAnswers(response.text)
        if (!answers) throw new Error('jev answered in an unexpected shape')
        return answers
      }
      const settled = await Promise.race([
        Promise.allSettled(Array.from({ length: config.classifySamples }, sample)),
        $.clock.sleep(config.timeoutMs),
      ])
      if (!settled) return fail(`classification passed ${config.timeoutMs}ms`)
      const answers = settled.filter((r): r is PromiseFulfilledResult<Answers> => r.status === 'fulfilled').map((r) => r.value)
      if (answers.length === 0) {
        const first = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        const reason = first?.reason
        return fail(reason instanceof Error ? reason.message : String(reason ?? 'jev gave no answer'))
      }
      state.breaker.succeeded()
      state.lastSamples = answers.length
      return averageAnswers(answers)
    } catch (error) {
      return fail(`classification failed: ${String(error)}`)
    }
  }
  try {
    const answers = builtinAnswers(await $.model.classify(request, KINDS))
    if (!answers) return fail('built-in classifier gave no kind')
    state.breaker.succeeded()
    return answers
  } catch (error) {
    return fail(`built-in classifier failed: ${String(error)}`)
  }
}

/** The user's last few requests for the continuity question; none when the window is 0 or the transcript is unreadable. */
async function readRecent($: EngineInterface, config: Config): Promise<string[]> {
  if (config.contextWindow === 0) return []
  try {
    const rows = await $.session.messages()
    return Array.isArray(rows) ? recentFrom(rows, config.contextWindow, CONTEXT_CHARS) : []
  } catch {
    return []
  }
}

/**
 * What a short approval refers to (D-011): the question the assistant asked
 * through the desktop wrap-up (recorded at tool.call), else the tail of its
 * last message. Measured on 6 labeled approvals: with the explicit question
 * Jev decided 5 of 6 (0 before); with the message tail alone only 2.
 */
/** The previous turn's main model for §5 10b: this process's memory first, else the value kept with the conversation. */
async function readPrevMainModel($: EngineInterface, state: State): Promise<string | null> {
  if (state.prevMainModel) return state.prevMainModel
  try {
    const { value } = await $.state.get(PREV_MAIN_MODEL)
    return value?.model ?? null
  } catch {
    return null
  }
}
/** Remember the model this turn runs on, for the next turn's §5 10b — in memory and with the conversation. */
async function notePrevMainModel($: EngineInterface, state: State, model: string | null, keep: boolean): Promise<void> {
  state.prevMainModel = model
  if (!keep || !model) return
  try {
    await $.state.set(PREV_MAIN_MODEL, { model }, { lasts: 'transcript' })
  } catch {
    // a state write that fails never touches routing
  }
}
/** Whether a delegation hint is still the last word in the conversation: memory first, else the value kept with it. */
async function readPrevHintAway($: EngineInterface, state: State): Promise<boolean> {
  if (state.prevHintAway !== null) return state.prevHintAway
  try {
    const { value } = await $.state.get(PREV_HINT_AWAY)
    return value === true
  } catch {
    return false
  }
}
async function notePrevHintAway($: EngineInterface, state: State, away: boolean): Promise<void> {
  if (state.prevHintAway === away) return
  state.prevHintAway = away
  try {
    await $.state.set(PREV_HINT_AWAY, away, { lasts: 'transcript' })
  } catch {
    // a state write that fails never touches routing
  }
}
async function readOffer($: EngineInterface, state: State): Promise<string | null> {
  if (state.lastOffer) return state.lastOffer
  try {
    const rows = await $.session.messages()
    return Array.isArray(rows) ? lastAssistantTail(rows, OFFER_CHARS) : null
  } catch {
    return null
  }
}

/** Where the ledger lives: the option, else `<config root>/jao/stats.jsonl`. Resolved once; null when neither is known. */
async function ledgerFile($: EngineInterface, config: Config, state: State): Promise<string | null> {
  if (state.ledgerFile !== '') return state.ledgerFile
  if (config.ledgerPath) {
    state.ledgerFile = config.ledgerPath
    return state.ledgerFile
  }
  try {
    const info = await $.session.info()
    const root = info.configRoot
    state.ledgerFile = root ? `${root.replace(/[\\/]+$/, '')}/jao/stats.jsonl` : null
  } catch {
    state.ledgerFile = null
  }
  return state.ledgerFile
}

/** Appends one row to the ledger (read, append, trim to LEDGER_MAX_LINES, write). Failures are logged once and never block. */
async function appendLedger($: EngineInterface, config: Config, state: State, row: LedgerRow): Promise<void> {
  const file = await ledgerFile($, config, state)
  if (!file) return
  try {
    let existing = ''
    try {
      if (await $.fs.exists(file)) existing = await $.fs.read(file)
    } catch {
      existing = ''
    }
    const lines = existing ? existing.split('\n').filter((l) => l.trim()) : []
    lines.push(JSON.stringify(row))
    const kept = lines.length > LEDGER_MAX_LINES ? lines.slice(lines.length - LEDGER_MAX_LINES) : lines
    await $.fs.write(file, kept.join('\n') + '\n')
  } catch (error) {
    if (config.logDecisions) $.ui.log(`${TAG} ledger write failed (${String(error)}); stats off for this session`)
    state.ledgerFile = null
  }
}

/** A summary of the ledger for /jao stats: counts by kind and placement, hint rate, latency, mode split. */
async function ledgerSummary($: EngineInterface, config: Config, state: State): Promise<string> {
  const file = await ledgerFile($, config, state)
  if (!file) return `${TAG} no ledger location (set ledgerPath)`
  let text = ''
  try {
    if (await $.fs.exists(file)) text = await $.fs.read(file)
  } catch {
    return `${TAG} ledger unreadable: ${file}`
  }
  const rows: LedgerRow[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line) as LedgerRow)
    } catch {
      // a torn line is skipped
    }
  }
  if (rows.length === 0) return `${TAG} ledger empty: ${file}`
  const count = (pick: (r: LedgerRow) => string | undefined) => {
    const c = new Map<string, number>()
    for (const r of rows) {
      const k = pick(r) ?? '-'
      c.set(k, (c.get(k) ?? 0) + 1)
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
  }
  const decided = rows.filter((r) => r.decided).length
  const hinted = rows.filter((r) => r.hinted).length
  const ms = rows.reduce((s, r) => s + (r.classifyMs || 0), 0) / rows.length
  const specs = new Set(rows.map((r) => r.specHash)).size
  return [
    `JAO ledger: ${rows.length} rows · ${file}`,
    `decided ${decided}/${rows.length} · hinted ${hinted} · mean classify ${Math.round(ms)} ms · question-set versions ${specs}`,
    `mode: ${count((r) => r.mode)}`,
    `kind: ${count((r) => r.kind)}`,
    `placement: ${count((r) => r.placement)}`,
    `role: ${count((r) => r.role ?? undefined)}`,
  ].join('\n')
}

function remember(state: State, entry: Remembered): void {
  state.recentDecisions.push(entry)
  if (state.recentDecisions.length > 8) state.recentDecisions.shift()
}

function statusText(config: Config, state: State, enabled: boolean): string {
  const p = config.policy
  const last = state.recentDecisions[state.recentDecisions.length - 1]
  return [
    `JAO ${PLUGIN_VERSION} (spec ${SPEC_VERSION}) · ${enabled ? 'on' : 'off'} · mode ${config.mode} · locale ${config.locale} · question set ${config.specHash}`,
    `backend: ${config.provider === 'typesafe' ? `typesafe ${config.url} (${config.jevModel}${config.classifySamples > 1 ? ` × ${config.classifySamples} samples` : ''})` : 'built-in classifier (advisory only)'}${state.breaker.open ? ' · BREAKER OPEN (passthrough; /jao on resets)' : ''}`,
    `tiers: fast=${p.tiers.fast} balanced=${p.tiers.balanced} deep=${p.tiers.deep} apex=${p.tiers.apex}${p.apexEnabled ? '' : ' (off)'}`,
    `switches: mainEffort=${config.routeMainEffort} mainModel=${config.routeMainModel} modelGuard=${config.policy.main.modelSwitchGuard === true} sticky=${config.policy.main.stickyModel === true} subagents=${config.routeSubagents} enforceRoster=${config.enforceRoster} hints=${config.injectHints} relay=${config.policy.handback.relayVerbatim === true} heavyOnly=${config.policy.modifiers.delegate?.baseRequiresHeavy === true} approval=${config.policy.approval?.sendOffer === true} delegateEffort=${config.policy.main.delegateEffort} contextWindow=${config.contextWindow} maxSubagentRoutesPerTurn=${config.maxSubagentRoutesPerTurn}`,
    `ledger: ${config.recordStats ? (state.ledgerFile || '(resolved on first write)') : 'off (recordStats)'}`,
    last ? `last: ${last.plain}` : 'last: none yet',
  ].join('\n')
}

/** The band's value for one decision: the labels the sentences read and the numbers line, nothing the user typed. */
function bandState(decision: Decision | null, shadow: boolean, ms: number, numbers: string): BandState {
  const view: BandState['decision'] = decision && {
    kind: decision.kind,
    kindConf: decision.kindConf,
    advisory: decision.advisory,
    flags: { ...decision.flags },
    placement: decision.placement,
    role: decision.role,
    model: decision.model,
    effort: decision.effort,
    confirm: decision.confirm,
    ...(decision.unknownRole ? { unknownRole: decision.unknownRole } : {}),
  }
  return { decision: view, shadow, ms: Math.round(ms), numbers }
}

/** Whether an agent type is one of the router's own: under this plugin's prefix, or named by a policy role. */
function isRoster(config: Config, type: string): boolean {
  return type.startsWith(ROSTER_PREFIX) || Object.values(config.policy.roles).some((r) => r.agent === type)
}

/** Records what the router did to an Agent call so its row can say so; a call without an id has no row to note. */
function noteAgent($: EngineInterface, state: State, id: string | undefined, note: AgentNote): void {
  if (!id) return
  state.agentNotes.set(id, note)
  redraw($)
}

export const register: Register = (on, options) => {
  const config = readConfig(options)
  const pending = pendingDecisions()
  const state: State = {
    enabled: null,
    envChecked: false, lastSamples: 1,
    announced: false,
    turnDecision: null,
    appliedTurnId: undefined,
    applied: null,
    recentDecisions: [],
    agentNotes: new Map(),
    subagentCache: new Map(),
    continuation: false,
    breaker: breaker(config.breakerLimit),
    ledgerFile: '',
    mainModel: null,
    prevMainModel: null,
    prevHintAway: null,
    lastAnswers: null,
    lastOffer: null,
  }
  const active = config.mode === 'active'

  // --- /jao ----------------------------------------------------------------
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'jao',
        description: 'JAO router: status, on, off, last decisions, stats, band',
        argumentHint: '[status|on|off|last|stats|band]',
      })
    } catch (error) {
      // An engine without command registration, or one that refuses the name,
      // still routes; say so once, since /jao would otherwise go to the model
      // as a prompt with no sign of why.
      if (config.logDecisions) $.ui.log(`${TAG} /jao is not available in this session: ${String(error)}`)
    }
    await resolveBackend($, config, state)
    announce($, config, state)
    return next(e)
  })

  on('command.run', { command: 'jao' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'on' || arg === 'off') {
      state.enabled = arg === 'on'
      if (arg === 'on') state.breaker.reset()
      await $.store.set('jao.enabled', state.enabled)
      redraw($)
      return { text: `${TAG} routing ${state.enabled ? 'on' : 'off'}${config.mode === 'off' ? ' (mode is off in options; nothing runs until it is active or shadow)' : ''}` }
    }
    if (arg === 'last') {
      return {
        text: state.recentDecisions.length
          ? state.recentDecisions.map((r) => `${r.plain} — ${r.numbers}`).join('\n')
          : config.locale === 'ko' ? 'JAO · 아직 결정이 없습니다' : 'JAO · no decisions yet',
      }
    }
    if (arg === 'band') {
      if (!config.showBand || config.mode === 'off') {
        return { text: `${TAG} the band is off in options (showBand${config.mode === 'off' ? ', mode' : ''})` }
      }
      const hidden = (await $.store.get(BAND_HIDDEN_KEY)) === true
      await setBandHidden($, !hidden)
      return { text: config.locale === 'ko' ? `JAO · 밴드 ${hidden ? '켬' : '숨김 (/jao band 로 다시 켬)'}` : `JAO · band ${hidden ? 'shown' : 'hidden (/jao band shows it again)'}` }
    }
    if (arg === 'stats') {
      return { text: await ledgerSummary($, config, state) }
    }
    return { text: statusText(config, state, await isEnabled($, config, state)) }
  })

  // --- classify the prompt, decide, hint ----------------------------------
  on('prompt.submit', async ($, e, next) => {
    await resolveBackend($, config, state)
    announce($, config, state)
    if (!(await isEnabled($, config, state))) return next(e)
    // A delivery is not a request (D-017): a background task's notification,
    // an observer's report, or any prompt the person did not type (`isMeta`:
    // a subagent's report arrives that way in `claude -p`). Classifying it
    // spends a classifier call and routes the turn on the delivery's wording.
    // Delivered into a running turn it changes nothing; starting a turn of its
    // own, that turn continues the previous turn's model.
    if (!isRequestOrigin(e.origin?.kind) || e.isMeta) {
      if (e.turnId) return next(e)
      state.lastAnswers = null
      state.continuation = true
      pending.put(null)
      return next(e)
    }
    // A slash command runs its own skill; an empty text has nothing to
    // classify. Neither is routed, and the null put keeps an earlier prompt's
    // decision from reaching them.
    if (e.command || !e.text.trim() || bareCommand(e.text)) {
      state.lastAnswers = null
      pending.put(null)
      return next(e)
    }

    const startedAt = await $.clock.now()
    const recent = await readRecent($, config)
    // D-011: a short approval ("네, 시작") is about what the assistant proposed; send that proposal along.
    const offer =
      config.policy.approval?.sendOffer && isApproval(e.text, config.intents.approval_cues ?? [], config.policy.approval.maxChars)
        ? await readOffer($, state)
        : null
    const answers = await classify($, config, state, e.text, recent, offer)
    const decision = answers ? decide(answers, config.policy, { mainModel: state.mainModel }) : null
    const ms = (await $.clock.now()) - startedAt

    // In shadow mode the decision is recorded and logged but never applied:
    // the turn runs as the engine built it.
    state.lastAnswers = active ? answers : null
    pending.put(active ? decision : null)
    const technical = `${describeDecision(decision, ms)}${active ? '' : ' · shadow'}${offer !== null ? ' · offer' : ''}`
    const plain = plainDecision(decision, ms, { locale: config.locale, shadow: !active, provider: config.provider })
    const numbers = decision ? summaryLine(decision) : describeDecision(null, null)
    remember(state, { plain, numbers })
    if (config.logDecisions) {
      if (config.logStyle === 'both') {
        $.ui.log(plain)
        $.ui.log(`  ${numbers}`)
      } else {
        say($, config, plain, technical)
      }
    }
    try {
      await update($, band, () => bandState(decision, !active, ms, numbers))
    } catch {
      // the band is a display; a state write that fails never touches routing
    }

    // A delegation hint stays in the conversation; the next request that is to
    // be handled here says so, or the model keeps delegating (D-017).
    const afterDelegate = active && config.injectHints && decision?.placement === 'inline' ? await readPrevHintAway($, state) : false
    const hint = active && decision && config.injectHints ? hintText(decision, config.locale, config.policy, config.hintInline, afterDelegate) : null
    if (active && config.injectHints) await notePrevHintAway($, state, decision ? decision.placement !== 'inline' : state.prevHintAway === true)
    if (config.recordStats) {
      await appendLedger($, config, state, ledgerRow({
        now: startedAt, mode: config.mode, provider: config.provider, specHash: config.specHash,
        policyVersion: config.policy.version, prompt: e.text, recent: recent.length, classifyMs: ms, decision, hinted: hint !== null, offer: offer !== null,
        answers, samples: answers ? state.lastSamples : undefined,
      }))
    }
    if (!decision) return next(e)
    return next(hint ? { ...e, context: [...(e.context ?? []), hint] } : e)
  })

  // --- the main loop's effort for the turn ---------------------------------
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    if (e.model) state.mainModel = e.model

    // Every request after the first reuses what the turn settled on, so the
    // effort does not change under the turn's own tool loop.
    if (e.index > 0 && e.turnId === state.appliedTurnId) {
      return yield* next(state.applied ? { ...e, ...state.applied } : e)
    }

    const decision = pending.take()
    const continuation = state.continuation
    state.continuation = false
    if (state.appliedTurnId !== e.turnId) state.lastOffer = null
    state.appliedTurnId = e.turnId
    state.applied = null
    state.turnDecision = decision
    while (state.agentNotes.size > AGENT_NOTES_MAX) {
      const oldest = state.agentNotes.keys().next().value
      if (oldest === undefined) break
      state.agentNotes.delete(oldest)
    }
    const sticky = config.policy.main.routeModel && config.policy.main.stickyModel === true
    if (!decision) {
      // §5 10b (D-015): an undecided turn right after a switch-down keeps the lower model
      // instead of returning to the main's and rewriting its whole cache.
      const prev = sticky || continuation ? await readPrevMainModel($, state) : null
      const keep = continuation
        ? continuedMainModel({ mainModel: e.model, prevMainModel: prev }, config.policy)
        : stickyMainModel(state.lastAnswers, { mainModel: e.model, prevMainModel: prev }, config.policy)
      state.lastAnswers = null
      if (!keep) {
        await notePrevMainModel($, state, e.model ?? null, sticky)
        return yield* next(e)
      }
      state.applied = { model: keep }
      await notePrevMainModel($, state, keep, sticky)
      if (config.logDecisions) {
        say($, config, mainLoopText({ model: keep }, config.locale), `main loop → model ${keep} (${continuation ? "a notification turn continues the previous turn's model, D-017" : "undecided turn keeps the previous turn's model, §5 10b"})`)
      }
      return yield* next({ ...e, model: keep })
    }
    state.lastAnswers = null

    const change: { model?: string; effort?: Effort } = {}
    const effort = mainEffortFor(decision, { mainEffort: e.effort }, config.policy)
    if (effort) change.effort = effort
    // §5 10a: the main model for this turn (routeMainModel; the D-013 guard keeps hard turns on the user's model)
    const model = mainModelFor(decision, { mainModel: e.model, mainEffort: e.effort }, config.policy)
    if (model) change.model = model
    state.applied = Object.keys(change).length > 0 ? change : null
    await notePrevMainModel($, state, change.model ?? e.model ?? null, sticky)
    if (config.logDecisions) {
      $.ui.status(config.logStyle === 'technical' ? describeStatus(decision, effort) : plainStatus(decision, effort, config.locale))
    }
    if (state.applied && config.logDecisions) {
      const what = [change.model && `model ${change.model}`, change.effort && `effort ${change.effort}`]
        .filter(Boolean)
        .join(', ')
      // The decision line already says "(추론 high)" for a turn that stays here;
      // an effort change that only repeats it is not said twice. The numbers
      // line still has everything.
      const shown = { ...change }
      if (decision.placement === 'inline' && change.effort === decision.effort) delete shown.effort
      const technical = `main loop → ${what} (${decision.kind}, ${decision.placement})`
      if (Object.keys(shown).length > 0) say($, config, mainLoopText(shown, config.locale), technical)
      else if (config.logStyle !== 'plain') say($, config, '', technical)
    }
    return yield* next(state.applied ? { ...e, ...state.applied } : e)
  })

  // --- the desktop wrap-up question: what the user's next short approval will refer to (D-011)
  on('tool.call', { tool: WRAP_UP_TOOL }, async (_$, e, next) => {
    const ev = e as unknown as { ask?: unknown; actions?: unknown; input?: { ask?: unknown; actions?: unknown } }
    const ask = typeof ev.ask === 'string' ? ev.ask : typeof ev.input?.ask === 'string' ? ev.input.ask : ''
    if (ask.trim()) {
      const actions = (Array.isArray(ev.actions) ? ev.actions : Array.isArray(ev.input?.actions) ? ev.input.actions : []) as { label?: unknown }[]
      const labels = actions.map((a) => (typeof a?.label === 'string' ? a.label : '')).filter(Boolean)
      state.lastOffer = `${ask.trim()}${labels.length ? ` (${labels.join(' / ')})` : ''}`.slice(0, OFFER_CHARS)
    }
    return next(e)
  })

  // --- subagents: roster roles only (D-016) ----------------------------------
  // Roster = the agents the policy's roles name (a domain pack may add its
  // own), plus anything under this plugin's prefix. Every other agent — a
  // built-in, the person's own, another plugin's — is not the router's: its
  // definition's model and effort, and its caller's, stand.
  //
  // The call's input is read, never rewritten: auto mode refuses a call whose
  // input a hook changed after the model wrote it. The hint tells the main
  // model which model and effort to write; the model is then set at the spawn,
  // which takes a full model id too. Effort has no spawn field, so a call that
  // leaves it out runs at the roster agent's own default.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (e.tool !== 'Agent' || !config.routeSubagents || !active) return next(e)
    if (e.subagent_type === 'fork') return next(e)
    const turn = state.turnDecision
    if (!isRoster(config, e.subagent_type ?? '') || !turn || !turn.role || turn.advisory) return next(e)
    if (!(await isEnabled($, config, state))) return next(e)
    // With enforceRoster off, a model the main model chose is kept.
    const model = config.enforceRoster || !e.model ? turn.model : e.model
    state.subagentCache.set(e.prompt, model)
    noteAgent($, state, e.tool_use_id, { what: 'applied', role: turn.role, model, effort: e.effort })
    return next(e)
  })

  // --- the band above the prompt: the last decision in words ---------------
  // Fail-open like everything here: a tree that cannot be built is the
  // engine's own band (none), never a broken prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !config.showBand || config.mode === 'off') return next(e)
    let tree: RenderNode | null | undefined = null
    try {
      if ((await $.store.get(BAND_HIDDEN_KEY)) !== true) {
        const { Box, Text, Button } = $.ui.resolve(e)
        if (!(await isEnabled($, config, state))) {
          tree = (
            <Box>
              <Text dimColor>{offText(config.locale)}</Text>
            </Box>
          )
        } else {
          const ko = config.locale === 'ko'
          const last = await read($, band)
          const showNumbers = await read($, bandNumbers)
          const head = last
            ? bandText(last.decision, config.locale, last.shadow)
            : readyText({ version: PLUGIN_VERSION, provider: config.provider, mode: config.mode }, config.locale)
          const d = last?.decision ?? null
          // Theme keys, so the band follows the person's theme: `warning` for a
          // risky action that waits for a yes, `suggestion` for work that left
          // this conversation, dim for what stayed.
          const color = d && !last?.shadow ? (d.confirm ? 'warning' : d.placement === 'inline' ? undefined : 'suggestion') : undefined
          const line = (
            <Box>
              <Text color={color} dimColor={color === undefined}>{head}</Text>
              <Text> </Text>
              <Button key="numbers" label={ko ? '숫자' : 'numbers'} dimColor onPress={() => update($, bandNumbers, (n) => !n)} />
              <Text> </Text>
              <Button key="hide" label={ko ? '숨기기' : 'hide'} dimColor onPress={() => setBandHidden($, true)} />
            </Box>
          )
          tree =
            showNumbers && last ? (
              <Box flexDirection="column">
                {line}
                <Text dimColor>{last.numbers}</Text>
              </Box>
            ) : (
              line
            )
        }
      }
    } catch {
      tree = null
    }
    return tree ?? next(e)
  })

  // --- an Agent call's row: what the router did to it ----------------------
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== 'Agent') return next(e)
    const note = state.agentNotes.get(e.props.tool_use_id)
    if (!note) return next(e)
    const row = await next(e)
    try {
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          <Text dimColor>{agentNoteText(note, config.locale)}</Text>
        </Box>
      )
    } catch {
      return row
    }
  })

  // The spawn of a roster Agent call noted above: set the decision's model.
  // Spawns of any other agent, and spawns no noted call made (a workflow's
  // agent(), another plugin's $.agent.spawn), are left as they are. A fork
  // inherits its parent's model; a resume keeps the one it started on.
  on('agent.spawn', async ($, e, next) => {
    if (!config.routeSubagents || !active || e.fork || e.resume) return next(e)
    const model = state.subagentCache.get(e.prompt)
    if (model === undefined || !isRoster(config, e.subagentType)) return next(e)
    state.subagentCache.delete(e.prompt)
    if (e.model === model || !(await isEnabled($, config, state))) return next(e)
    if (e.model && config.logDecisions) {
      say($, config, agentNoteText({ what: 'applied', model }, config.locale), `${e.subagentType} → ${model} (decision for this turn; the call asked for ${e.model})`)
    }
    return next({ ...e, model })
  })
}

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
 *   tool.call      sets model/effort on Agent calls: the decision's for a
 *   (Agent)        roster role, a fresh classification for any other agent
 *                                                                 routeSubagents
 *   agent.spawn    sets the model of spawns no Agent call made (workflows)
 *   /jao           status · on · off · last · stats
 *
 * Modes (option `mode`): `active` applies decisions; `shadow` classifies and
 * records them but changes nothing, for measuring before trusting; `off`
 * does nothing. With `recordStats` on, every classification appends one line
 * of labels and numbers (never the user's text) to a JSONL ledger under the
 * Claude config folder, so decisions can be audited and thresholds tuned.
 *
 * Safeguards: the main loop's model is never changed by default (switching
 * models mid-session invalidates the prompt cache); a classifier that fails
 * `breakerLimit` times in a row is not called again this session
 * (passthrough); at most `maxSubagentRoutesPerTurn` non-roster Agent calls
 * are reclassified per turn; a resumed agent keeps its model.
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
import type { EngineInterface, Register } from 'claude-code'
import { DEFAULT_POLICY, INTENTS, SPEC_VERSION } from './generated'
import { DEFAULT_BASE_URL, DEFAULT_MODEL, builtinAnswers, endpoint, parseAnswers, requestBody, requestHeaders } from './jev'
import {
  KINDS,
  bareCommand,
  breaker,
  decide,
  describeDecision,
  describeStatus,
  fnv1a,
  hintText,
  ledgerRow,
  mainEffortFor,
  parseMode,
  pendingDecisions,
  recentFrom,
} from './policy'
import type { Answers, Decision, Effort, IntentSet, LedgerRow, Locale, Mode, Policy } from './types'

const TAG = '[jao]'
const ROSTER_PREFIX = 'jao-orchestrator:'
const CONTEXT_CHARS = 160
const LEDGER_MAX_LINES = 5000

/**
 * The Agent tool's `model` parameter takes only these aliases, and a tool.call
 * rewrite is checked against the tool's schema. A tier configured as a full
 * model id (`claude-opus-5-5`) is therefore not written there; `agent.spawn`,
 * which takes an alias or an id, applies it instead.
 */
const AGENT_MODELS = ['haiku', 'sonnet', 'opus', 'fable'] as const
type AgentModel = (typeof AGENT_MODELS)[number]

function asAgentModel(model: string): AgentModel | undefined {
  return (AGENT_MODELS as readonly string[]).includes(model) ? (model as AgentModel) : undefined
}

interface Config {
  /** Resolved backend; `resolveBackend` may lift `builtin` to `typesafe` from the environment. */
  provider: 'typesafe' | 'builtin'
  /** The `provider` option as given: `auto`, `typesafe` or `builtin`. */
  forced: string
  apiKey: string
  url: string
  jevModel: string
  timeoutMs: number
  locale: Locale
  intents: IntentSet
  /** Hash of the question set actually sent, for the ledger. */
  specHash: string
  mode: Mode
  recordStats: boolean
  ledgerPath: string
  breakerLimit: number
  maxSubagentRoutesPerTurn: number
  routeMainEffort: boolean
  routeMainModel: boolean
  routeSubagents: boolean
  enforceRoster: boolean
  injectHints: boolean
  hintInline: boolean
  contextWindow: number
  logDecisions: boolean
  policy: Policy
}

/** What the module keeps between hooks. Single slots: main-loop turns run one at a time. */
interface State {
  /** Read from $.store once per process; /jao on|off writes both. */
  enabled: boolean | null
  /** Whether TYPESAFE_API_KEY has been looked up in the environment. */
  envChecked: boolean
  announced: boolean
  turnDecision: Decision | null
  appliedTurnId: string | undefined
  applied: { model?: string; effort?: Effort } | null
  /** Non-roster Agent calls reclassified in the current turn. */
  routesThisTurn: number
  recentDecisions: string[]
  subagentCache: Map<string, { model: string; effort: Effort }>
  breaker: ReturnType<typeof breaker>
  /** The ledger file once its folder is known; '' until resolved, null when unavailable. */
  ledgerFile: string | null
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
  const routeMainModel = flag('routeMainModel', false)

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
    main: { ...DEFAULT_POLICY.main, routeEffort: routeMainEffort, routeModel: routeMainModel },
  }

  const intents = INTENTS[locale]
  return {
    provider,
    forced,
    apiKey,
    url: endpoint(text('typesafeBaseUrl', DEFAULT_BASE_URL)),
    jevModel: text('typesafeModel', DEFAULT_MODEL),
    timeoutMs: number('timeoutMs', 1200),
    locale,
    intents,
    specHash: fnv1a(JSON.stringify(intents.questions)),
    mode: parseMode(options.mode),
    recordStats: flag('recordStats', false),
    ledgerPath: text('ledgerPath', ''),
    breakerLimit: Math.max(1, Math.floor(number('breakerLimit', 3))),
    maxSubagentRoutesPerTurn: Math.max(0, Math.floor(number('maxSubagentRoutesPerTurn', 4))),
    routeMainEffort,
    routeMainModel,
    routeSubagents: flag('routeSubagents', true),
    enforceRoster: flag('enforceRoster', true),
    injectHints: flag('injectHints', true),
    hintInline: flag('hintInline', false),
    contextWindow: Math.max(0, Math.floor(number('contextWindow', 4))),
    logDecisions: flag('logDecisions', true),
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
  $.ui.log(
    `${TAG} JAO ${SPEC_VERSION} ready · ${config.locale} · ${config.mode} · ${backend} · routing ${switches.join(', ') || 'nothing'}${config.recordStats ? ' · ledger on' : ''}`,
  )
}

/** One classification: Jev when a key is set, else the engine's classifier. Null on any failure; none at all once the breaker is open. */
async function classify(
  $: EngineInterface,
  config: Config,
  state: State,
  request: string,
  recent: readonly string[],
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
      const response = await Promise.race([
        $.http.fetch(config.url, {
          method: 'POST',
          headers: requestHeaders(config.apiKey),
          body: requestBody(config.intents, config.jevModel, request, recent),
        }),
        $.clock.sleep(config.timeoutMs),
      ])
      if (!response) return fail(`classification passed ${config.timeoutMs}ms`)
      if (!response.ok) return fail(`jev responded ${response.status}`)
      const answers = parseAnswers(response.text)
      if (!answers) return fail('jev answered in an unexpected shape')
      state.breaker.succeeded()
      return answers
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

function remember(state: State, line: string): void {
  state.recentDecisions.push(line)
  if (state.recentDecisions.length > 8) state.recentDecisions.shift()
}

function statusText(config: Config, state: State, enabled: boolean): string {
  const p = config.policy
  const last = state.recentDecisions[state.recentDecisions.length - 1]
  return [
    `JAO ${SPEC_VERSION} · ${enabled ? 'on' : 'off'} · mode ${config.mode} · locale ${config.locale} · question set ${config.specHash}`,
    `backend: ${config.provider === 'typesafe' ? `typesafe ${config.url} (${config.jevModel})` : 'built-in classifier (advisory only)'}${state.breaker.open ? ' · BREAKER OPEN (passthrough; /jao on resets)' : ''}`,
    `tiers: fast=${p.tiers.fast} balanced=${p.tiers.balanced} deep=${p.tiers.deep} apex=${p.tiers.apex}${p.apexEnabled ? '' : ' (off)'}`,
    `switches: mainEffort=${config.routeMainEffort} mainModel=${config.routeMainModel} subagents=${config.routeSubagents} enforceRoster=${config.enforceRoster} hints=${config.injectHints} contextWindow=${config.contextWindow} maxSubagentRoutesPerTurn=${config.maxSubagentRoutesPerTurn}`,
    `ledger: ${config.recordStats ? (state.ledgerFile || '(resolved on first write)') : 'off (recordStats)'}`,
    last ? `last: ${last}` : 'last: none yet',
  ].join('\n')
}

export const register: Register = (on, options) => {
  const config = readConfig(options)
  const pending = pendingDecisions()
  const state: State = {
    enabled: null,
    envChecked: false,
    announced: false,
    turnDecision: null,
    appliedTurnId: undefined,
    applied: null,
    routesThisTurn: 0,
    recentDecisions: [],
    subagentCache: new Map(),
    breaker: breaker(config.breakerLimit),
    ledgerFile: '',
  }
  const active = config.mode === 'active'

  // --- /jao ----------------------------------------------------------------
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'jao',
        description: 'JAO router: status, on, off, last decisions, stats',
        argumentHint: '[status|on|off|last|stats]',
      })
    } catch {
      // an engine without command registration still routes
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
      return { text: `${TAG} routing ${state.enabled ? 'on' : 'off'}${config.mode === 'off' ? ' (mode is off in options; nothing runs until it is active or shadow)' : ''}` }
    }
    if (arg === 'last') {
      return { text: state.recentDecisions.length ? state.recentDecisions.join('\n') : `${TAG} no decisions yet` }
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
    // A slash command runs its own skill; a meta delivery is not the user's
    // request; an empty text has nothing to classify. None of them is routed,
    // and the null put keeps an earlier prompt's decision from reaching them.
    if (e.command || e.isMeta || !e.text.trim() || bareCommand(e.text)) {
      pending.put(null)
      return next(e)
    }

    const startedAt = await $.clock.now()
    const recent = await readRecent($, config)
    const answers = await classify($, config, state, e.text, recent)
    const decision = answers ? decide(answers, config.policy) : null
    const ms = (await $.clock.now()) - startedAt

    // In shadow mode the decision is recorded and logged but never applied:
    // the turn runs as the engine built it.
    pending.put(active ? decision : null)
    const line = `${describeDecision(decision, ms)}${active ? '' : ' · shadow'}`
    remember(state, line)
    if (config.logDecisions) $.ui.log(`${TAG} ${line}`)

    const hint = active && decision && config.injectHints ? hintText(decision, config.locale, config.policy, config.hintInline) : null
    if (config.recordStats) {
      await appendLedger($, config, state, ledgerRow({
        now: startedAt, mode: config.mode, provider: config.provider, specHash: config.specHash,
        policyVersion: config.policy.version, prompt: e.text, recent: recent.length, classifyMs: ms, decision, hinted: hint !== null,
      }))
    }
    if (!decision) return next(e)
    return next(hint ? { ...e, context: [...(e.context ?? []), hint] } : e)
  })

  // --- the main loop's effort for the turn ---------------------------------
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)

    // Every request after the first reuses what the turn settled on, so the
    // effort does not change under the turn's own tool loop.
    if (e.index > 0 && e.turnId === state.appliedTurnId) {
      return yield* next(state.applied ? { ...e, ...state.applied } : e)
    }

    const decision = pending.take()
    state.appliedTurnId = e.turnId
    state.applied = null
    state.turnDecision = decision
    state.routesThisTurn = 0
    if (!decision) return yield* next(e)

    const change: { model?: string; effort?: Effort } = {}
    const effort = mainEffortFor(decision, { mainEffort: e.effort }, config.policy)
    if (effort) change.effort = effort
    if (config.routeMainModel && !decision.advisory && decision.placement === 'inline' && decision.model !== e.model) {
      change.model = decision.model
    }
    state.applied = Object.keys(change).length > 0 ? change : null
    if (config.logDecisions) $.ui.status(describeStatus(decision, effort))
    if (state.applied && config.logDecisions) {
      const what = [change.model && `model ${change.model}`, change.effort && `effort ${change.effort}`]
        .filter(Boolean)
        .join(', ')
      $.ui.log(`${TAG} main loop → ${what} (${decision.kind}, ${decision.placement})`)
    }
    return yield* next(state.applied ? { ...e, ...state.applied } : e)
  })

  // --- subagents: the decision for roster roles, a fresh classification otherwise
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (e.tool !== 'Agent' || !config.routeSubagents || !active) return next(e)
    if (e.subagent_type === 'fork') return next(e)
    if (!(await isEnabled($, config, state))) return next(e)

    const change: { model?: AgentModel; effort?: Effort } = {}
    const type = e.subagent_type ?? ''
    const turn = state.turnDecision

    // Roster = the agents the policy's roles name (a domain pack may add its
    // own), plus anything under this plugin's prefix.
    const roster = type.startsWith(ROSTER_PREFIX) || Object.values(config.policy.roles).some((r) => r.agent === type)
    if (roster && turn && turn.role && !turn.advisory) {
      // The main model took the hint: pin the decision's model and effort on
      // the roster agent. With enforceRoster off, only fill what was left out.
      const model = asAgentModel(turn.model)
      if (model && (config.enforceRoster || !e.model) && e.model !== model) change.model = model
      if ((config.enforceRoster || !e.effort) && e.effort !== turn.effort) change.effort = turn.effort
      // agent.spawn reads the cache for a tier configured as a full model id
      state.subagentCache.set(e.prompt, { model: turn.model, effort: turn.effort })
      if (Object.keys(change).length === 0) return next(e)
      if (config.logDecisions) $.ui.log(`${TAG} ${type} → ${turn.model}/${turn.effort} (decision for this turn)`)
      return next({ ...e, ...change })
    }

    // Any other subagent: classify its own task and fill what the caller left
    // out. An explicit model or effort from the caller is respected, and a
    // turn reclassifies at most maxSubagentRoutesPerTurn of them.
    if (e.model && e.effort) return next(e)
    if (state.routesThisTurn >= config.maxSubagentRoutesPerTurn) {
      if (config.logDecisions && state.routesThisTurn === config.maxSubagentRoutesPerTurn) {
        $.ui.log(`${TAG} ${config.maxSubagentRoutesPerTurn} subagents routed this turn; leaving the rest alone`)
      }
      state.routesThisTurn += 1
      return next(e)
    }
    state.routesThisTurn += 1
    const startedAt = await $.clock.now()
    const answers = await classify($, config, state, e.prompt, [])
    const decision = answers ? decide(answers, config.policy) : null
    if (!decision || decision.advisory) {
      if (config.logDecisions && decision?.advisory) {
        $.ui.log(`${TAG} ${type || 'subagent'}: built-in classifier only; leaving it alone`)
      }
      return next(e)
    }
    const model = asAgentModel(decision.model)
    if (!e.model && model) change.model = model
    if (!e.effort) change.effort = decision.effort
    state.subagentCache.set(e.prompt, { model: decision.model, effort: decision.effort })
    if (Object.keys(change).length === 0) return next(e)
    if (config.logDecisions) {
      const ms = (await $.clock.now()) - startedAt
      const conf = decision.kindConf === null ? 'n/a' : decision.kindConf.toFixed(2)
      $.ui.log(`${TAG} ${type || 'subagent'} → ${decision.model}/${decision.effort} (${decision.kind} ${conf}, ${Math.round(ms)}ms)`)
    }
    return next({ ...e, ...change })
  })

  // Spawns that no Agent tool call made (a workflow's agent(), another
  // plugin's $.agent.spawn) reach only this event. A fork inherits its
  // parent's model; a resume keeps the one it started on.
  on('agent.spawn', async ($, e, next) => {
    if (!config.routeSubagents || !active || e.fork || e.resume) return next(e)
    if (!(await isEnabled($, config, state))) return next(e)
    // A tool.call rewrite could only write an alias; a tier configured as a
    // full model id reaches the spawn through the cache. An alias already on
    // the spawn, or a caller's own model, is kept.
    const cached = state.subagentCache.get(e.prompt)
    if (cached) {
      if (!e.model && cached.model !== e.parentModel) return next({ ...e, model: cached.model })
      return next(e)
    }
    if (e.model) return next(e)
    const answers = await classify($, config, state, e.prompt, [])
    const decision = answers ? decide(answers, config.policy) : null
    if (!decision || decision.advisory) return next(e)
    if (config.logDecisions) $.ui.log(`${TAG} ${e.subagentType} → ${decision.model} (${decision.kind})`)
    return next({ ...e, model: decision.model })
  })
}

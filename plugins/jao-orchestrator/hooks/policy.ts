/**
 * jao-orchestrator — pure decision logic (JAO-SPEC §5, §6.1).
 *
 * No `$` and no I/O here. `decide` turns the classifier's answers into a
 * placement, a role, a tier and an effort; `mainEffortFor` gates the main
 * loop's effort change against the asymmetric confidence thresholds;
 * `hintText` renders the hidden context block the main model reads.
 *
 * Every step is numbered as in the spec so the two implementations (this
 * file and eval/run_eval.py) can be compared line by line. Both must pass
 * spec/vectors.json.
 */
import { ROLE_WHEN_ORDER } from './types'
import type { Answers, Decision, Effort, Flags, Kind, KindRule, LedgerRow, Locale, Mode, Policy, Tier } from './types'

export const KINDS: readonly Kind[] = ['chat', 'lookup', 'edit', 'build', 'analyze', 'research', 'plan', 'operate']

export const EFFORT_ORDER: readonly Effort[] = ['low', 'medium', 'high', 'xhigh']

export function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value)
}

/** A kind rule's role overrides, with the legacy `proseRole` read as `roleWhen.prose`. */
export function roleWhenOf(rule: KindRule): NonNullable<KindRule['roleWhen']> {
  return rule.proseRole && !rule.roleWhen?.prose ? { ...rule.roleWhen, prose: rule.proseRole } : (rule.roleWhen ?? {})
}

/** The agent to fall back on when a decision has none: the `worker` role, else the policy's first role. */
export function fallbackAgent(policy: Policy): string | null {
  return (policy.roles.worker ?? Object.values(policy.roles)[0])?.agent ?? null
}

/**
 * Where a reasoning level sits on the ladder, or null when it cannot be
 * placed (a number, an absent level). `max` ranks above every rung the
 * router can ask for.
 */
export function effortRank(effort: string | number | undefined, order: readonly Effort[] = EFFORT_ORDER): number | null {
  if (typeof effort !== 'string') return null
  if (effort === 'max') return order.length
  const index = order.indexOf(effort as Effort)
  return index === -1 ? null : index
}

function higherEffort(a: Effort, b: Effort, order: readonly Effort[]): Effort {
  return order.indexOf(a) >= order.indexOf(b) ? a : b
}

/** Moves a tier up or down the ladder, never above `deep` unless apex is enabled. */
function shiftTier(tier: Tier, by: number, policy: Policy): Tier {
  const order = policy.tierOrder
  const top = policy.apexEnabled ? order.length - 1 : Math.max(0, order.indexOf('deep'))
  const index = Math.min(top, Math.max(0, order.indexOf(tier) + by))
  return order[index] ?? tier
}

function tierAtLeast(tier: Tier, floor: Tier, policy: Policy): Tier {
  return policy.tierOrder.indexOf(tier) >= policy.tierOrder.indexOf(floor) ? tier : floor
}

/**
 * JAO-SPEC §5 steps 1-9 and 11. Returns null for "no decision" (fail-open):
 * an unknown kind, or a kind confidence under the policy's floor.
 *
 * `floor(depth + 0.5)` rather than `round`: languages disagree on how .5
 * rounds (Python rounds half to even), and the Python runner must agree
 * with this file on every vector.
 */
export function decide(answers: Answers, policy: Policy): Decision | null {
  // 1. no kind, or not sure enough of it → leave the request alone
  if (!isKind(answers.kind)) return null
  const advisory = answers.kindConf === null
  if (!advisory && (answers.kindConf as number) < policy.thresholds.minKindConfidence) return null

  const t = policy.thresholds
  const depth = answers.depth

  // 2. flags
  const flags: Flags = {
    heavy: (answers.heavy ?? 0) >= t.heavy,
    risky: (answers.risky ?? 0) >= t.risky,
    prose: (answers.prose ?? 0) >= t.prose,
    offTopic: answers.continuity !== null && answers.continuity < t.offTopic,
    deep: depth !== null && depth >= t.depthUp,
    shallow: depth !== null && depth <= t.depthDown,
  }

  // 3. base rule
  const base = policy.kinds[answers.kind]
  let placement = base.placement
  let tier = base.tier
  let role = base.role
  let effort: Effort = base.effort
  if (depth !== null && answers.depthConf !== null && answers.depthConf >= t.minDepthConfidence) {
    const ladder = policy.modifiers.depth.effortByScore
    const index = Math.min(ladder.length - 1, Math.max(0, Math.floor(depth + 0.5)))
    effort = ladder[index] ?? base.effort
  }

  // 4. role overrides: the first true of prose → heavy → deep → offTopic that the rule names (only one applies)
  const when = roleWhenOf(base)
  const hit = ROLE_WHEN_ORDER.find((key) => flags[key] && when[key])
  if (hit) role = when[hit] ?? role

  // 5. kind-specific delegation conditions
  if (base.delegateWhen.some((flag) => flags[flag])) placement = 'delegate'

  // 6. topic shift
  if (flags.offTopic) {
    const off = policy.modifiers.offTopic
    if (off.substantialKinds.includes(answers.kind) && !flags.shallow) placement = off.substantialPlacement
    else if (off.lightKinds.includes(answers.kind)) placement = off.lightPlacement
  }

  // 7. depth moves the tier
  if (flags.deep) tier = shiftTier(tier, +1, policy)
  else if (flags.shallow) tier = shiftTier(tier, -1, policy)

  // 8. irreversible execution: deep tier, real reasoning, main loop, confirmation
  let confirm = false
  if (flags.risky) {
    const rule = policy.modifiers.risky
    tier = tierAtLeast(tier, rule.tier, policy)
    effort = higherEffort(effort, rule.minEffort, policy.effortOrder)
    placement = rule.placement
    confirm = rule.confirm
  }

  // 9. some kinds never leave the main loop
  if (base.neverDelegate) placement = 'inline'

  // A role names who to delegate to; inline work has no one to delegate to.
  // (`session` keeps its role: it is the fallback when the user stays here.)
  if (placement === 'inline') role = null

  // 11. the subagent's model and agent type
  // A role the policy does not define cannot be spawned: no role, no agent (fail-open).
  // Nobody to delegate to means no delegation: the turn stays inline rather than
  // going to a substitute the policy author did not name.
  const unknownRole = role && !policy.roles[role] ? role : undefined
  if (unknownRole) {
    role = null
    if (placement === 'delegate' || placement === 'background') placement = 'inline'
  }
  const agent = role ? (policy.roles[role]?.agent ?? null) : null
  return {
    kind: answers.kind,
    kindConf: answers.kindConf,
    advisory,
    depth,
    depthConf: answers.depthConf,
    flags,
    placement,
    role,
    agent,
    ...(unknownRole ? { unknownRole } : {}),
    tier,
    model: policy.tiers[tier],
    effort,
    confirm,
    raw: answers,
  }
}

/**
 * JAO-SPEC §5 step 10: the main loop's effort for this turn, or null to
 * leave it as it is.
 *
 * On a delegation turn the main model only writes a brief and relays a
 * summary, so it drops to `main.delegateEffort`; the gate is the kind
 * confidence. On an inline turn it takes the decided effort; the gate is the
 * depth confidence, since that is what the level came from. Spending less
 * needs more confidence than spending more, because the two mistakes do not
 * cost the same. A classifier without confidence may only raise.
 */
export function mainEffortFor(
  decision: Decision,
  current: { mainEffort?: string | number },
  policy: Policy,
): Effort | null {
  if (!policy.main.routeEffort) return null
  // A numeric effort is the caller's own scale, not this ladder; leave it.
  if (typeof current.mainEffort === 'number') return null

  const delegating = decision.placement === 'delegate' || decision.placement === 'background'
  const wanted: Effort = delegating ? policy.main.delegateEffort : decision.effort
  const confidence = delegating ? decision.kindConf : decision.depthConf

  const currentRank = effortRank(current.mainEffort, policy.effortOrder)
  const wantedRank = policy.effortOrder.indexOf(wanted)
  if (currentRank !== null && wantedRank === currentRank) return null
  const isDowngrade = currentRank !== null && wantedRank < currentRank
  if (confidence === null) return isDowngrade ? null : wanted
  const bar = isDowngrade ? policy.thresholds.minDowngradeConfidence : policy.thresholds.minUpgradeConfidence
  return confidence >= bar ? wanted : null
}

const f2 = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(2))
const f1 = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(1))

/** The first line of every hint and log: what the classifier said, numbers only, never the user's text. */
export function summaryLine(decision: Decision): string {
  const r = decision.raw
  return `kind=${decision.kind}(${f2(decision.kindConf)}) depth=${f1(decision.depth)} heavy=${f2(r.heavy)} risky=${f2(r.risky)} prose=${f2(r.prose)} continuity=${f2(r.continuity)}`
}

/**
 * JAO-SPEC §6.1: the hidden context block attached to the prompt. The model
 * reads it; the user never sees it. Null when nothing needs saying (an
 * inline decision without a confirmation, unless `includeInline`).
 *
 * The text is a recommendation on purpose: the model may decline it with a
 * one-line reason. That is the safety net for a misclassification.
 */
export function hintText(decision: Decision, locale: Locale, policy: Policy, includeInline = false): string | null {
  const ko = locale === 'ko'
  const lines = [`[JAO] ${summaryLine(decision)}`]
  const max = policy.handback.maxLines

  switch (decision.placement) {
    case 'delegate':
    case 'background': {
      const bg = decision.placement === 'background'
      const agent = decision.agent ?? fallbackAgent(policy)
      const call = `subagent_type="${agent}", model="${decision.model}", effort="${decision.effort}"${bg ? ', run_in_background=true' : ''}`
      lines.push(
        ko
          ? `배치: ${decision.placement} → ${agent} (model=${decision.model}, effort=${decision.effort})`
          : `placement: ${decision.placement} → ${agent} (model=${decision.model}, effort=${decision.effort})`,
      )
      lines.push(
        ko
          ? `지침: 메인 컨텍스트를 아끼기 위해 이 작업을 위임하세요. Agent 도구에 ${call} 를 지정해 작업 전체를 맡기고, 결과 요약(${max}줄 이내)만 받아 사용자 말투로 전달하세요. 브리프에는 목표·꼭 필요한 맥락(파일은 경로로)·완료 기준·반환 형식을 담습니다.${bg ? ' 결과를 기다리지 말고 다른 일을 계속하세요.' : ''} 위임이 부적절하다고 판단되면 이유를 한 줄로 밝히고 직접 처리하세요.`
          : `guidance: delegate this task to protect the main context. Call the Agent tool with ${call}, hand over the whole task, and relay only its summary (at most ${max} lines) in your own words. The brief carries the goal, the context that is strictly needed (files as paths), the completion criteria and the return format.${bg ? ' Do not wait for it; keep working on other things.' : ''} If delegating is the wrong call, say why in one line and do it yourself.`,
      )
      break
    }
    case 'session': {
      const fallback = decision.agent ?? fallbackAgent(policy)
      lines.push(
        ko
          ? `배치: session — 주제가 바뀐 것으로 보입니다(연속성 ${f2(decision.raw.continuity)}). 메인 컨텍스트 보호를 위해 이 작업은 새 세션에서 진행하길 권하세요(세션 도구가 있으면 제안 카드로, 없으면 새 터미널의 claude 또는 /clear 를 권하는 한 줄). 사용자가 여기서 계속하길 원하면 ${fallback} (model=${decision.model}, effort=${decision.effort}) 에 위임해 처리하세요.`
          : `placement: session — this looks like a topic change (continuity ${f2(decision.raw.continuity)}). To protect the main context, suggest doing it in a new session (a session offer card where a session tool exists, otherwise one line suggesting a new claude terminal or /clear). If the user wants to stay here, delegate to ${fallback} (model=${decision.model}, effort=${decision.effort}).`,
      )
      break
    }
    case 'inline': {
      if (decision.confirm) {
        lines.push(
          ko
            ? `배치: inline (effort=${decision.effort}) — 되돌리기 어려운 실행으로 분류됨(risky ${f2(decision.raw.risky)}). 실행 전에 무엇이 바뀌는지와 되돌릴 방법을 밝히고 사용자의 명시적 확인을 받으세요. 서브에이전트에 위임하지 마세요.`
            : `placement: inline (effort=${decision.effort}) — classified as hard-to-reverse execution (risky ${f2(decision.raw.risky)}). Before acting, state what changes and how to undo it, and get the user's explicit confirmation. Do not delegate it.`,
        )
      } else if (!includeInline) {
        return null
      } else {
        lines.push(ko ? `배치: inline (effort=${decision.effort})` : `placement: inline (effort=${decision.effort})`)
      }
      break
    }
  }
  if (decision.advisory) {
    lines.push(ko ? '(내장 분류기 결과, 신뢰도 없음 — 권고만)' : '(built-in classifier, no confidence — advisory only)')
  }
  return lines.join('\n')
}

/** One log line per decision: what was decided and how long the classifier took. */
export function describeDecision(decision: Decision | null, ms: number | null): string {
  const took = ms === null ? '' : ` · ${Math.round(ms)}ms`
  if (!decision) return `no decision${took}`
  const where =
    decision.role && decision.agent
      ? `${decision.placement} ${decision.role} (${decision.model}/${decision.effort})`
      : `${decision.placement} (${decision.tier}/${decision.effort})`
  const unknown = decision.unknownRole ? ` · unknown role ${decision.unknownRole}` : ''
  return `${summaryLine(decision)} → ${where}${unknown}${decision.confirm ? ' · confirm' : ''}${decision.advisory ? ' · advisory' : ''}${took}`
}

/** The persistent status line, short enough to sit beside the engine's own notices. */
export function describeStatus(decision: Decision | null, mainEffort: Effort | null): string {
  if (!decision) return 'jao · no decision'
  const target = decision.role ? `${decision.role} ${decision.model}/${decision.effort}` : `inline`
  const main = mainEffort ? ` · main ${mainEffort}` : ''
  return `jao · ${decision.kind} ${f2(decision.kindConf)} → ${decision.placement === 'inline' ? target : `${decision.placement} ${target}`}${main}`
}

/**
 * Whether a prompt is a slash command and nothing else (`/simplify`). The
 * classifier would see only a name, so such a turn is left alone.
 */
export function bareCommand(text: string): boolean {
  return /^\/[^\s/]+$/.test(text.trim())
}

/**
 * The `recent` state for the continuity question: the user's last `count`
 * requests, newest first, each cut to `chars` characters. Rows that only
 * carry tool results are not requests and are skipped.
 */
export function recentFrom(
  rows: readonly { role: string; text: string; toolResults?: readonly unknown[] }[],
  count: number,
  chars: number,
): string[] {
  if (count <= 0) return []
  const texts: string[] = []
  for (const row of rows) {
    if (row.role !== 'user') continue
    const text = row.text.trim()
    if (!text) continue
    if (row.toolResults && row.toolResults.length > 0 && !text) continue
    texts.push(text.length > chars ? `${text.slice(0, chars)}…` : text)
  }
  return texts.slice(-count).reverse()
}

/** FNV-1a 32-bit hash as 8 hex chars: enough to tell question-set versions and prompts apart in a ledger, never to recover them. */
export function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function parseMode(value: unknown): Mode {
  return value === 'shadow' || value === 'off' ? value : 'active'
}

export function ledgerRow(input: {
  now: number
  mode: Mode
  provider: 'typesafe' | 'builtin'
  specHash: string
  policyVersion: string
  prompt: string
  recent: number
  classifyMs: number
  decision: Decision | null
  hinted: boolean
}): LedgerRow {
  const d = input.decision
  const row: LedgerRow = {
    ts: new Date(input.now).toISOString(),
    v: 1,
    mode: input.mode,
    provider: input.provider,
    specHash: input.specHash,
    policyVersion: input.policyVersion,
    promptHash: fnv1a(input.prompt),
    promptChars: input.prompt.length,
    recent: input.recent,
    classifyMs: Math.round(input.classifyMs),
    decided: d !== null,
    hinted: input.hinted,
  }
  if (d) {
    Object.assign(row, {
      kind: d.kind, kindConf: d.kindConf, depth: d.depth, depthConf: d.depthConf,
      heavy: d.raw.heavy, risky: d.raw.risky, prose: d.raw.prose, continuity: d.raw.continuity,
      placement: d.placement, role: d.role, tier: d.tier, effort: d.effort, confirm: d.confirm,
    })
  }
  return row
}

/**
 * A circuit breaker for the classifier: after `limit` consecutive failures
 * the router stops calling it for the rest of the session (passthrough), so a
 * dead or misconfigured backend costs each turn nothing but one log line.
 * A success resets the count; `/jao on` closes the breaker again.
 */
export function breaker(limit: number): {
  failed(): boolean
  succeeded(): void
  reset(): void
  readonly open: boolean
  readonly failures: number
} {
  let failures = 0
  let open = false
  return {
    failed() {
      failures += 1
      if (failures >= limit) open = true
      return open
    },
    succeeded() {
      failures = 0
    },
    reset() {
      failures = 0
      open = false
    },
    get open() {
      return open
    },
    get failures() {
      return failures
    },
  }
}

/**
 * Holds a prompt's decision until the turn that reads that prompt starts.
 * When more than one prompt is waiting, `take` reports none: routing a turn
 * on another prompt's decision is worse than not routing it.
 */
export function pendingDecisions(): {
  put(decision: Decision | null): void
  take(): Decision | null
} {
  let held: Decision | null = null
  let waiting = 0
  return {
    put(decision) {
      waiting += 1
      held = waiting === 1 ? decision : null
    },
    take() {
      const decision = waiting === 1 ? held : null
      held = null
      waiting = 0
      return decision
    },
  }
}

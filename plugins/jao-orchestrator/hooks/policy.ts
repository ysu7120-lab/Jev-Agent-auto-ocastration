/**
 * jao-orchestrator — pure decision logic (JAO-SPEC §5, §6.1).
 *
 * No `$` and no I/O here. `decide` turns the classifier's answers into a
 * placement, a role, a tier and an effort; `mainEffortFor` gates the main
 * loop's effort change against the asymmetric confidence thresholds;
 * `mainModelFor` decides the main loop's model switch (§5 10a, D-013 guard);
 * `hintText` renders the hidden context block the main model reads.
 *
 * Every step is numbered as in the spec so the two implementations (this
 * file and eval/run_eval.py) can be compared line by line. Both must pass
 * spec/vectors.json.
 */
import { ROLE_WHEN_ORDER } from './types'
import type { Answers, Current, Decision, Effort, Flags, Kind, KindRule, LedgerRow, Locale, Mode, Policy, Tier } from './types'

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

/** The highest tier the policy may assign: apex when enabled, else deep (the same cap `shiftTier` uses). */
function topTier(policy: Policy): Tier {
  const order = policy.tierOrder
  return policy.apexEnabled ? (order[order.length - 1] ?? 'deep') : 'deep'
}

/**
 * The tier whose model alias the given model id names (`claude-opus-5-5` → deep,
 * `Fable 5.2` → apex, `opusplan` → deep). Highest tier wins when several match.
 * Null when the id names none of the policy's aliases.
 */
export function tierOfModel(model: string | null | undefined, policy: Policy): Tier | null {
  if (!model) return null
  const id = model.toLowerCase()
  for (let i = policy.tierOrder.length - 1; i >= 0; i--) {
    const tier = policy.tierOrder[i]
    if (tier && id.includes(policy.tiers[tier].toLowerCase())) return tier
  }
  return null
}

/**
 * JAO-SPEC §5 steps 1-9 and 11. Returns null for "no decision" (fail-open):
 * an unknown kind, or a kind confidence under the policy's floor.
 *
 * `floor(depth + 0.5)` rather than `round`: languages disagree on how .5
 * rounds (Python rounds half to even), and the Python runner must agree
 * with this file on every vector.
 */
export function decide(answers: Answers, policy: Policy, current?: Current): Decision | null {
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

  // 3a. (D-011 option) a kind's own delegate/background placement holds only for heavy requests;
  //     delegation that a flag triggers in steps 5-6 is unchanged.
  if (policy.modifiers.delegate?.baseRequiresHeavy && (placement === 'delegate' || placement === 'background') && !flags.heavy) {
    placement = 'inline'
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

  // 9a. D-010: a quality-upgrade role sits at or above the main model. When the
  // main model is already the top tier there is nothing to raise to, so the turn
  // stays inline and the main loop's effort goes up instead. Unknown main model →
  // the rule does not apply (fail-open).
  let mainIsTop = false
  const spec = role ? policy.roles[role] : undefined
  const mainTier = spec?.tierAtLeastMain ? tierOfModel(current?.mainModel, policy) : null
  if (spec && mainTier && (placement === 'delegate' || placement === 'background')) {
    const order = policy.tierOrder
    if (order.indexOf(mainTier) >= order.indexOf(topTier(policy))) {
      if (spec.whenMainIsTop) {
        placement = spec.whenMainIsTop.placement
        effort = higherEffort(effort, spec.whenMainIsTop.effort, policy.effortOrder)
        mainIsTop = true
      }
    } else {
      tier = tierAtLeast(tier, mainTier, policy)
    }
  }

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
    ...(mainIsTop ? { mainIsTop: true } : {}),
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

/**
 * JAO-SPEC §5 step 10a: the main loop's model for this inline turn, or null to
 * leave it as it is. Off unless `main.routeModel`.
 *
 * With `main.modelSwitchGuard` (D-013, default off) the switch only goes down
 * from the main's tier and never on a deep turn: a hard question is never
 * answered by a lesser model than the one the user chose, and raising is the
 * expert role's job (step 9a). Without the guard this is the pre-0.4 behaviour:
 * any inline turn whose tier differs from the main's switches, up or down.
 */
export function mainModelFor(decision: Decision, current: Current, policy: Policy): string | null {
  if (!policy.main.routeModel) return null
  if (decision.advisory || decision.placement !== 'inline') return null
  const guard = policy.main.modelSwitchGuard === true
  const mainTier = tierOfModel(current.mainModel, policy)
  if (mainTier === null) return guard ? null : decision.model
  if (mainTier === decision.tier) return null
  if (guard) {
    const order = policy.tierOrder
    if (order.indexOf(decision.tier) > order.indexOf(mainTier)) return null
    if (order.indexOf(decision.tier) >= order.indexOf('deep')) return null
  }
  return decision.model
}

/**
 * JAO-SPEC §5 step 10b (D-015, off unless `main.stickyModel`): the model an
 * UNDECIDED turn runs on. Without this an undecided turn falls back to the
 * main's model, and when the previous turn had switched down that return
 * rewrites the main model's whole cache (+$0.17 a turn in measurement v3,
 * 12 of 21 returns on turns that needed nothing above the cheap model).
 *
 * Keeps the previous turn's model only when (a) it was below the main's tier,
 * (b) the classifier's depth is known and under `stickyMaxDepth`, and (c) the
 * kept tier is at least `stickyFloorTier` (default balanced: a misread hard
 * question is answered by sonnet, never haiku). Unknown depth → null (fail-open
 * to the main's model). Returns the alias from P.tiers, or null for "as it is".
 */
export function stickyMainModel(answers: Answers | null, current: Current, policy: Policy): string | null {
  if (!policy.main.routeModel || policy.main.stickyModel !== true) return null
  const order = policy.tierOrder
  const base = tierOfModel(current.mainModel, policy)
  const prev = tierOfModel(current.prevMainModel, policy)
  if (base === null || prev === null) return null
  if (order.indexOf(prev) >= order.indexOf(base)) return null
  const depth = answers?.depth
  if (typeof depth !== 'number' || !Number.isFinite(depth)) return null
  if (depth >= (policy.main.stickyMaxDepth ?? 1.0)) return null
  const floor = policy.main.stickyFloorTier ?? 'balanced'
  const tier = order.indexOf(prev) < order.indexOf(floor) ? floor : prev
  if (order.indexOf(tier) >= order.indexOf(base)) return null
  return policy.tiers[tier]
}

/**
 * Whether a submission is somebody's request, by where it came from. A
 * background task's notification and an observer's report are deliveries, not
 * requests (D-017). An origin this build does not know is treated as a request,
 * which is what every origin was before.
 */
export function isRequestOrigin(kind: string | undefined): boolean {
  return kind !== 'task-notification' && kind !== 'observer' && kind !== 'observer-activity'
}

/**
 * D-017: the main model of a turn nobody asked for (a notification). It
 * continues the model the previous turn ran on when that is below the
 * session's own; otherwise null, and the turn runs as the engine built it.
 * Unlike §5 10b there is no depth test and no floor: the previous turn's
 * decision already chose that model for this piece of work.
 */
export function continuedMainModel(current: Current, policy: Policy): string | null {
  if (!policy.main.routeModel) return null
  const order = policy.tierOrder
  const base = tierOfModel(current.mainModel, policy)
  const prev = tierOfModel(current.prevMainModel, policy)
  if (base === null || prev === null) return null
  if (order.indexOf(prev) >= order.indexOf(base)) return null
  return policy.tiers[prev]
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
export function hintText(decision: Decision, locale: Locale, policy: Policy, includeInline = false, afterDelegate = false): string | null {
  const ko = locale === 'ko'
  const lines = [`[JAO] ${summaryLine(decision)}`]
  const max = policy.handback.maxLines

  switch (decision.placement) {
    case 'delegate':
    case 'background': {
      const bg = decision.placement === 'background'
      const agent = decision.agent ?? fallbackAgent(policy)
      const call = `subagent_type="${agent}", model="${decision.model}", effort="${decision.effort}"${bg ? ', run_in_background=true' : ''}`
      const relay = policy.handback.relayVerbatim === true
      const relayKo = relay
        ? `결과 요약(${max}줄 이내)만 받으세요. 핸드백이 ${max}줄 이내이고 사용자가 바로 읽어도 되는 글이면 다시 쓰지 말고 한 줄 머리말만 붙여 그대로 전달하세요.`
        : `결과 요약(${max}줄 이내)만 받아 사용자 말투로 전달하세요.`
      const relayEn = relay
        ? `take only its summary (at most ${max} lines); if the handback is within ${max} lines and fit for the user to read as is, do not rewrite it — relay it verbatim under a one-line lead-in.`
        : `relay only its summary (at most ${max} lines) in your own words.`
      lines.push(
        ko
          ? `배치: ${decision.placement} → ${agent} (model=${decision.model}, effort=${decision.effort})`
          : `placement: ${decision.placement} → ${agent} (model=${decision.model}, effort=${decision.effort})`,
      )
      lines.push(
        ko
          ? `지침: 메인 컨텍스트를 아끼기 위해 이 작업을 위임하세요. Agent 도구에 ${call} 를 지정해 작업 전체를 맡기고, ${relayKo} 브리프에는 목표·꼭 필요한 맥락(파일은 경로로)·완료 기준·반환 형식을 담습니다.${bg ? ' 결과를 기다리지 말고 다른 일을 계속하세요.' : ''} 위임이 부적절하다고 판단되면 이유를 한 줄로 밝히고 직접 처리하세요.`
          : `guidance: delegate this task to protect the main context. Call the Agent tool with ${call}, hand over the whole task, and ${relayEn} The brief carries the goal, the context that is strictly needed (files as paths), the completion criteria and the return format.${bg ? ' Do not wait for it; keep working on other things.' : ''} If delegating is the wrong call, say why in one line and do it yourself.`,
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
      } else if (afterDelegate) {
        // The previous request's hint told the model to delegate and is still
        // in the conversation; without a word here the model keeps following it.
        lines.push(
          ko
            ? `배치: inline (effort=${decision.effort}) — 이번 요청은 이 대화에서 직접 처리하세요. 앞선 요청에 붙었던 위임 지침은 그 요청에만 해당하며 이번 요청에는 적용되지 않습니다. 서브에이전트에 넘기지 마세요.`
            : `placement: inline (effort=${decision.effort}) — handle this request here yourself. The delegation guidance attached to an earlier request applied to that request only, not to this one. Do not hand it to a subagent.`,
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
  const top = decision.mainIsTop ? ' · main model is top' : ''
  return `${summaryLine(decision)} → ${where}${unknown}${top}${decision.confirm ? ' · confirm' : ''}${decision.advisory ? ' · advisory' : ''}${took}`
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
 * Whether a user-role row is something the person asked, as opposed to what
 * the engine writes in that role: a slash command's wrapper, a skill's body,
 * a system reminder, a task notification, a command's output. Those are not
 * requests, and comparing a question with them makes it look off-topic.
 */
export function isTypedRequest(text: string): boolean {
  const t = text.trimStart()
  if (/^<[a-z][a-z0-9-]*[\s>]/i.test(t)) return false
  if (t.startsWith('Base directory for this skill:')) return false
  if (t.startsWith('[Request interrupted')) return false
  return true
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
    if (!isTypedRequest(text)) continue
    texts.push(text.length > chars ? `${text.slice(0, chars)}…` : text)
  }
  return texts.slice(-count).reverse()
}

/**
 * Lays a partial policy (a vector's `policy` patch, an option block) over a
 * base: plain objects merge recursively, everything else replaces.
 */
export function mergePolicy(base: Policy, patch: unknown): Policy {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base
  const out: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    const current = out[key]
    const both =
      value !== null && typeof value === 'object' && !Array.isArray(value) &&
      current !== null && typeof current === 'object' && !Array.isArray(current)
    out[key] = both ? mergePolicy(current as Policy, value) : value
  }
  return out as unknown as Policy
}

/**
 * D-011: is this prompt a short approval of what the assistant just proposed?
 * Short (≤ maxChars), not a question, and starting with one of the locale's
 * cue words ("네", "진행", "yes", "go ahead"). A cue matches the first word
 * exactly, or the whole text as a phrase; a Korean cue of two or more
 * characters may also be a prefix of the first word ("시작하세요"), since
 * Korean verbs inflect — Latin cues never are ("go" is not "going").
 */
export function isApproval(text: string, cues: readonly string[], maxChars = 30): boolean {
  const t = text.trim().toLowerCase()
  if (!t || t.length > maxChars || t.includes('?') || t.includes('？') || cues.length === 0) return false
  const norm = t.replace(/^[\s,.!。，、~]+/, '')
  const first = norm.split(/[\s,.!。，、~]+/)[0] ?? ''
  return cues.some((cue) => {
    const c = cue.toLowerCase()
    const inflects = c.length >= 2 && /[^\x00-\x7f]/.test(c)
    return norm === c || norm.startsWith(`${c} `) || first === c || (inflects && first.startsWith(c))
  })
}

/** The tail of the assistant's last message — what a short approval refers to. */
export function lastAssistantTail(rows: readonly { role: string; text: string }[], chars: number): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    if (!row || row.role !== 'assistant') continue
    const text = row.text.trim()
    if (!text) continue
    return text.length > chars ? `…${text.slice(-chars)}` : text
  }
  return null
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
  offer?: boolean
  /** The classifier's answers, so a turn that failed open still records what it was almost. */
  answers?: Answers | null
  /** Classification samples averaged into `answers` (classifySamples), when more than one. */
  samples?: number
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
    ...(input.offer ? { offer: true } : {}),
    classifyMs: Math.round(input.classifyMs),
    decided: d !== null,
    hinted: input.hinted,
    ...(input.samples && input.samples > 1 ? { samples: input.samples } : {}),
  }
  if (d) {
    Object.assign(row, {
      kind: d.kind, kindConf: d.kindConf, depth: d.depth, depthConf: d.depthConf,
      heavy: d.raw.heavy, risky: d.raw.risky, prose: d.raw.prose, continuity: d.raw.continuity,
      placement: d.placement, role: d.role, tier: d.tier, effort: d.effort, confirm: d.confirm,
    })
  } else if (input.answers) {
    // Failed open under the confidence floor: keep the answers (a label and
    // numbers, never the text) so the ledger shows how close the turn came.
    const a = input.answers
    Object.assign(row, {
      ...(isKind(a.kind) ? { kind: a.kind } : {}),
      kindConf: a.kindConf, depth: a.depth, depthConf: a.depthConf,
      heavy: a.heavy, risky: a.risky, prose: a.prose, continuity: a.continuity,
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

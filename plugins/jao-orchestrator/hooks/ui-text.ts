/**
 * Every sentence a person reads from JAO, in one place: the decision line in
 * the transcript, the status line, the band above the prompt, the Agent row
 * note and the ready line. The wording is for someone who has never heard of
 * the plugin, so it names what happens (where the work runs, on which model)
 * and why, and keeps the numbers for `logStyle` technical|both and `/jao last`.
 *
 * Pure functions of a Decision and a locale. They never see the user's
 * prompt: the Decision carries labels and numbers only, so no sentence here
 * can contain the request's text.
 */
import type { Decision, Effort, Kind, Locale, Mode } from './types'

export type Provider = 'typesafe' | 'builtin'

/** The part of a Decision any sentence here reads: no `raw`, no prompt, only labels. */
export type DecisionView = Pick<
  Decision,
  'kind' | 'kindConf' | 'advisory' | 'flags' | 'placement' | 'role' | 'model' | 'effort' | 'confirm' | 'unknownRole' | 'mainIsTop'
>

/** The work's nature in a word a person recognises. */
export function kindLabel(kind: Kind, locale: Locale): string {
  const ko: Record<Kind, string> = {
    chat: '대화',
    lookup: '질문',
    edit: '수정',
    build: '만들기',
    analyze: '분석',
    research: '조사',
    plan: '설계',
    operate: '실행',
  }
  const en: Record<Kind, string> = {
    chat: 'chat',
    lookup: 'question',
    edit: 'edit',
    build: 'build',
    analyze: 'analysis',
    research: 'research',
    plan: 'planning',
    operate: 'action',
  }
  return (locale === 'ko' ? ko : en)[kind]
}

/** How sure the classifier was about the kind; null when the backend reports no confidence. */
export function confidenceLabel(conf: number | null, locale: Locale): string {
  const ko = locale === 'ko'
  if (conf === null) return ko ? '신뢰도 없음' : 'no confidence'
  if (conf >= 0.9) return ko ? '확실' : 'sure'
  if (conf >= 0.7) return ko ? '보통' : 'likely'
  return ko ? '낮음' : 'unsure'
}

/** The conditions that tipped the decision, only the true ones, in a fixed order. */
export function reasonList(decision: DecisionView, locale: Locale): string[] {
  const ko = locale === 'ko'
  const f = decision.flags
  const out: string[] = []
  if (f.heavy) out.push(ko ? '읽을 양이 많음' : 'a lot to read')
  if (f.offTopic) out.push(ko ? '대화 주제와 다름' : 'off the current topic')
  if (f.deep) out.push(ko ? '깊은 추론 필요' : 'needs deep reasoning')
  if (f.prose) out.push(ko ? '글 결과물' : 'a prose deliverable')
  if (f.risky) out.push(ko ? '되돌리기 어려운 실행' : 'hard to undo')
  if (decision.mainIsTop) out.push(ko ? '메인이 이미 최상위 모델이라 추론만 올림' : 'main model already top; raising effort instead')
  return out
}

/** Where the work runs, as a clause. */
export function placementText(decision: DecisionView, locale: Locale): string {
  const ko = locale === 'ko'
  const who = decision.role ?? (ko ? '서브에이전트' : 'a subagent')
  const tail = `${decision.model}/${decision.effort}`
  switch (decision.placement) {
    case 'inline':
      if (decision.confirm) {
        return ko
          ? `직접 처리, 실행 전 확인 요청 (추론 ${decision.effort})`
          : `handled here, confirm before running (effort ${decision.effort})`
      }
      return ko ? `이 대화에서 직접 처리 (추론 ${decision.effort})` : `handled here (effort ${decision.effort})`
    case 'delegate':
      return ko ? `${who} 에 위임 (${tail}), 요약만 받음` : `delegated to ${who} (${tail}), summary back`
    case 'background':
      return ko ? `${who} 를 백그라운드로 (${tail})` : `${who} in the background (${tail})`
    case 'session':
      return ko ? '새 세션 권고 (주제가 바뀜)' : 'new session suggested (topic changed)'
  }
}

/** `JAO · 실행(보통) → 이 대화에서 직접 처리 (추론 medium)` — the head shared by the log line and the band. */
export function decisionHead(decision: DecisionView, locale: Locale): string {
  return `JAO · ${kindLabel(decision.kind, locale)}(${confidenceLabel(decision.kindConf, locale)}) → ${placementText(decision, locale)}`
}

/**
 * The transcript line for one classification, in plain words. `provider` is
 * accepted so callers can pass the whole context; the built-in classifier
 * shows up through `decision.advisory`, which is what the sentence keys on.
 */
export function plainDecision(
  decision: DecisionView | null,
  ms: number | null,
  opts: { locale: Locale; shadow?: boolean; provider?: Provider },
): string {
  const ko = opts.locale === 'ko'
  const took = ms === null ? '' : ` · ${(ms / 1000).toFixed(1)}s`
  if (!decision) {
    return `${ko ? 'JAO · 일반 질문 → 평소대로 처리' : 'JAO · general question → handled as usual'}${took}`
  }
  // The transcript line is short: what kind of request, and where it runs only
  // when that is not "here". The confidence word and the reasons live in the
  // band and the numbers line (`reasonList`, `decisionHead`).
  const parts = [shortHead(decision, opts.locale)]
  if (opts.shadow) parts.push(ko ? '관찰만(적용 안 함)' : 'observe only (not applied)')
  if (decision.advisory) parts.push(ko ? '내장 분류기, 권고만' : 'built-in classifier, advice only')
  if (decision.unknownRole) {
    parts.push(ko ? `정책에 없는 역할 ${decision.unknownRole}` : `role ${decision.unknownRole} is not in the policy`)
  }
  return `${parts.join(' · ')}${took}`
}

/** `JAO · 분석(추론 high)` for a turn that stays here; `JAO · 조사 → scout 위임 (haiku/low)` for one that leaves. */
export function shortHead(decision: DecisionView, locale: Locale): string {
  const ko = locale === 'ko'
  const kind = kindLabel(decision.kind, locale)
  const who = decision.role ?? (ko ? '서브에이전트' : 'a subagent')
  const tail = `${decision.model}/${decision.effort}`
  switch (decision.placement) {
    case 'inline':
      if (decision.confirm) return ko ? `JAO · ${kind}(추론 ${decision.effort}) · 실행 전 확인` : `JAO · ${kind}(effort ${decision.effort}) · confirm first`
      return ko ? `JAO · ${kind}(추론 ${decision.effort})` : `JAO · ${kind}(effort ${decision.effort})`
    case 'delegate':
      return ko ? `JAO · ${kind} → ${who} 위임 (${tail})` : `JAO · ${kind} → ${who} (${tail})`
    case 'background':
      return ko ? `JAO · ${kind} → ${who} 백그라운드 (${tail})` : `JAO · ${kind} → ${who} in the background (${tail})`
    case 'session':
      return ko ? `JAO · ${kind} → 새 세션 권고` : `JAO · ${kind} → new session suggested`
  }
}

/** The persistent status line: short, one clause. */
export function plainStatus(decision: DecisionView | null, mainEffort: Effort | null, locale: Locale): string {
  const ko = locale === 'ko'
  if (!decision) return ko ? 'JAO · 대기' : 'JAO · idle'
  const tail = `${decision.model}/${decision.effort}`
  const who = decision.role ?? (ko ? '서브에이전트' : 'subagent')
  switch (decision.placement) {
    case 'inline':
      return `JAO · ${ko ? '직접 처리' : 'handled here'} · ${mainEffort ?? decision.effort}`
    case 'delegate':
      return ko ? `JAO · ${who} 위임 · ${tail}` : `JAO · delegated to ${who} · ${tail}`
    case 'background':
      return ko ? `JAO · ${who} 백그라운드 · ${tail}` : `JAO · ${who} in the background · ${tail}`
    case 'session':
      return ko ? 'JAO · 새 세션 권고' : 'JAO · new session suggested'
  }
}

export interface ReadySummary {
  version: string
  provider: Provider
  mode: Mode
}

/** The line said once when the router loads. */
export function readyText(summary: ReadySummary, locale: Locale): string {
  const ko = locale === 'ko'
  const backend =
    summary.provider === 'typesafe'
      ? 'Jev(typesafe)'
      : ko
        ? '내장 분류기(권고만 · TypeSafe 키 없음)'
        : 'built-in classifier (advice only · no TypeSafe key)'
  const mode =
    summary.mode === 'shadow' ? (ko ? '관찰만' : 'observe only') : summary.mode === 'off' ? (ko ? '꺼짐' : 'off') : 'active'
  return `JAO ${summary.version} · ${ko ? '준비' : 'ready'} · ${backend} · ${ko ? '한국어' : 'English'} · ${mode}`
}

/** The router is paused for the session (`/jao off`). */
export function offText(locale: Locale): string {
  return locale === 'ko' ? 'JAO · 꺼짐 (/jao on)' : 'JAO · off (/jao on)'
}

/**
 * What the router did to one roster Agent call, noted under its row. Calls to
 * any other agent carry no note: the router leaves them alone (D-016).
 * `effort` is the call's own; absent, the agent's default applies.
 */
export type AgentNote = { what: 'applied'; role?: string; model?: string; effort?: string }

export function agentNoteText(note: AgentNote, locale: Locale): string {
  const tail = [note.model, note.effort].filter(Boolean).join('/')
  const who = note.role ? `${note.role} ` : ''
  return locale === 'ko' ? `JAO · 결정 적용: ${who}${tail}` : `JAO · decision applied: ${who}${tail}`
}

/** The band's headline once a decision exists: `JAO ● 실행(보통) → … · 이유: …`. */
export function bandText(decision: DecisionView | null, locale: Locale, shadow: boolean): string {
  const ko = locale === 'ko'
  if (!decision) return ko ? 'JAO ● 일반 질문 → 평소대로 처리' : 'JAO ● general question → handled as usual'
  const reasons = reasonList(decision, locale)
  const parts = [
    `JAO ● ${kindLabel(decision.kind, locale)}(${confidenceLabel(decision.kindConf, locale)}) → ${placementText(decision, locale)}`,
  ]
  if (reasons.length > 0) parts.push(`${ko ? '이유: ' : 'because: '}${reasons.join(', ')}`)
  if (shadow) parts.push(ko ? '관찰만' : 'observe only')
  if (decision.advisory) parts.push(ko ? '내장 분류기, 권고만' : 'advice only')
  return parts.join(' · ')
}

/** The line for a change to the main conversation's own settings this turn. */
export function mainLoopText(change: { model?: string; effort?: string }, locale: Locale): string {
  const ko = locale === 'ko'
  const parts: string[] = []
  if (change.model) parts.push(ko ? `모델 ${change.model}` : `model ${change.model}`)
  if (change.effort) parts.push(ko ? `추론 ${change.effort}` : `effort ${change.effort}`)
  return ko ? `JAO · 이번 턴 ${parts.join(', ')} 로 조정` : `JAO · this turn: ${parts.join(', ')}`
}

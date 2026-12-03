import { expect, test } from 'claude-code/testing'
import { DEFAULT_POLICY } from '../hooks/generated'
import { decide } from '../hooks/policy'
import type { Answers, Decision, Locale } from '../hooks/types'
import {
  agentNoteText,
  bandText,
  confidenceLabel,
  kindLabel,
  mainLoopText,
  placementText,
  plainDecision,
  plainStatus,
  readyText,
  reasonList,
} from '../hooks/ui-text'

const flags = { heavy: false, risky: false, prose: false, offTopic: false, deep: false, shallow: false }

/** A decision built by hand so each sentence is checked on its own inputs, not on the policy's. */
function make(over: Partial<Decision> = {}): Decision {
  return {
    kind: 'operate',
    kindConf: 0.79,
    advisory: false,
    depth: 1.1,
    depthConf: 0.5,
    flags: { ...flags },
    placement: 'inline',
    role: null,
    agent: null,
    tier: 'balanced',
    model: 'sonnet',
    effort: 'medium',
    confirm: false,
    raw: { kind: 'operate', kindConf: 0.79, depth: 1.1, depthConf: 0.5, heavy: 0.37, risky: 0.24, prose: 0.31, continuity: 0.75 },
    ...over,
  }
}

const opts = (locale: Locale, extra: { shadow?: boolean } = {}) => ({ locale, provider: 'typesafe' as const, ...extra })

test('kind and confidence labels, both languages', () => {
  expect(kindLabel('chat', 'ko')).toBe('잡담')
  expect(kindLabel('lookup', 'ko')).toBe('질문')
  expect(kindLabel('edit', 'ko')).toBe('수정')
  expect(kindLabel('build', 'ko')).toBe('만들기')
  expect(kindLabel('analyze', 'ko')).toBe('분석')
  expect(kindLabel('research', 'ko')).toBe('조사')
  expect(kindLabel('plan', 'ko')).toBe('설계')
  expect(kindLabel('operate', 'ko')).toBe('실행')
  expect(kindLabel('lookup', 'en')).toBe('question')
  expect(kindLabel('analyze', 'en')).toBe('analysis')
  expect(kindLabel('plan', 'en')).toBe('planning')
  expect(kindLabel('operate', 'en')).toBe('action')
  expect(confidenceLabel(0.95, 'ko')).toBe('확실')
  expect(confidenceLabel(0.9, 'en')).toBe('sure')
  expect(confidenceLabel(0.79, 'ko')).toBe('보통')
  expect(confidenceLabel(0.7, 'en')).toBe('likely')
  expect(confidenceLabel(0.55, 'ko')).toBe('낮음')
  expect(confidenceLabel(0.55, 'en')).toBe('unsure')
  expect(confidenceLabel(null, 'ko')).toBe('신뢰도 없음')
  expect(confidenceLabel(null, 'en')).toBe('no confidence')
})

test('inline, in Korean and English: the example sentence', () => {
  expect(plainDecision(make(), 233, opts('ko'))).toBe('JAO · 실행(보통) → 이 대화에서 직접 처리 (추론 medium) · 0.2s')
  expect(plainDecision(make(), 233, opts('en'))).toBe('JAO · action(likely) → handled here (effort medium) · 0.2s')
})

test('inline with a confirmation', () => {
  const d = make({ confirm: true, flags: { ...flags, risky: true } })
  expect(placementText(d, 'ko')).toBe('직접 처리, 실행 전 확인 요청 (추론 medium)')
  expect(placementText(d, 'en')).toContain('confirm before running')
  expect(plainDecision(d, 100, opts('ko'))).toBe('JAO · 실행(보통) → 직접 처리, 실행 전 확인 요청 (추론 medium) · 이유: 되돌리기 어려운 실행 · 0.1s')
})

test('delegate, background and session', () => {
  const delegate = make({ placement: 'delegate', role: 'worker', agent: 'jao-orchestrator:worker', kind: 'build', kindConf: 0.98 })
  expect(placementText(delegate, 'ko')).toBe('worker 에 위임 (sonnet/medium), 요약만 받음')
  expect(placementText(delegate, 'en')).toBe('delegated to worker (sonnet/medium), summary back')
  expect(plainDecision(delegate, 190, opts('ko'))).toBe('JAO · 만들기(확실) → worker 에 위임 (sonnet/medium), 요약만 받음 · 0.2s')

  const background = make({ placement: 'background', role: 'scout', model: 'haiku', effort: 'low' })
  expect(placementText(background, 'ko')).toBe('scout 를 백그라운드로 (haiku/low)')
  expect(placementText(background, 'en')).toBe('scout in the background (haiku/low)')

  const session = make({ placement: 'session' })
  expect(placementText(session, 'ko')).toBe('새 세션 권고 (주제가 바뀜)')
  expect(placementText(session, 'en')).toBe('new session suggested (topic changed)')
})

test('reasons: only the true flags, in a fixed order, joined', () => {
  const d = make({ flags: { ...flags, heavy: true, prose: true, offTopic: true, deep: true, risky: true } })
  expect(reasonList(d, 'ko')).toEqual(['읽을 양이 많음', '대화 주제와 다름', '깊은 추론 필요', '글 결과물', '되돌리기 어려운 실행'])
  expect(reasonList(d, 'en')).toEqual(['a lot to read', 'off the current topic', 'needs deep reasoning', 'a prose deliverable', 'hard to undo'])
  expect(reasonList(make({ flags: { ...flags, shallow: true } }), 'ko')).toEqual([])
  const delegate = make({ placement: 'delegate', role: 'scout', model: 'haiku', effort: 'low', flags: { ...flags, heavy: true, offTopic: true } })
  expect(plainDecision(delegate, 50, opts('ko'))).toContain(' · 이유: 읽을 양이 많음, 대화 주제와 다름 · 0.1s')
  expect(plainDecision(delegate, 50, opts('en'))).toContain(' · because: a lot to read, off the current topic · 0.1s')
  expect(plainDecision(make(), 50, opts('ko'))).not.toContain('이유')
})

test('suffixes: shadow, advisory, unknown role', () => {
  expect(plainDecision(make(), 233, opts('ko', { shadow: true }))).toBe(
    'JAO · 실행(보통) → 이 대화에서 직접 처리 (추론 medium) · 관찰만(적용 안 함) · 0.2s',
  )
  expect(plainDecision(make(), 233, opts('en', { shadow: true }))).toContain('observe only (not applied)')
  const advisory = make({ advisory: true, kindConf: null })
  expect(plainDecision(advisory, 233, opts('ko'))).toBe(
    'JAO · 실행(신뢰도 없음) → 이 대화에서 직접 처리 (추론 medium) · 내장 분류기, 권고만 · 0.2s',
  )
  expect(plainDecision(advisory, 233, opts('en'))).toContain('built-in classifier, advice only')
  const unknown = make({ unknownRole: 'auditor' })
  expect(plainDecision(unknown, 233, opts('ko'))).toContain(' · 정책에 없는 역할 auditor · ')
  expect(plainDecision(unknown, 233, opts('en'))).toContain('role auditor is not in the policy')
})

test('no decision', () => {
  expect(plainDecision(null, 233, opts('ko'))).toBe('JAO · 분류하지 못함 → 평소대로 처리 · 0.2s')
  expect(plainDecision(null, 233, opts('en'))).toBe('JAO · no classification → handled as usual · 0.2s')
  expect(plainDecision(null, null, opts('ko'))).toBe('JAO · 분류하지 못함 → 평소대로 처리')
})

test('a policy decision reads the same as a hand-built one', () => {
  const answers: Answers = { kind: 'build', kindConf: 0.98, depth: 2, depthConf: 0.5, heavy: 0.1, risky: 0.1, prose: 0.1, continuity: 0.9 }
  const d = decide(answers, DEFAULT_POLICY)
  expect(d).not.toBeNull()
  const line = plainDecision(d, 190, opts('ko'))
  expect(line.startsWith('JAO · 만들기(확실) → ')).toBe(true)
})

test('a sentence can only hold labels and numbers: the prompt is not an input', () => {
  // A decision has no field for the request's text; the sentences read labels.
  // Put an unmistakable string where a careless copy could carry it (the
  // classifier's raw kind) and check it never surfaces.
  const secret = 'SECRET-PROMPT-TEXT-비밀'
  const d = make({ raw: { ...make().raw, kind: secret } })
  const all = [
    plainDecision(d, 1, opts('ko')),
    plainDecision(d, 1, opts('en')),
    plainStatus(d, 'low', 'ko'),
    bandText(d, 'ko', false),
    bandText(d, 'en', true),
    readyText({ version: '0.1.0', provider: 'builtin', mode: 'active' }, 'ko'),
  ].join('\n')
  expect(all).not.toContain(secret)
  expect(Object.keys(d)).not.toContain('prompt')
  expect(Object.keys(d)).not.toContain('text')
})

test('status line', () => {
  expect(plainStatus(make(), 'medium', 'ko')).toBe('JAO · 직접 처리 · medium')
  expect(plainStatus(make({ placement: 'delegate', role: 'worker' }), 'low', 'ko')).toBe('JAO · worker 위임 · sonnet/medium')
  expect(plainStatus(make({ placement: 'session' }), null, 'ko')).toBe('JAO · 새 세션 권고')
  expect(plainStatus(null, null, 'ko')).toBe('JAO · 대기')
  expect(plainStatus(make(), 'medium', 'en')).toBe('JAO · handled here · medium')
  expect(plainStatus(null, null, 'en')).toBe('JAO · idle')
})

test('ready line', () => {
  expect(readyText({ version: '0.1.0', provider: 'typesafe', mode: 'active' }, 'ko')).toBe('JAO 0.1.0 · 준비 · Jev(typesafe) · 한국어 · active')
  expect(readyText({ version: '0.1.0', provider: 'builtin', mode: 'active' }, 'ko')).toContain('내장 분류기(권고만)')
  expect(readyText({ version: '0.1.0', provider: 'typesafe', mode: 'shadow' }, 'ko')).toContain('관찰만')
  expect(readyText({ version: '0.1.0', provider: 'typesafe', mode: 'active' }, 'en')).toBe('JAO 0.1.0 · ready · Jev(typesafe) · English · active')
})

test('band headline, main-loop line and Agent notes', () => {
  expect(bandText(make(), 'ko', false)).toBe('JAO ● 실행(보통) → 이 대화에서 직접 처리 (추론 medium)')
  expect(bandText(null, 'ko', false)).toBe('JAO ● 분류하지 못함 → 평소대로 처리')
  expect(mainLoopText({ effort: 'low' }, 'ko')).toBe('JAO · 이번 턴 추론 low 로 조정')
  expect(agentNoteText({ what: 'applied', role: 'worker', model: 'sonnet', effort: 'medium' }, 'ko')).toBe('JAO · 결정 적용: worker sonnet/medium')
  expect(agentNoteText({ what: 'classified', kind: 'research', model: 'haiku', effort: 'low' }, 'ko')).toBe('JAO · 이 호출만 분류: 조사 → haiku/low')
  expect(agentNoteText({ what: 'untouched' }, 'ko')).toBe('JAO · 손대지 않음(모델·effort 지정됨)')
  expect(agentNoteText({ what: 'untouched' }, 'en')).toContain('left alone')
})

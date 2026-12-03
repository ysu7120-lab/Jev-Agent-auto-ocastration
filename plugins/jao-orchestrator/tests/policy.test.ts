import { expect, test } from 'claude-code/testing'
import { DEFAULT_POLICY, INTENTS, VECTORS } from '../hooks/generated'
import { buildQuestions, buildState, parseAnswers, requestBody, builtinAnswers } from '../hooks/jev'
import { bareCommand, breaker, decide, describeDecision, fnv1a, hintText, ledgerRow, mainEffortFor, parseMode, pendingDecisions, recentFrom } from '../hooks/policy'
import type { Answers, Decision } from '../hooks/types'

const policy = DEFAULT_POLICY

// --- conformance vectors (spec/vectors.json) --------------------------------

for (const vector of VECTORS) {
  test(`vector ${vector.id}`, () => {
    const decision = decide(vector.answers, policy)
    const expect_ = vector.expect
    if (expect_.decided === false) {
      expect(decision).toBeNull()
      return
    }
    expect(decision).not.toBeNull()
    const d = decision as Decision
    if ('placement' in expect_) expect(d.placement).toBe(expect_.placement)
    if ('role' in expect_) expect(d.role).toBe(expect_.role)
    if ('tier' in expect_) expect(d.tier).toBe(expect_.tier)
    if ('model' in expect_) expect(d.model).toBe(expect_.model)
    if ('effort' in expect_) expect(d.effort).toBe(expect_.effort)
    if ('confirm' in expect_) expect(d.confirm).toBe(expect_.confirm)
    if ('offTopic' in expect_) expect(d.flags.offTopic).toBe(expect_.offTopic)
    if ('mainEffort' in expect_) expect(mainEffortFor(d, vector.current, policy)).toBe(expect_.mainEffort)
  })
}

// --- the wire shape -----------------------------------------------------------

const typesafeResponse = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    model: 'jev-1.14.0',
    answers: {
      kind: { type: 'choice', choice: 'build', confidence: 0.98, probabilities: { build: 0.99, edit: 0.01 } },
      depth: { type: 'score', score: 2.01, confidence: 0.52, legend: {}, probabilities: {} },
      heavy: { type: 'noul', noul: 0.29 },
      risky: { type: 'noul', noul: 0.45 },
      prose: { type: 'noul', noul: 0.1 },
      continuity: { type: 'noul', noul: 0.91 },
      ...overrides,
    },
    usage: { input_tokens: 930, output_tokens: 0 },
  })

test('a TypeSafe response reads into normalised answers', () => {
  const answers = parseAnswers(typesafeResponse())
  expect(answers?.kind).toBe('build')
  expect(answers?.kindConf).toBe(0.98)
  expect(answers?.depth).toBe(2.01)
  expect(answers?.heavy).toBe(0.29)
  expect(answers?.continuity).toBe(0.91)
})

test('a response without the continuity question reads continuity as null', () => {
  const answers = parseAnswers(typesafeResponse({ continuity: undefined }))
  expect(answers?.continuity).toBeNull()
})

test('malformed payloads read as no answers rather than throwing', () => {
  expect(parseAnswers('not json')).toBeNull()
  expect(parseAnswers('{}')).toBeNull()
  expect(parseAnswers(JSON.stringify({ answers: { kind: { choice: 42 } } }))).toBeNull()
})

test('the continuity question is sent only when recent requests are in the state', () => {
  const withRecent = buildQuestions(INTENTS.ko, buildState('질문', ['이전 요청']))
  const without = buildQuestions(INTENTS.ko, buildState('질문', []))
  expect('continuity' in withRecent).toBe(true)
  expect('continuity' in without).toBe(false)
  expect(Object.keys(without).sort().join(',')).toBe('depth,heavy,kind,prose,risky')
  // the wire shape carries no spec-only fields
  expect(JSON.stringify(withRecent).includes('requires_state')).toBe(false)
})

test('the request body names the model, the state and every question, in both locales', () => {
  for (const locale of ['ko', 'en'] as const) {
    const body = JSON.parse(requestBody(INTENTS[locale], 'jev-latest', 'hello', ['earlier']))
    expect(body.model).toBe('jev-latest')
    expect(body.state.request).toBe('hello')
    expect(body.state.recent[0]).toBe('earlier')
    expect(Object.keys(body.questions).length).toBe(6)
    expect(Object.keys(body.questions.kind.criteria).length).toBe(8)
  }
})

test('a very long prompt is cut before it is sent', () => {
  const state = buildState('x'.repeat(50000), [])
  expect((state.request as string).length < 13000).toBe(true)
})

// --- decisions from each backend -----------------------------------------------

test('the built-in classifier yields an advisory decision that only suggests and raises', () => {
  const answers = builtinAnswers('build') as Answers
  const decision = decide(answers, policy) as Decision
  expect(decision.advisory).toBe(true)
  expect(decision.placement).toBe('delegate')
  expect(decision.effort).toBe('medium')
  // no confidence: lowering the main effort is refused, raising is allowed
  expect(mainEffortFor(decision, { mainEffort: 'high' }, policy)).toBeNull()
  expect(mainEffortFor(decision, { mainEffort: 'low' }, policy)).toBe('medium')
})

test('an unknown kind from any backend is no decision', () => {
  expect(decide(builtinAnswers('mystery') as Answers, policy)).toBeNull()
  expect(builtinAnswers(undefined)).toBeNull()
})

test('a numeric main effort is left alone', () => {
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy) as Decision
  expect(mainEffortFor(decision, { mainEffort: 3 }, policy)).toBeNull()
})

test('an unknown current effort is treated as an upgrade, so the gentler bar applies', () => {
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy) as Decision
  expect(mainEffortFor(decision, {}, policy)).toBe('medium')
})

test('apex is reachable only when enabled', () => {
  const answers = { ...(parseAnswers(typesafeResponse()) as Answers), kind: 'plan', depth: 2.9, depthConf: 0.9 }
  expect(decide(answers, policy)?.tier).toBe('deep')
  expect(decide(answers, { ...policy, apexEnabled: true })?.tier).toBe('apex')
  expect(decide(answers, { ...policy, apexEnabled: true })?.model).toBe('fable')
})

// --- hints ----------------------------------------------------------------------

test('a delegation hint names the agent, model and effort the tool call must carry, in the chosen locale', () => {
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy) as Decision
  const ko = hintText(decision, 'ko', policy) as string
  const en = hintText(decision, 'en', policy) as string
  for (const hint of [ko, en]) {
    expect(hint.startsWith('[JAO] kind=build(0.98)')).toBe(true)
    expect(hint.includes('subagent_type="jao-orchestrator:worker"')).toBe(true)
    expect(hint.includes('model="sonnet"')).toBe(true)
    expect(hint.includes('effort="high"')).toBe(true)
  }
  expect(ko.includes('위임')).toBe(true)
  expect(en.includes('delegate')).toBe(true)
})

test('a background hint asks for run_in_background and not to wait', () => {
  const answers = { ...(parseAnswers(typesafeResponse()) as Answers), kind: 'research', heavy: 0.9 }
  const hint = hintText(decide(answers, policy) as Decision, 'en', policy) as string
  expect(hint.includes('run_in_background=true')).toBe(true)
  expect(hint.includes('Do not wait')).toBe(true)
})

test('a session hint names the fallback agent for staying here', () => {
  const answers = { ...(parseAnswers(typesafeResponse()) as Answers), continuity: 0.1 }
  const decision = decide(answers, policy) as Decision
  expect(decision.placement).toBe('session')
  const hint = hintText(decision, 'ko', policy) as string
  expect(hint.includes('session')).toBe(true)
  expect(hint.includes('jao-orchestrator:worker')).toBe(true)
})

test('an inline decision carries no hint unless it needs a confirmation or inline hints are on', () => {
  const chat = { ...(parseAnswers(typesafeResponse()) as Answers), kind: 'chat', depth: 0, depthConf: 0.99, risky: 0.02 }
  const decision = decide(chat, policy) as Decision
  expect(hintText(decision, 'ko', policy)).toBeNull()
  expect((hintText(decision, 'ko', policy, true) as string).includes('inline')).toBe(true)
  const risky = { ...(parseAnswers(typesafeResponse()) as Answers), kind: 'operate', risky: 0.9 }
  const confirm = hintText(decide(risky, policy) as Decision, 'en', policy) as string
  expect(confirm.includes('explicit confirmation')).toBe(true)
  expect(confirm.includes('Do not delegate')).toBe(true)
})

test('hints and log lines never carry the user text, only labels and numbers', () => {
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy) as Decision
  const hint = hintText(decision, 'ko', policy) as string
  expect(hint.includes('"')).toBe(true) // the tool arguments are quoted
  expect(describeDecision(decision, 190).includes('→ delegate worker (sonnet/high) · 190ms')).toBe(true)
})

// --- helpers --------------------------------------------------------------------

test('a slash command alone is not classified', () => {
  expect(bareCommand('/simplify')).toBe(true)
  expect(bareCommand('  /jao ')).toBe(true)
  expect(bareCommand('/jao status')).toBe(false)
  expect(bareCommand('고마워')).toBe(false)
})

test('recent requests are the last user rows, newest first, cut to length', () => {
  const rows = [
    { role: 'user', text: '첫 번째 요청' },
    { role: 'assistant', text: '답' },
    { role: 'user', text: '', toolResults: [{}] },
    { role: 'user', text: 'x'.repeat(200) },
    { role: 'user', text: '마지막 요청' },
  ]
  const recent = recentFrom(rows, 2, 160)
  expect(recent.length).toBe(2)
  expect(recent[0]).toBe('마지막 요청')
  expect(recent[1]?.length).toBe(161)
  expect(recentFrom(rows, 0, 160).length).toBe(0)
})

// --- P0: mode, ledger, safeguards ------------------------------------------------

test('the mode option falls back to active for anything but shadow or off', () => {
  expect(parseMode('shadow')).toBe('shadow')
  expect(parseMode('off')).toBe('off')
  expect(parseMode('active')).toBe('active')
  expect(parseMode(undefined)).toBe('active')
  expect(parseMode('bogus')).toBe('active')
})

test('the hash is stable, short, and differs between question sets and prompts', () => {
  expect(fnv1a('a')).toBe(fnv1a('a'))
  expect(fnv1a('a').length).toBe(8)
  expect(fnv1a(JSON.stringify(INTENTS.ko.questions))).not.toBe(fnv1a(JSON.stringify(INTENTS.en.questions)))
  expect(fnv1a('회원가입 API')).not.toBe(fnv1a('회원가입 API '))
})

test('a ledger row carries labels, numbers and hashes but never the prompt text', () => {
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy)
  const prompt = '회원가입 API에 이메일 인증 기능 추가해줘'
  const row = ledgerRow({
    now: 1700000000000, mode: 'shadow', provider: 'typesafe', specHash: 'abcd1234', policyVersion: '0.1.0',
    prompt, recent: 4, classifyMs: 190.4, decision, hinted: false,
  })
  const text = JSON.stringify(row)
  expect(text.includes('회원가입')).toBe(false)
  expect(row.promptHash).toBe(fnv1a(prompt))
  expect(row.promptChars).toBe(prompt.length)
  expect(row.kind).toBe('build')
  expect(row.placement).toBe('delegate')
  expect(row.role).toBe('worker')
  expect(row.classifyMs).toBe(190)
  expect(row.decided).toBe(true)
  expect(row.mode).toBe('shadow')
  const none = ledgerRow({ now: 0, mode: 'active', provider: 'builtin', specHash: 'x', policyVersion: '0.1.0', prompt: 'hi', recent: 0, classifyMs: 5, decision: null, hinted: false })
  expect(none.decided).toBe(false)
  expect('kind' in none).toBe(false)
})

test('the breaker opens after the configured failures, a success resets the count, and on resets the breaker', () => {
  const b = breaker(3)
  expect(b.failed()).toBe(false)
  expect(b.failed()).toBe(false)
  b.succeeded()
  expect(b.failures).toBe(0)
  expect(b.failed()).toBe(false)
  expect(b.failed()).toBe(false)
  expect(b.failed()).toBe(true)
  expect(b.open).toBe(true)
  b.reset()
  expect(b.open).toBe(false)
  expect(b.failures).toBe(0)
})

test('a decision waits for exactly one turn; two waiting prompts route neither', () => {
  const slot = pendingDecisions()
  const decision = decide(parseAnswers(typesafeResponse()) as Answers, policy)
  slot.put(decision)
  expect(slot.take()).toBe(decision)
  expect(slot.take()).toBeNull()
  slot.put(decision)
  slot.put(decision)
  expect(slot.take()).toBeNull()
})

// --- open role set (roleWhen) -------------------------------------------------

const answersFor = (over: Partial<Answers>): Answers => ({
  kind: 'analyze', kindConf: 0.95, depth: 1, depthConf: 0.9, heavy: 0, risky: 0, prose: 0, continuity: 0.9, ...over,
})

const analystPolicy = (roleWhen: Record<string, string>) => {
  const p = JSON.parse(JSON.stringify(policy))
  p.roles.analyst = { agent: 'pack:analyst', purpose: 'numbers', defaultTier: 'deep', defaultEffort: 'high' }
  p.kinds.analyze.roleWhen = roleWhen
  return p
}

test('roleWhen picks a role the policy adds, and only the first true condition applies', () => {
  const p = analystPolicy({ heavy: 'analyst', prose: 'writer' })
  expect(decide(answersFor({ heavy: 0.9 }), p)?.role).toBe('analyst')
  expect(decide(answersFor({ heavy: 0.9 }), p)?.agent).toBe('pack:analyst')
  // prose comes before heavy in the order, so it wins when both are true
  expect(decide(answersFor({ heavy: 0.9, prose: 0.9 }), p)?.role).toBe('writer')
  // no override true (a topic shift keeps the role under session placement): the kind's own role
  expect(decide(answersFor({ continuity: 0.1 }), p)?.role).toBe('expert')
})

test('a role the policy does not define fails open: no role, no agent, and the log line says so', () => {
  const p = analystPolicy({ heavy: 'ghost' })
  const d = decide(answersFor({ heavy: 0.9 }), p) as Decision
  expect(d.role).toBeNull()
  expect(d.agent).toBeNull()
  expect(d.placement).toBe('inline')
  expect(describeDecision(d, null)).toContain('unknown role')
  expect(hintText(d, 'en', p)).not.toContain('worker')
  expect(hintText(d, 'en', p)).not.toContain('null')
})

test('the legacy proseRole is read as roleWhen.prose', () => {
  const p = JSON.parse(JSON.stringify(policy))
  p.kinds.build.proseRole = 'writer'
  delete p.kinds.build.roleWhen
  expect(decide(answersFor({ kind: 'build', prose: 0.9 }), p)?.role).toBe('writer')
})

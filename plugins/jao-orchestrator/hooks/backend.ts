/**
 * jao-orchestrator — Jev as the decision layer of a backend (D-019, option
 * `backendEnabled`, off by default).
 *
 * Where json-render constrains a model to a catalog of UI components, this
 * constrains it to a catalog of *decision patterns* for a service. Jev is a
 * decisions-only model (state + typed questions → noul / choice / score), the
 * shape TypeSafe's own pattern guide builds backends from: a cheap yes/no
 * screen first, confidence-gated routing, a companion "none of these" check,
 * thresholds that rise with the cost of being wrong. A model that is asked to
 * "build a triage backend" writes a *decision spec* in that vocabulary; this
 * module checks it against the catalog and generates a zero-dependency Node
 * service from it. No model-written server code ever runs: the branching
 * lives in the spec's data, and the runtime (backend-runtime.ts) is fixed.
 *
 *   spec ──validateServiceSpec──▶ errors the model can fix
 *        └─generateFiles───────▶ decision-spec.json · server.mjs · server.test.mjs · README.md
 *
 * Reference patterns (docs.typesafe.ai/patterns): noul-screen, confidence-
 * routing, companion-noul, probability-routing, composite-scoring, fan-out.
 *
 * Pure: writing the files is the caller's business.
 */
import { SERVER_SRC, TEST_SRC } from './backend-runtime'

export type Locale = 'ko' | 'en'

export interface GeneratedFile {
  path: string
  content: string
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/
/** Names the System One response uses for its own fields. */
const RESERVED = new Set(['confidence', 'probabilities', 'usage', 'model'])
const INPUT_TYPE = /^(string|number|boolean)\??$/
const PATH = /^\/[A-Za-z0-9._~\/-]{0,100}$/
const MAX_ROUTES = 20
const MAX_QUESTIONS = 40
const MAX_STEPS = 60

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** What the model writes. Shown to it in the tool's description, so keep it exact and short. */
export const SPEC_FORMAT = `A decision spec is JSON:
{
  "name": "support-triage",            // service name: letters, digits, - _
  "port": 8787,                         // optional
  "model": "jev-1.14.0",                // optional Jev model
  "onJevError": "fail" | "default",     // Jev unreachable: answer 502, or answer with "otherwise"
  "routes": [{
    "path": "/triage", "method": "POST",
    "input": { "text": "string", "plan": "string?" },   // body fields: string|number|boolean, "?" = optional
    "state": ["text"],                                    // optional: the only fields sent to Jev (privacy)
    "questions": {                                        // asked of Jev; names are yours
      "spam":    { "type": "noul",   "instructions": "Is this message spam?" },
      "kind":    { "type": "choice", "instructions": "...", "criteria": { "billing": "...", "bug": "..." }, "stage": 2 },
      "urgency": { "type": "score",  "instructions": "How urgent is this?", "criteria": ["can wait", "this week", "today"], "stage": 2 }
    },
    "steps": [                                            // first step whose conditions ALL hold decides
      { "when": [{ "q": "spam", "gte": 0.9 }], "then": { "action": "discard" } },
      { "when": [{ "q": "kind", "confidenceBelow": 0.5 }], "then": { "queue": "human-review" } },
      { "when": [{ "q": "kind", "is": "billing" }, { "q": "urgency", "gte": 2 }], "then": { "queue": "billing-urgent" }, "status": 200 }
    ],
    "otherwise": { "queue": "general" },
    "examples": [{ "answers": { "spam": { "type": "noul", "noul": 0.97 } }, "expect": { "action": "discard" }, "requests": 1 }]
  }]
}
Conditions by question type: noul {gte, lt}; score {gte, lt, confidenceBelow, confidenceAtLeast}; choice {is, isNot, in, confidenceBelow, confidenceAtLeast}.
"stage": 1 (default) questions are asked before any step; "stage": 2 questions are asked in a second request only when a step that is reached refers to one, so a cheap screen can settle a request without paying for the rest.
"then" is the JSON the caller receives as "decision". Every example needs "answers" (what Jev would say) and "expect" (the decision body); "requests" (Jev calls) and "input" (also runs it over HTTP) are optional.`

/** Every way the spec leaves the catalog; empty when a service can be generated. */
export function validateServiceSpec(spec: unknown): string[] {
  const errors: string[] = []
  if (!isObj(spec)) return ['spec must be an object']
  if (typeof spec.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(spec.name)) errors.push('name must be 1-60 letters, digits, - or _')
  if (spec.port !== undefined && !(Number.isInteger(spec.port) && (spec.port as number) >= 1 && (spec.port as number) <= 65535)) errors.push('port must be an integer 1..65535')
  if (spec.model !== undefined && (typeof spec.model !== 'string' || !/^[A-Za-z0-9._/-]{1,60}$/.test(spec.model))) errors.push('model must be a model id string')
  if (spec.onJevError !== undefined && spec.onJevError !== 'fail' && spec.onJevError !== 'default') errors.push('onJevError must be "fail" or "default"')
  if (!Array.isArray(spec.routes) || spec.routes.length === 0) return [...errors, 'routes must be a non-empty array']
  if (spec.routes.length > MAX_ROUTES) errors.push(`more than ${MAX_ROUTES} routes`)
  const seen = new Set<string>()
  spec.routes.forEach((route: unknown, ri: number) => {
    const at = `routes[${ri}]`
    if (!isObj(route)) {
      errors.push(`${at} must be an object`)
      return
    }
    if (typeof route.path !== 'string' || !PATH.test(route.path) || route.path === '/healthz') errors.push(`${at}.path must start with "/" (letters, digits, . _ ~ / -) and not be /healthz`)
    if (route.method !== undefined && route.method !== 'POST') errors.push(`${at}.method must be "POST"`)
    const key = `${String(route.method ?? 'POST')} ${String(route.path)}`
    if (seen.has(key)) errors.push(`${at}: duplicate route ${key}`)
    seen.add(key)

    const input = route.input
    const inputFields = new Set<string>()
    if (!isObj(input) || Object.keys(input).length === 0) errors.push(`${at}.input must be an object with at least one field`)
    else {
      for (const [field, decl] of Object.entries(input)) {
        inputFields.add(field)
        if (!NAME.test(field)) errors.push(`${at}.input: "${field}" is not a valid field name`)
        if (typeof decl !== 'string' || !INPUT_TYPE.test(decl)) errors.push(`${at}.input.${field} must be string|number|boolean, optionally with "?"`)
      }
    }
    if (route.state !== undefined) {
      if (!Array.isArray(route.state) || route.state.length === 0 || !route.state.every((f) => typeof f === 'string' && inputFields.has(f))) {
        errors.push(`${at}.state must be a non-empty list of input field names`)
      }
    }

    const questions = new Map<string, { type: string; options: string[]; levels: number }>()
    if (!isObj(route.questions) || Object.keys(route.questions).length === 0) errors.push(`${at}.questions must be an object with at least one question`)
    else {
      const entries = Object.entries(route.questions)
      if (entries.length > MAX_QUESTIONS) errors.push(`${at}: more than ${MAX_QUESTIONS} questions`)
      for (const [name, q] of entries) {
        const qa = `${at}.questions.${name}`
        if (!NAME.test(name)) errors.push(`${qa}: question names are letters, digits, _ (max 40)`)
        else if (RESERVED.has(name)) errors.push(`${qa}: "${name}" is reserved by the System One response`)
        if (!isObj(q)) {
          errors.push(`${qa} must be an object`)
          continue
        }
        if (typeof q.instructions !== 'string' || q.instructions.trim() === '' || q.instructions.length > 2000) errors.push(`${qa}.instructions must be 1-2000 characters`)
        if (q.stage !== undefined && q.stage !== 1 && q.stage !== 2) errors.push(`${qa}.stage must be 1 or 2`)
        let options: string[] = []
        let levels = 0
        if (q.type === 'choice') {
          if (!isObj(q.criteria) || Object.keys(q.criteria).length < 1 || Object.keys(q.criteria).length > 255 || !Object.values(q.criteria).every((d) => typeof d === 'string')) {
            errors.push(`${qa}.criteria must map 1-255 options to descriptions`)
          } else options = Object.keys(q.criteria)
        } else if (q.type === 'score') {
          if (!Array.isArray(q.criteria) || q.criteria.length < 1 || q.criteria.length > 10 || !q.criteria.every((d) => typeof d === 'string')) {
            errors.push(`${qa}.criteria must list 1-10 level descriptions`)
          } else levels = q.criteria.length
        } else if (q.type === 'noul') {
          if (q.criteria !== undefined) errors.push(`${qa}: a noul question takes no criteria here`)
        } else errors.push(`${qa}.type must be noul, choice or score`)
        questions.set(name, { type: String(q.type), options, levels })
      }
    }

    const checkWhen = (when: unknown, where: string): void => {
      if (!Array.isArray(when) || when.length === 0) {
        errors.push(`${where}.when must be a non-empty list of conditions`)
        return
      }
      when.forEach((c: unknown, ci: number) => {
        const ca = `${where}.when[${ci}]`
        if (!isObj(c) || typeof c.q !== 'string') {
          errors.push(`${ca} must be { q, ... }`)
          return
        }
        const q = questions.get(c.q)
        if (!q) {
          errors.push(`${ca}.q "${c.q}" is not a question of this route`)
          return
        }
        const ops = Object.keys(c).filter((k) => k !== 'q')
        if (ops.length === 0) errors.push(`${ca} has no condition besides q`)
        const allowed: Record<string, string[]> = {
          noul: ['gte', 'lt'],
          score: ['gte', 'lt', 'confidenceBelow', 'confidenceAtLeast'],
          choice: ['is', 'isNot', 'in', 'confidenceBelow', 'confidenceAtLeast'],
        }
        for (const op of ops) {
          const okOps = allowed[q.type] ?? []
          if (!okOps.includes(op)) {
            errors.push(`${ca}: "${op}" does not apply to a ${q.type} question (${okOps.join(', ')})`)
            continue
          }
          const v = c[op]
          if (op === 'gte' || op === 'lt') {
            const max = q.type === 'noul' ? 1 : q.levels - 1
            if (!isNum(v) || v < 0 || v > max) errors.push(`${ca}.${op} must be a number 0..${max}`)
          } else if (op === 'confidenceBelow' || op === 'confidenceAtLeast') {
            if (!isNum(v) || v < 0 || v > 1) errors.push(`${ca}.${op} must be a number 0..1`)
          } else if (op === 'is' || op === 'isNot') {
            if (typeof v !== 'string' || !q.options.includes(v)) errors.push(`${ca}.${op} must be one of: ${q.options.join(', ')}`)
          } else if (op === 'in') {
            if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && q.options.includes(x))) errors.push(`${ca}.in must list options among: ${q.options.join(', ')}`)
          }
        }
      })
    }
    const status = (v: unknown, where: string) => {
      if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 200 && (v as number) <= 599)) errors.push(`${where} must be an HTTP status 200..599`)
    }
    if (route.steps !== undefined) {
      if (!Array.isArray(route.steps)) errors.push(`${at}.steps must be an array`)
      else {
        if (route.steps.length > MAX_STEPS) errors.push(`${at}: more than ${MAX_STEPS} steps`)
        route.steps.forEach((s: unknown, si: number) => {
          const sa = `${at}.steps[${si}]`
          if (!isObj(s)) {
            errors.push(`${sa} must be an object`)
            return
          }
          checkWhen(s.when, sa)
          if (!isObj(s.then)) errors.push(`${sa}.then must be a JSON object`)
          status(s.status, `${sa}.status`)
        })
      }
    }
    if (!isObj(route.otherwise)) errors.push(`${at}.otherwise must be a JSON object (the decision when no step holds)`)
    status(route.otherwiseStatus, `${at}.otherwiseStatus`)

    if (route.examples !== undefined) {
      if (!Array.isArray(route.examples)) errors.push(`${at}.examples must be an array`)
      else {
        route.examples.forEach((ex: unknown, ei: number) => {
          const ea = `${at}.examples[${ei}]`
          if (!isObj(ex)) {
            errors.push(`${ea} must be an object`)
            return
          }
          if (!isObj(ex.answers)) errors.push(`${ea}.answers must map question names to answers`)
          else {
            for (const [qn, a] of Object.entries(ex.answers)) {
              const q = questions.get(qn)
              if (!q) errors.push(`${ea}.answers.${qn} is not a question of this route`)
              else if (!isObj(a) || a.type !== q.type) errors.push(`${ea}.answers.${qn} must be a ${q.type} answer`)
            }
          }
          if (!isObj(ex.expect)) errors.push(`${ea}.expect must be the expected decision object`)
          if (ex.requests !== undefined && !(Number.isInteger(ex.requests) && (ex.requests as number) >= 0)) errors.push(`${ea}.requests must be a whole number`)
          if (ex.input !== undefined && !isObj(ex.input)) errors.push(`${ea}.input must be an object`)
        })
      }
    }
  })
  return errors
}

function readme(spec: Record<string, any>, locale: Locale): string {
  const routes = (spec.routes as Record<string, any>[])
    .map((r) => {
      const qs = Object.entries(r.questions as Record<string, any>)
        .map(([n, q]) => `${n}(${q.type}${q.stage === 2 ? ', stage 2' : ''})`)
        .join(', ')
      return `| \`POST ${r.path}\` | ${Object.entries(r.input as Record<string, string>).map(([k, t]) => `${k}: ${t}`).join(', ')} | ${qs} | ${(r.steps ?? []).length} |`
    })
    .join('\n')
  if (locale === 'ko') {
    return `# ${spec.name}

JAO 가 \`decision-spec.json\` 에서 만든 결정 서비스입니다. 분기는 전부 스펙 데이터에 있고, 질문은 TypeSafe Jev(System One)가 판정합니다.

| 라우트 | 입력 | Jev 질문 | 단계 수 |
|---|---|---|---|
${routes}

\`\`\`
set TYPESAFE_API_KEY=...        # PowerShell: $env:TYPESAFE_API_KEY="..."
node server.mjs                  # Node 18+, 의존성 없음 — PORT 로 포트 변경
node --test                      # 스펙의 examples 를 가짜 Jev 로 검증 (키·네트워크 불필요)
\`\`\`

- 동작을 바꾸려면 \`decision-spec.json\` 을 고치세요(서버 재시작만). \`server.mjs\` 는 고정 런타임입니다.
- \`?debug=1\` 을 붙이면 Jev 의 원 답이 응답에 포함됩니다. \`GET /healthz\` 로 상태를 봅니다.
- **개인정보**: 라우트의 \`state\`(없으면 입력 전체)가 Jev API(api.typesafe.ai)로 전송됩니다. 보내면 안 되는 필드는 \`state\` 에서 빼세요.
- Jev 호출이 실패하면 \`onJevError\`(${spec.onJevError ?? 'fail'}) 에 따라 502 또는 \`otherwise\` 결정으로 답합니다. 환경변수: \`TYPESAFE_API_KEY\`, \`JEV_BASE_URL\`, \`JEV_TIMEOUT_MS\`, \`PORT\`.
`
  }
  return `# ${spec.name}

A decision service JAO generated from \`decision-spec.json\`. Every branch is data in the spec; the questions are judged by TypeSafe's Jev (System One).

| Route | Input | Jev questions | Steps |
|---|---|---|---|
${routes}

\`\`\`
export TYPESAFE_API_KEY=...      # PowerShell: $env:TYPESAFE_API_KEY="..."
node server.mjs                  # Node 18+, no dependencies; PORT changes the port
node --test                      # runs the spec's examples against a fake Jev (no key, no network)
\`\`\`

- To change behaviour edit \`decision-spec.json\` and restart; \`server.mjs\` is a fixed runtime.
- \`?debug=1\` adds Jev's raw answers to the response; \`GET /healthz\` reports liveness.
- **Privacy**: a route's \`state\` (all input fields if absent) is sent to the Jev API (api.typesafe.ai). Leave fields that must not leave your system out of \`state\`.
- When the Jev call fails, \`onJevError\` (${spec.onJevError ?? 'fail'}) answers 502 or the \`otherwise\` decision. Environment: \`TYPESAFE_API_KEY\`, \`JEV_BASE_URL\`, \`JEV_TIMEOUT_MS\`, \`PORT\`.
`
}

/** The files of a service, from a spec that passed `validateServiceSpec`. Throws if it did not. */
export function generateFiles(spec: unknown, locale: Locale = 'ko'): GeneratedFile[] {
  const errors = validateServiceSpec(spec)
  if (errors.length > 0) throw new Error(`invalid decision spec: ${errors.slice(0, 5).join('; ')}`)
  return [
    { path: 'decision-spec.json', content: `${JSON.stringify(spec, null, 2)}\n` },
    { path: 'server.mjs', content: SERVER_SRC },
    { path: 'server.test.mjs', content: TEST_SRC },
    { path: 'README.md', content: readme(spec as Record<string, any>, locale) },
  ]
}

/** A folder name the tool may write into: relative, no `..`, no drive, no hidden segment. */
export function safeRelativeDir(dir: unknown): string | null {
  if (typeof dir !== 'string') return null
  const clean = dir.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (clean === '' || clean.length > 120) return null
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(clean)) return null
  if (clean.split('/').some((s) => s === '..' || s === '.')) return null
  return clean
}

/** A complete, valid spec: the support-triage service the format description walks through. */
export const EXAMPLE_SPEC = {
  name: 'support-triage',
  port: 8787,
  onJevError: 'default',
  routes: [
    {
      path: '/triage',
      method: 'POST',
      input: { text: 'string', plan: 'string?' },
      state: ['text'],
      questions: {
        spam: { type: 'noul', instructions: 'Is this message spam or an advertisement?' },
        kind: {
          type: 'choice',
          instructions: 'What is this support message mainly about?',
          criteria: { billing: 'payment, invoice, refund', bug: 'something is broken', other: 'anything else' },
          stage: 2,
        },
        urgency: { type: 'score', instructions: 'How urgent is this message?', criteria: ['can wait', 'this week', 'today'], stage: 2 },
      },
      steps: [
        { when: [{ q: 'spam', gte: 0.9 }], then: { action: 'discard' } },
        { when: [{ q: 'kind', confidenceBelow: 0.5 }], then: { queue: 'human-review' } },
        { when: [{ q: 'kind', is: 'billing' }, { q: 'urgency', gte: 2 }], then: { queue: 'billing-urgent' } },
        { when: [{ q: 'kind', in: ['billing', 'bug'] }], then: { queue: 'support' } },
      ],
      otherwise: { queue: 'general' },
      examples: [
        { answers: { spam: { type: 'noul', noul: 0.97 } }, expect: { action: 'discard' }, requests: 1 },
        {
          answers: { spam: { type: 'noul', noul: 0.02 }, kind: { type: 'choice', choice: 'billing', confidence: 0.9 }, urgency: { type: 'score', score: 2.4, confidence: 0.8 } },
          expect: { queue: 'billing-urgent' },
          requests: 2,
          input: { text: 'I was charged twice and need the refund today' },
        },
        {
          answers: { spam: { type: 'noul', noul: 0.02 }, kind: { type: 'choice', choice: 'other', confidence: 0.2 } },
          expect: { queue: 'human-review' },
          requests: 2,
        },
        {
          answers: { spam: { type: 'noul', noul: 0.02 }, kind: { type: 'choice', choice: 'other', confidence: 0.9 }, urgency: { type: 'score', score: 0.3, confidence: 0.9 } },
          expect: { queue: 'general' },
        },
      ],
    },
  ],
}

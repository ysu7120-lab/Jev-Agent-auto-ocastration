/**
 * jao-orchestrator — the Jev (TypeSafe System One) wire shape.
 *
 *   POST {base}/v1/systemone
 *   { model, state, questions }  →  { model, answers, usage }
 *
 * `state` is an object (`{ request, recent? }`) so every question can refer
 * to its parts by name; questions that need a state key the request lacks
 * (`continuity` needs `recent`) are left out of the request. Reference:
 * https://docs.typesafe.ai/api
 */
import type { Answers, IntentSet } from './types'

export const DEFAULT_BASE_URL = 'https://api.typesafe.ai'
/**
 * Pinned, not `jev-latest`: the alias moves when TypeSafe ships a release, and
 * the thresholds and question sets here were tuned against 1.14.0.
 */
export const DEFAULT_MODEL = 'jev-1.14.0'

/** The longest request text sent for classification; Jev's default context is 64k tokens. */
export const MAX_REQUEST_CHARS = 12000

export function endpoint(baseUrl: string): string {
  return `${(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}/v1/systemone`
}

export function requestHeaders(apiKey: string): Record<string, string> {
  return { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }
}

export function buildState(request: string, recent: readonly string[], offer: string | null = null): Record<string, unknown> {
  const text = request.length > MAX_REQUEST_CHARS ? `${request.slice(0, MAX_REQUEST_CHARS)}…` : request
  const state: Record<string, unknown> = recent.length > 0 ? { request: text, recent: [...recent] } : { request: text }
  if (offer) state.offer = offer // a short approval: what the assistant proposed (D-011)
  return state
}

/** The `questions` map for a state: every question whose required state keys are present, wire fields only. */
export function buildQuestions(intents: IntentSet, state: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [id, question] of Object.entries(intents.questions)) {
    if (question.requires_state?.some((key) => !(key in state))) continue
    out[id] = question.criteria
      ? { type: question.type, instructions: question.instructions, criteria: question.criteria }
      : { type: question.type, instructions: question.instructions }
  }
  return out
}

export function requestBody(intents: IntentSet, model: string, request: string, recent: readonly string[], offer: string | null = null): string {
  const state = buildState(request, recent, offer)
  return JSON.stringify({ model: model || intents.jev_model || DEFAULT_MODEL, state, questions: buildQuestions(intents, state) })
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Reads a System One response into Answers. Anything malformed reads as
 * null rather than throwing, so the caller fails open.
 */
export function parseAnswers(responseText: string): Answers | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(responseText)
  } catch {
    return null
  }
  const answers = (parsed as { answers?: Record<string, Record<string, unknown> | undefined> }).answers
  if (!answers || typeof answers !== 'object') return null
  const kind = answers.kind
  if (!kind || typeof kind.choice !== 'string') return null
  const probabilities = kind.probabilities
  return {
    kind: kind.choice,
    kindConf: num(kind.confidence),
    probabilities:
      probabilities && typeof probabilities === 'object' ? (probabilities as Record<string, number>) : undefined,
    depth: num(answers.depth?.score),
    depthConf: num(answers.depth?.confidence),
    heavy: num(answers.heavy?.noul),
    risky: num(answers.risky?.noul),
    prose: num(answers.prose?.noul),
    continuity: num(answers.continuity?.noul),
  }
}

/** Jev's `confidence` for a choice: how far the top probability sits above chance, (p_max − 1/n) / (1 − 1/n). */
export function choiceConfidence(pMax: number, options: number): number {
  if (options < 2) return pMax
  const chance = 1 / options
  return Math.max(0, Math.min(1, (pMax - chance) / (1 - chance)))
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000
}

function meanOf(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  return present.length === 0 ? null : round4(present.reduce((a, b) => a + b, 0) / present.length)
}

/**
 * Self-consistency (JAO-SPEC §3.1): the same request classified k times, the
 * answers averaged. Jev is sampled, not deterministic — on identical input
 * the kind confidence moves by about ±0.03 (88 ledger rows, 2026-12-06), so a
 * request sitting near the 0.5 floor decides one turn and fails open the
 * next. Averaging k probability distributions narrows that by √k.
 *
 * With `probabilities` on every sample the kind is the argmax of the mean
 * distribution and the confidence is recomputed from it (`choiceConfidence`),
 * so a split vote cannot produce a confident answer. Without them the kind is
 * the majority vote and the confidence the mean over the winning samples.
 * Scores and nouls are plain means. One sample returns as it is.
 */
export function averageAnswers(samples: readonly (Answers | null)[]): Answers | null {
  const present = samples.filter((s): s is Answers => s !== null)
  if (present.length === 0) return null
  if (present.length === 1) return present[0]
  const base: Omit<Answers, 'kind' | 'kindConf' | 'probabilities'> = {
    depth: meanOf(present.map((s) => s.depth)),
    depthConf: meanOf(present.map((s) => s.depthConf)),
    heavy: meanOf(present.map((s) => s.heavy)),
    risky: meanOf(present.map((s) => s.risky)),
    prose: meanOf(present.map((s) => s.prose)),
    continuity: meanOf(present.map((s) => s.continuity)),
  }
  const withProbabilities = present.filter((s) => s.probabilities && Object.keys(s.probabilities).length > 0)
  if (withProbabilities.length === present.length) {
    const sum: Record<string, number> = {}
    for (const s of present) {
      for (const [option, p] of Object.entries(s.probabilities as Record<string, number>)) {
        if (typeof p === 'number' && Number.isFinite(p)) sum[option] = (sum[option] ?? 0) + p
      }
    }
    const options = Object.keys(sum)
    if (options.length > 0) {
      const probabilities: Record<string, number> = {}
      for (const option of options) probabilities[option] = round4(sum[option] / present.length)
      let kind = options[0]
      for (const option of options) if (probabilities[option] > probabilities[kind]) kind = option
      return { ...base, kind, kindConf: round4(choiceConfidence(probabilities[kind], options.length)), probabilities }
    }
  }
  const votes = new Map<string, number>()
  for (const s of present) if (s.kind) votes.set(s.kind, (votes.get(s.kind) ?? 0) + 1)
  let kind: string | null = null
  for (const [option, n] of votes) {
    if (kind === null || n > (votes.get(kind) ?? 0)) kind = option
    else if (n === votes.get(kind)) {
      const confOf = (k: string) => meanOf(present.filter((s) => s.kind === k).map((s) => s.kindConf)) ?? 0
      if (confOf(option) > confOf(kind)) kind = option
    }
  }
  return { ...base, kind, kindConf: kind === null ? null : meanOf(present.filter((s) => s.kind === kind).map((s) => s.kindConf)) }
}

/** What the engine's built-in classifier can say: a kind, and nothing about confidence. */
export function builtinAnswers(kind: string | undefined): Answers | null {
  if (!kind) return null
  return { kind, kindConf: null, depth: null, depthConf: null, heavy: null, risky: null, prose: null, continuity: null }
}

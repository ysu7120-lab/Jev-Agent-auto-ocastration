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
export const DEFAULT_MODEL = 'jev-latest'

/** The longest request text sent for classification; Jev's default context is 64k tokens. */
export const MAX_REQUEST_CHARS = 12000

export function endpoint(baseUrl: string): string {
  return `${(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}/v1/systemone`
}

export function requestHeaders(apiKey: string): Record<string, string> {
  return { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }
}

export function buildState(request: string, recent: readonly string[]): Record<string, unknown> {
  const text = request.length > MAX_REQUEST_CHARS ? `${request.slice(0, MAX_REQUEST_CHARS)}…` : request
  return recent.length > 0 ? { request: text, recent: [...recent] } : { request: text }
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

export function requestBody(intents: IntentSet, model: string, request: string, recent: readonly string[]): string {
  const state = buildState(request, recent)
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

/** What the engine's built-in classifier can say: a kind, and nothing about confidence. */
export function builtinAnswers(kind: string | undefined): Answers | null {
  if (!kind) return null
  return { kind, kindConf: null, depth: null, depthConf: null, heavy: null, risky: null, prose: null, continuity: null }
}

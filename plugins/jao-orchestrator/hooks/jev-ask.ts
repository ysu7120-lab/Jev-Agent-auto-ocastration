/**
 * jao-orchestrator — the generic System One call the three optional
 * extensions share (render, backend, compaction; D-018..D-020).
 *
 * jev.ts is the router's own wire shape: six fixed questions, one `Answers`
 * record. The extensions ask questions that are made up per request (one per
 * block, one per tool call), so they need the wire in its general form:
 *
 *   POST {base}/v1/systemone
 *   { model, state, questions }  →  { model, answers: { <name>: { type, … } }, usage }
 *
 * Answer shapes (docs.typesafe.ai/api):
 *   noul    { type: 'noul',   noul: 0..1 }                         P(yes)
 *   choice  { type: 'choice', choice, confidence, probabilities }
 *   score   { type: 'score',  score, confidence, probabilities }
 *
 * Nothing here touches the engine: the caller owns the transport, so every
 * function is pure and runs under plain Node in tests.
 */

export type QuestionType = 'noul' | 'choice' | 'score'

export interface WireQuestion {
  type: QuestionType
  instructions: string
  /** choice: option → description; score: one description per integer level; noul: optional { true, false }. */
  criteria?: Record<string, unknown> | readonly string[]
}

export interface WireAnswer {
  type: QuestionType
  noul?: number
  choice?: string
  score?: number
  confidence?: number | null
  probabilities?: Record<string, number>
}

export type WireAnswers = Record<string, WireAnswer>

/** A System One request cannot be asked with no question; the endpoint refuses it. */
export function askBody(model: string, state: unknown, questions: Record<string, WireQuestion>): string {
  if (Object.keys(questions).length === 0) throw new Error('a System One request needs at least one question')
  return JSON.stringify({ model, state, questions })
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Reads a response into `WireAnswers`. A malformed answer is left out rather
 * than failing the whole response, so a caller can tell "Jev did not answer
 * this one" from "the request failed" and decide per question.
 */
export function parseWireAnswers(responseText: string): WireAnswers | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(responseText)
  } catch {
    return null
  }
  const raw = (parsed as { answers?: unknown } | null)?.answers
  if (!raw || typeof raw !== 'object') return null
  const out: WireAnswers = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    if (v.type === 'noul' && finite(v.noul) !== undefined) {
      out[name] = { type: 'noul', noul: v.noul as number }
    } else if (v.type === 'choice' && typeof v.choice === 'string') {
      out[name] = {
        type: 'choice',
        choice: v.choice,
        confidence: finite(v.confidence) ?? null,
        probabilities: v.probabilities && typeof v.probabilities === 'object' ? (v.probabilities as Record<string, number>) : undefined,
      }
    } else if (v.type === 'score' && finite(v.score) !== undefined) {
      out[name] = { type: 'score', score: v.score as number, confidence: finite(v.confidence) ?? null }
    }
  }
  return out
}

/** The `noul` of an answer, or undefined when the answer is missing or of another type. */
export function noulOf(answers: WireAnswers, name: string): number | undefined {
  const a = answers[name]
  return a && a.type === 'noul' ? a.noul : undefined
}

/** Splits `items` into groups whose summed `cost` stays within `budget`; an item over the budget gets a group of its own. */
export function packByCost<T>(items: readonly T[], cost: (item: T) => number, budget: number): T[][] {
  const groups: T[][] = []
  let current: T[] = []
  let used = 0
  for (const item of items) {
    const c = cost(item)
    if (current.length > 0 && used + c > budget) {
      groups.push(current)
      current = []
      used = 0
    }
    current.push(item)
    used += c
  }
  if (current.length > 0) groups.push(current)
  return groups
}

/**
 * A token estimate with no tokenizer, deliberately on the high side so a
 * request stays under its limit: a word per six ASCII letters, half a token
 * per digit, one per CJK or other symbol, none for whitespace.
 */
export function estimateTokens(text: string): number {
  let tokens = 0
  let letters = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) as number
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      letters += 1
    } else {
      tokens += letters / 6
      letters = 0
      if (c >= 48 && c <= 57) tokens += 0.5
      else if (c === 32 || c === 9 || c === 10 || c === 13) continue
      else tokens += 1
    }
  }
  tokens += letters / 6
  return Math.ceil(tokens)
}

/**
 * jao-orchestrator — verbatim context compaction with Jev (D-020, option
 * `compactWithJev`, off by default).
 *
 * The engine's own compaction asks a model to rewrite the old turns as a
 * summary; a summary is lossy, and file paths, exact error text and
 * constraints are the first things it loses. This replaces it with a
 * decision: every tool call and its result are scored by Jev, the stale ones
 * are dropped or cut to their head, and everything that stays is the original
 * text, untouched.
 *
 * Method after tamaratran/fast-jev-compaction (MIT), re-implemented for
 * JAO's option and transport conventions. Two `noul` questions per tool call:
 *
 *   call_<id>    does the call still matter, with its input?
 *   result_<id>  is the full output still needed, and not recoverable by
 *                running the tool again?
 *
 *   keepResult ≥ threshold            keep the call and the result whole
 *   else keepCall ≥ threshold         keep the call, cut the result to its head
 *   else                              drop both
 *
 * Only tool calls are candidates. Text of either role is never rewritten, and
 * the first message and the newest `preserveRecentMessages` are pinned. What
 * Jev sees is the conversation with every tool result replaced by a one-line
 * note ("ok, 4213 chars (omitted)"), shrunk in stages until it fits
 * `maxStateTokens`; the questions are packed into as few parallel requests as
 * `maxRequestTokens` allows, each repeating the same state.
 *
 * Pure: the transport is the `ask` argument, so everything here runs under
 * plain Node. Any failure throws and the caller leaves the engine's own
 * compaction to run.
 */
import { estimateTokens, noulOf, packByCost } from './jev-ask'
import type { WireAnswers, WireQuestion } from './jev-ask'

export interface ToolUseLike {
  tool_use_id: string
  tool: string
  input: Record<string, unknown>
  result?: unknown
  text?: string
  isError?: true
  [extra: string]: unknown
}

export interface ToolResultLike {
  tool_use_id: string
  text: string
  isError: boolean
  result?: unknown
  [extra: string]: unknown
}

/** The part of a transcript message compaction reads; extra fields (handle, uuid) ride along untouched. */
export interface CompactMessage {
  role: 'user' | 'assistant'
  text: string
  toolUses?: ToolUseLike[]
  toolResults?: ToolResultLike[]
  handle?: string
  [extra: string]: unknown
}

export interface CompactionOptions {
  /** Score at or above which a question counts as "keep". */
  keepThreshold: number
  /** The first message and the newest N are never touched. */
  preserveRecentMessages: number
  maxStateTokens: number
  maxRequestTokens: number
  /** How much of a result survives when only its call is kept. */
  truncateHeadChars: number
  /** The user prompts (newest first counted from the end) that state the goal Jev judges against. */
  goalPrompts: number
  locale: 'ko' | 'en'
}

export const DEFAULT_COMPACTION: CompactionOptions = {
  keepThreshold: 0.5,
  preserveRecentMessages: 6,
  maxStateTokens: 25000,
  maxRequestTokens: 30000,
  truncateHeadChars: 300,
  goalPrompts: 3,
  locale: 'ko',
}

export type CallVerdict = 'keep' | 'truncate' | 'drop'

export interface CallInfo {
  /** The short id Jev sees: t1, t2, … in transcript order. */
  id: string
  toolUseId: string
  tool: string
  input: string
  /** Index of the assistant message holding the call. */
  callIndex: number
  /** Index of the user message holding the result, when the result lives there. */
  resultIndex: number | null
  resultText: string
  resultChars: number
  isError: boolean
  pinned: boolean
}

export interface CompactionStats {
  calls: number
  pinned: number
  kept: number
  truncated: number
  dropped: number
  unanswered: number
  requests: number
  stateTokens: number
  tokensBefore: number
  tokensAfter: number
  /** (before − after) / before. */
  reduction: number
}

export type CompactionAsk = (state: CompactionState, questions: Record<string, WireQuestion>) => Promise<WireAnswers>

export interface CompactionState {
  context: string
  goal: string
  history: StateEntry[]
}

interface StateEntry {
  i: number
  role: 'user' | 'assistant'
  text: string
  tool_calls?: StateCall[] | string[]
}

interface StateCall {
  id: string
  tool: string
  input: string
  result: string
}

const STATE_CONTEXT: Record<'ko' | 'en', string> = {
  ko: '에이전트 작업 대화의 기록이다. 도구 결과는 길이만 남기고 생략했다. 목표는 사용자의 최근 요청이다.',
  en: "The history of an agent's working conversation. Tool results are omitted down to their length. The goal is the user's latest requests.",
}

// --- indexing ---------------------------------------------------------------

function jsonOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

/** Every tool call of the transcript, paired with its result, in order. Calls with no result yet are pinned. */
export function indexCalls(messages: readonly CompactMessage[], opts: CompactionOptions): CallInfo[] {
  const resultAt = new Map<string, { index: number; text: string; isError: boolean }>()
  messages.forEach((m, index) => {
    for (const r of m.toolResults ?? []) resultAt.set(r.tool_use_id, { index, text: r.text ?? '', isError: r.isError === true })
  })
  const calls: CallInfo[] = []
  const recentFrom = messages.length - Math.max(0, opts.preserveRecentMessages)
  messages.forEach((m, callIndex) => {
    if (m.role !== 'assistant') return
    for (const use of m.toolUses ?? []) {
      const fromResult = resultAt.get(use.tool_use_id)
      const text = fromResult ? fromResult.text : typeof use.text === 'string' ? use.text : ''
      const hasResult = fromResult !== undefined || typeof use.text === 'string'
      calls.push({
        id: `t${calls.length + 1}`,
        toolUseId: use.tool_use_id,
        tool: use.tool,
        input: jsonOf(use.input),
        callIndex,
        resultIndex: fromResult ? fromResult.index : null,
        resultText: text,
        resultChars: text.length,
        isError: fromResult ? fromResult.isError : use.isError === true,
        pinned: callIndex === 0 || callIndex >= recentFrom || (fromResult !== undefined && fromResult.index >= recentFrom) || !hasResult,
      })
    }
  })
  return calls
}

// --- state ------------------------------------------------------------------

function headTail(text: string, max: number): string {
  if (text.length <= max) return text
  const half = Math.floor(max / 2)
  return `${text.slice(0, half)}[… ${text.length - 2 * half} chars omitted …]${text.slice(text.length - half)}`
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

interface Stage {
  inputChars: number
  textChars: number
  /** Share of the foldable (neither first nor recent) messages whose text is folded, oldest first. */
  fold: number
  oneLine: boolean
  dropQuiet: boolean
}

const STAGES: readonly Stage[] = [
  { inputChars: 1000, textChars: Infinity, fold: 0, oneLine: false, dropQuiet: false },
  { inputChars: 200, textChars: Infinity, fold: 0, oneLine: false, dropQuiet: false },
  { inputChars: 60, textChars: Infinity, fold: 0, oneLine: false, dropQuiet: false },
  { inputChars: 60, textChars: 600, fold: 0, oneLine: false, dropQuiet: false },
  { inputChars: 60, textChars: 600, fold: 0.5, oneLine: false, dropQuiet: false },
  { inputChars: 60, textChars: 600, fold: 1, oneLine: false, dropQuiet: false },
  { inputChars: 60, textChars: 600, fold: 1, oneLine: true, dropQuiet: false },
  { inputChars: 60, textChars: 600, fold: 1, oneLine: true, dropQuiet: true },
]

function goalOf(messages: readonly CompactMessage[], count: number): string {
  const prompts = messages.filter((m) => m.role === 'user' && m.text.trim() && !(m.toolResults && m.toolResults.length > 0)).map((m) => m.text.trim())
  return prompts.slice(-Math.max(1, count)).map((t) => cut(t, 600)).join('\n---\n')
}

function stateFor(messages: readonly CompactMessage[], calls: readonly CallInfo[], opts: CompactionOptions, stage: Stage): CompactionState {
  const byUse = new Map(calls.map((c) => [c.toolUseId, c]))
  const recentFrom = messages.length - Math.max(0, opts.preserveRecentMessages)
  const foldable: number[] = []
  messages.forEach((_, i) => {
    if (i > 0 && i < recentFrom) foldable.push(i)
  })
  const folded = new Set(foldable.slice(0, Math.ceil(foldable.length * stage.fold)))
  const history: StateEntry[] = []
  messages.forEach((m, i) => {
    const entries: StateCall[] = []
    for (const use of m.toolUses ?? []) {
      const info = byUse.get(use.tool_use_id)
      if (!info) continue
      entries.push({
        id: info.id,
        tool: info.tool,
        input: cut(info.input, stage.inputChars),
        result: `${info.isError ? 'error' : 'ok'}, ${info.resultChars} chars (omitted)`,
      })
    }
    let text = m.text ?? ''
    if (folded.has(i)) text = text.length > 0 ? `[… ${text.length} chars omitted …]` : ''
    else text = headTail(text, stage.textChars)
    const old = i > 0 && i < recentFrom
    if (stage.dropQuiet && old && entries.length === 0) return
    if (text === '' && entries.length === 0 && !(m.toolResults && m.toolResults.length > 0)) return
    if (text === '' && entries.length === 0) return // a result-only user message: the results live on their calls
    const entry: StateEntry = { i, role: m.role, text }
    if (entries.length > 0) {
      entry.tool_calls = stage.oneLine && old ? entries.map((c) => `${c.id} ${c.tool} ${c.input} → ${c.result}`) : entries
    }
    history.push(entry)
  })
  return { context: STATE_CONTEXT[opts.locale], goal: goalOf(messages, opts.goalPrompts), history }
}

/** The first stage whose state fits `maxStateTokens`; throws when even the smallest does not. */
export function fitState(messages: readonly CompactMessage[], calls: readonly CallInfo[], opts: CompactionOptions): { state: CompactionState; tokens: number } {
  let smallest = 0
  for (const stage of STAGES) {
    const state = stateFor(messages, calls, opts, stage)
    const tokens = estimateTokens(JSON.stringify(state))
    smallest = tokens
    if (tokens <= opts.maxStateTokens) return { state, tokens }
  }
  throw new Error(`history too large for Jev: ${smallest} estimated tokens after every reduction stage (limit ${opts.maxStateTokens})`)
}

// --- questions --------------------------------------------------------------

export function questionsFor(call: CallInfo, locale: 'ko' | 'en'): Record<string, WireQuestion> {
  const who = `${call.id} (${call.tool})`
  if (locale === 'ko') {
    return {
      [`call_${call.id}`]: {
        type: 'noul',
        instructions: `도구 호출 ${who} 는 앞으로의 작업에 여전히 중요해서, 호출했다는 사실과 그 입력을 기록에 남겨야 한다. 이미 끝났고 목표와 무관하거나 이후 호출이 대체했다면 아니오.`,
      },
      [`result_${call.id}`]: {
        type: 'noul',
        instructions: `도구 호출 ${who} 의 전체 출력(${call.resultChars}자)을 원문 그대로 기록에 남겨야 한다. 어시스턴트가 그 내용을 아직 필요로 하고, 도구를 다시 실행해도 같은 내용을 얻을 수 없을 때만 예.`,
      },
    }
  }
  return {
    [`call_${call.id}`]: {
      type: 'noul',
      instructions: `Tool call ${who} should stay in the history: knowing it was made, with its input, still matters for what the assistant does next. No if it is finished, unrelated to the goal, or superseded by a later call.`,
    },
    [`result_${call.id}`]: {
      type: 'noul',
      instructions: `The full output of tool call ${who} (${call.resultChars} chars) should stay in the history verbatim: the assistant still needs its content and could not get it back by running the tool again.`,
    },
  }
}

function questionCost(call: CallInfo): number {
  return estimateTokens(JSON.stringify(questionsFor(call, 'ko'))) + 8
}

/** One verdict per call: both answers must be present to drop or cut; a call Jev left unanswered is kept whole. */
export function verdictFor(answers: WireAnswers, call: CallInfo, threshold: number): CallVerdict | null {
  const keepCall = noulOf(answers, `call_${call.id}`)
  const keepResult = noulOf(answers, `result_${call.id}`)
  if (keepCall === undefined || keepResult === undefined) return null
  if (keepResult >= threshold) return 'keep'
  if (keepCall >= threshold) return 'truncate'
  return 'drop'
}

// --- applying the verdicts ---------------------------------------------------

function truncated(text: string, head: number): string {
  if (text.length <= head) return text
  return `${text.slice(0, head)}\n[… ${text.length - head} chars of this tool result were dropped by JAO compaction; run the tool again if they are needed …]`
}

function withoutHandle<T extends CompactMessage>(m: T): T {
  const copy = { ...m }
  delete copy.handle
  return copy
}

/** The transcript with the verdicts applied. Messages nothing happened to come back as the same objects (they keep their engine handle). */
export function applyVerdicts<T extends CompactMessage>(messages: readonly T[], calls: readonly CallInfo[], verdicts: ReadonlyMap<string, CallVerdict>, headChars: number): T[] {
  const byUse = new Map(calls.map((c) => [c.toolUseId, c]))
  const out: T[] = []
  for (const m of messages) {
    let changed = false
    let toolUses = m.toolUses
    let toolResults = m.toolResults
    if (m.toolUses && m.toolUses.length > 0) {
      const next: ToolUseLike[] = []
      for (const use of m.toolUses) {
        const info = byUse.get(use.tool_use_id)
        const verdict = info ? verdicts.get(info.id) : undefined
        if (verdict === 'drop') {
          changed = true
          continue
        }
        if (verdict === 'truncate' && typeof use.text === 'string' && use.text.length > headChars) {
          changed = true
          const { result: _result, ...rest } = use
          next.push({ ...rest, text: truncated(use.text, headChars) })
          continue
        }
        next.push(use)
      }
      toolUses = next
    }
    if (m.toolResults && m.toolResults.length > 0) {
      const next: ToolResultLike[] = []
      for (const r of m.toolResults) {
        const info = byUse.get(r.tool_use_id)
        const verdict = info ? verdicts.get(info.id) : undefined
        if (verdict === 'drop') {
          changed = true
          continue
        }
        if (verdict === 'truncate' && r.text.length > headChars) {
          changed = true
          const { result: _result, ...rest } = r
          next.push({ ...rest, text: truncated(r.text, headChars) })
          continue
        }
        next.push(r)
      }
      toolResults = next
    }
    if (!changed) {
      out.push(m)
      continue
    }
    const emptied = (m.text ?? '') === '' && (toolUses?.length ?? 0) === 0 && (toolResults?.length ?? 0) === 0
    if (emptied) continue
    out.push({ ...withoutHandle(m), toolUses, toolResults } as T)
  }
  return out
}

/** A rough size of the transcript in tokens: text, call inputs and results, nothing the engine adds around them. */
export function sizeOf(messages: readonly CompactMessage[]): number {
  let total = 0
  for (const m of messages) {
    total += estimateTokens(m.text ?? '')
    for (const u of m.toolUses ?? []) total += estimateTokens(jsonOf(u.input)) + estimateTokens(typeof u.text === 'string' ? u.text : '')
    for (const r of m.toolResults ?? []) total += estimateTokens(r.text ?? '')
  }
  return total
}

// --- the whole pass -----------------------------------------------------------

/**
 * Scores every unpinned tool call with Jev and applies the verdicts. Throws on
 * any transport or fit failure (a state that cannot be made to fit, a request
 * that fails): the caller then leaves compaction to the engine.
 */
export async function compactMessages<T extends CompactMessage>(
  messages: readonly T[],
  ask: CompactionAsk,
  options: Partial<CompactionOptions> = {},
): Promise<{ messages: T[]; stats: CompactionStats; verdicts: Map<string, CallVerdict> }> {
  const opts: CompactionOptions = { ...DEFAULT_COMPACTION, ...options }
  const calls = indexCalls(messages, opts)
  const candidates = calls.filter((c) => !c.pinned)
  const before = sizeOf(messages)
  const verdicts = new Map<string, CallVerdict>()
  let requests = 0
  let stateTokens = 0
  let unanswered = 0
  if (candidates.length > 0) {
    const fitted = fitState(messages, calls, opts)
    stateTokens = fitted.tokens
    const budget = opts.maxRequestTokens - fitted.tokens
    if (budget < Math.max(...candidates.map(questionCost))) {
      throw new Error(`no room for questions beside a ${fitted.tokens}-token state (request limit ${opts.maxRequestTokens})`)
    }
    const groups = packByCost(candidates, questionCost, budget)
    requests = groups.length
    const answered = await Promise.all(
      groups.map(async (group) => {
        const questions: Record<string, WireQuestion> = {}
        for (const call of group) Object.assign(questions, questionsFor(call, opts.locale))
        return { group, answers: await ask(fitted.state, questions) }
      }),
    )
    for (const { group, answers } of answered) {
      for (const call of group) {
        const verdict = verdictFor(answers, call, opts.keepThreshold)
        if (verdict) verdicts.set(call.id, verdict)
        else unanswered += 1
      }
    }
  }
  const result = applyVerdicts(messages, calls, verdicts, opts.truncateHeadChars)
  const after = sizeOf(result)
  const count = (v: CallVerdict) => [...verdicts.values()].filter((x) => x === v).length
  return {
    messages: result,
    verdicts,
    stats: {
      calls: calls.length,
      pinned: calls.length - candidates.length,
      kept: count('keep'),
      truncated: count('truncate'),
      dropped: count('drop'),
      unanswered,
      requests,
      stateTokens,
      tokensBefore: before,
      tokensAfter: after,
      reduction: before > 0 ? (before - after) / before : 0,
    },
  }
}

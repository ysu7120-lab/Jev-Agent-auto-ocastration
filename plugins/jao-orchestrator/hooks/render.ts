/**
 * jao-orchestrator — catalog-constrained rendering with Jev (D-018, option
 * `renderEnabled`, off by default).
 *
 * The idea is json-render's (vercel-labs/json-render): a model never writes
 * markup, it fills in a spec that may only use components from a catalog, and
 * a renderer turns the spec into output. Jev is a decision model — it cannot
 * write text — so here it plays exactly the part the idea leaves to the model
 * that is *allowed* to decide: for each block of an answer it picks which
 * catalog component presents it best. The words never pass through Jev; they
 * are cut out of the original answer by a deterministic parser, so a render
 * cannot invent or lose content.
 *
 *   answer (markdown)
 *     → parseBlocks       headings, paragraphs, lists, tables, code, quotes
 *     → renderQuestions   one `choice` per block that has a real alternative
 *     → Jev               picks a component per block (confidence-gated)
 *     → buildSpec         { root, elements } — json-render's flat tree
 *     → validateSpec      catalog check; unknown type or prop → refused
 *     → renderMarkdown | renderHtml | JSON
 *
 * Specs are untrusted input (they can be pasted back in), so both renderers
 * escape everything and neither emits a link, an image or a script.
 *
 * Pure: the transport is the `ask` argument.
 */
import type { WireAnswers, WireQuestion } from './jev-ask'

export type Locale = 'ko' | 'en'

// --- the catalog ---------------------------------------------------------------

export const CALLOUT_TONES = ['info', 'warning', 'success', 'danger'] as const
export type CalloutTone = (typeof CALLOUT_TONES)[number]

export type ComponentType = 'Page' | 'Heading' | 'Text' | 'List' | 'Steps' | 'Table' | 'KeyValue' | 'Code' | 'Callout' | 'Divider'

export interface Element {
  type: string
  props: Record<string, unknown>
  children: string[]
}

export interface Spec {
  root: string
  elements: Record<string, Element>
}

/** What each component takes, in the words the model-facing description uses. */
export const CATALOG: Record<ComponentType, { props: string; description: string }> = {
  Page: { props: '{}', description: 'The root; its children are the blocks in reading order.' },
  Heading: { props: '{ text: string, level: 1..4 }', description: 'A section title.' },
  Text: { props: '{ text: string }', description: 'A paragraph.' },
  List: { props: '{ items: string[], ordered: boolean }', description: 'Parallel items with no required order, or a numbered list.' },
  Steps: { props: '{ items: string[] }', description: 'Actions to do in order.' },
  Table: { props: '{ headers: string[], rows: string[][] }', description: 'Rows that share the same columns.' },
  KeyValue: { props: '{ pairs: { key: string, value: string }[] }', description: 'Named facts: a label and its value.' },
  Code: { props: '{ text: string, lang?: string }', description: 'Code, a command or a log, kept exactly.' },
  Callout: { props: '{ tone: info|warning|success|danger, text: string }', description: 'A note the reader must not miss.' },
  Divider: { props: '{}', description: 'A break between parts.' },
}

// --- parsing --------------------------------------------------------------------

export type BlockKind = 'heading' | 'paragraph' | 'ulist' | 'olist' | 'table' | 'code' | 'quote' | 'hr'

export interface Block {
  kind: BlockKind
  /** The block's own text with markup markers removed (list items joined by newlines). */
  text: string
  level?: number
  lang?: string
  items?: string[]
  headers?: string[]
  rows?: string[][]
}

const UL = /^\s*[-*•]\s+(.*)$/
const OL = /^\s*\d{1,3}[.)]\s+(.*)$/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

function cells(line: string): string[] {
  const parts = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
  return parts.map((c) => c.trim())
}

/** Splits markdown into blocks. Anything it does not recognise stays a paragraph, so no text is ever dropped. */
export function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const L = (k: number): string => lines[k] ?? ''
  const blocks: Block[] = []
  let i = 0
  const blank = (s: string) => s.trim() === ''
  while (i < lines.length) {
    const line = L(i)
    if (blank(line)) {
      i += 1
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const body: string[] = []
      i += 1
      while (i < lines.length && !L(i).trim().startsWith(fence[1] ?? '```')) {
        body.push(L(i))
        i += 1
      }
      i += 1 // the closing fence (an unclosed one runs to the end)
      blocks.push({ kind: 'code', text: body.join('\n'), lang: fence[2] || undefined })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', text: heading[2] ?? '', level: Math.min(4, (heading[1] ?? '#').length) })
      i += 1
      continue
    }
    if (HR.test(line) && !UL.test(line)) {
      blocks.push({ kind: 'hr', text: '' })
      i += 1
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(L(i + 1)) && L(i + 1).includes('-')) {
      const headers = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && !blank(L(i)) && L(i).includes('|')) {
        const row = cells(L(i))
        while (row.length < headers.length) row.push('')
        rows.push(row.slice(0, headers.length))
        i += 1
      }
      blocks.push({ kind: 'table', text: [headers.join(' | '), ...rows.map((r) => r.join(' | '))].join('\n'), headers, rows })
      continue
    }
    if (line.trimStart().startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && L(i).trimStart().startsWith('>')) {
        body.push(L(i).trimStart().replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push({ kind: 'quote', text: body.join('\n').trim() })
      continue
    }
    const list = UL.test(line) ? UL : OL.test(line) ? OL : null
    if (list) {
      const items: string[] = []
      while (i < lines.length && !blank(L(i))) {
        const m = list.exec(L(i))
        if (m) items.push((m[1] ?? '').trim())
        else if (/^\s{2,}\S/.test(L(i)) && items.length > 0) items[items.length - 1] = `${items[items.length - 1] ?? ''} ${L(i).trim()}`
        else break
        i += 1
      }
      blocks.push({ kind: list === UL ? 'ulist' : 'olist', text: items.join('\n'), items })
      continue
    }
    const body: string[] = []
    while (i < lines.length && !blank(L(i)) && !FENCE.test(L(i)) && !HEADING.test(L(i)) && !(L(i).includes('|') && i + 1 < lines.length && TABLE_SEP.test(L(i + 1)))) {
      body.push(L(i).trim())
      i += 1
    }
    if (body.length === 0) {
      body.push(L(i).trim())
      i += 1
    }
    blocks.push({ kind: 'paragraph', text: body.join('\n') })
  }
  return blocks
}

// --- what a block can become ----------------------------------------------------

export type Presentation = 'text' | 'list' | 'steps' | 'keyvalue' | 'callout_info' | 'callout_warning' | 'callout_success' | 'callout_danger'

const PAIR = /^\s*[-*•]?\s*\**([^:：|]{1,40}?)\**\s*[:：]\s+(\S.*)$/

/** `key: value` pairs when every line is one and there are at least two; else null. */
export function pairsOf(lines: readonly string[]): { key: string; value: string }[] | null {
  if (lines.length < 2) return null
  const pairs: { key: string; value: string }[] = []
  for (const line of lines) {
    const m = PAIR.exec(line)
    if (!m) return null
    pairs.push({ key: (m[1] ?? '').trim(), value: (m[2] ?? '').trim() })
  }
  return pairs
}

const INLINE_STEP = /(?:^|\s)\(?(\d{1,2})[.)]\s+/

/** Items of an inline sequence ("1) a 2) b 3) c") with at least two items, else null. */
export function inlineSteps(text: string): string[] | null {
  if (!INLINE_STEP.test(text)) return null
  const parts = text.split(/(?:^|\s)\(?\d{1,2}[.)]\s+/).map((s) => s.trim()).filter(Boolean)
  return parts.length >= 2 ? parts : null
}

const CALLOUT_MAX_CHARS = 400

/** The presentations a block can really take: each one must be realisable from the block's own text. */
export function optionsFor(block: Block): Presentation[] {
  const lines = block.text.split('\n')
  const callouts: Presentation[] = block.text.length <= CALLOUT_MAX_CHARS ? ['callout_info', 'callout_warning', 'callout_success', 'callout_danger'] : []
  switch (block.kind) {
    case 'paragraph': {
      const out: Presentation[] = ['text', ...callouts]
      if (pairsOf(lines)) out.push('keyvalue')
      if (inlineSteps(block.text)) out.push('steps')
      return out
    }
    case 'ulist': {
      const out: Presentation[] = ['list', 'steps']
      if (pairsOf(block.items ?? [])) out.push('keyvalue')
      return out
    }
    case 'olist':
      return ['steps', 'list']
    case 'quote':
      return ['text', ...callouts]
    default:
      return []
  }
}

/** What a block becomes when Jev has no confident pick: the markup it came in. */
export function nativePresentation(block: Block): Presentation {
  if (block.kind === 'olist') return 'list'
  if (block.kind === 'ulist') return 'list'
  return 'text'
}

const DESCRIPTIONS: Record<Locale, Record<Presentation, string>> = {
  ko: {
    text: '그대로 읽는 평범한 설명 문단',
    list: '순서 없이 나란한 항목 목록 (또는 번호만 붙은 목록)',
    steps: '위에서 아래로 차례대로 해야 하는 단계들',
    keyvalue: '이름과 값으로 이루어진 사실 모음 (항목: 값)',
    callout_info: '본문 흐름 밖에 두는 참고·배경 안내',
    callout_warning: '독자가 놓치면 손해를 보는 주의·경고',
    callout_success: '무엇이 끝났거나 잘 됐다는 확인·결론',
    callout_danger: '되돌릴 수 없거나 위험한 일에 대한 강한 경고',
  },
  en: {
    text: 'ordinary explanatory prose, read straight through',
    list: 'parallel items with no required order (or a plain numbered list)',
    steps: 'actions to take one after another, top to bottom',
    keyvalue: 'named facts, each a label and its value (label: value)',
    callout_info: 'background or a side note kept out of the main flow',
    callout_warning: 'a caution the reader loses by missing',
    callout_success: 'a confirmation that something is done or worked, or a conclusion',
    callout_danger: 'a strong warning about something irreversible or dangerous',
  },
}

const BLOCK_NAME: Record<Locale, Record<BlockKind, string>> = {
  ko: { heading: '제목', paragraph: '문단', ulist: '글머리 목록', olist: '번호 목록', table: '표', code: '코드', quote: '인용', hr: '구분선' },
  en: { heading: 'heading', paragraph: 'paragraph', ulist: 'bullet list', olist: 'numbered list', table: 'table', code: 'code', quote: 'quote', hr: 'rule' },
}

export interface RenderPlan {
  /** Block index → the presentations Jev may choose between. */
  options: Map<number, Presentation[]>
  state: { blocks: { id: string; kind: BlockKind; text: string }[] }
  questions: Record<string, WireQuestion>
}

const STATE_TEXT_CHARS = 600

/** One `choice` per block that has an alternative, all in a single request; blocks past `maxBlocks` stay native. */
export function renderQuestions(blocks: readonly Block[], locale: Locale, maxBlocks = 24): RenderPlan {
  const options = new Map<number, Presentation[]>()
  const questions: Record<string, WireQuestion> = {}
  const state: RenderPlan['state'] = { blocks: [] }
  blocks.forEach((block, index) => {
    const id = `b${index}`
    state.blocks.push({ id, kind: block.kind, text: block.text.length > STATE_TEXT_CHARS ? `${block.text.slice(0, STATE_TEXT_CHARS)}…` : block.text })
    if (options.size >= maxBlocks) return
    const opts = optionsFor(block)
    if (opts.length < 2) return
    options.set(index, opts)
    const criteria: Record<string, string> = {}
    for (const o of opts) criteria[o] = DESCRIPTIONS[locale][o]
    questions[id] = {
      type: 'choice',
      instructions:
        locale === 'ko'
          ? `state.blocks 에서 id 가 ${id} 인 블록(${BLOCK_NAME.ko[block.kind]})의 내용을 읽는 사람에게 전달하기에 가장 알맞은 표현 형식은 무엇인가? 내용이 아니라 그 블록 자체가 하는 역할로 판단한다.`
          : `For the block with id ${id} in state.blocks (a ${BLOCK_NAME.en[block.kind]}), which presentation serves the reader best? Judge by the role the block plays, not by its topic.`,
      criteria,
    }
  })
  return { options, state, questions }
}

/** The presentation Jev chose for each block: only an answer that is one of the offered options and meets the confidence bar. */
export function picksFrom(plan: RenderPlan, answers: WireAnswers, minConfidence: number): Map<number, Presentation> {
  const picks = new Map<number, Presentation>()
  for (const [index, opts] of plan.options) {
    const a = answers[`b${index}`]
    if (!a || a.type !== 'choice' || typeof a.choice !== 'string') continue
    if ((a.confidence ?? 0) < minConfidence) continue
    if ((opts as string[]).includes(a.choice)) picks.set(index, a.choice as Presentation)
  }
  return picks
}

// --- building the spec -----------------------------------------------------------

function stripInline(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim()
}

export function buildSpec(blocks: readonly Block[], picks: ReadonlyMap<number, Presentation>): Spec {
  const elements: Record<string, Element> = {}
  const order: string[] = []
  const add = (type: ComponentType, props: Record<string, unknown>): void => {
    const id = `e${order.length + 1}`
    elements[id] = { type, props, children: [] }
    order.push(id)
  }
  blocks.forEach((block, index) => {
    const choice = picks.get(index) ?? nativePresentation(block)
    switch (block.kind) {
      case 'heading':
        add('Heading', { text: block.text, level: block.level ?? 2 })
        return
      case 'code':
        add('Code', block.lang ? { text: block.text, lang: block.lang } : { text: block.text })
        return
      case 'table':
        add('Table', { headers: block.headers ?? [], rows: block.rows ?? [] })
        return
      case 'hr':
        add('Divider', {})
        return
      default:
    }
    const items = block.items ?? []
    if (choice.startsWith('callout_')) {
      add('Callout', { tone: choice.slice('callout_'.length), text: stripInline(block.text) })
    } else if (choice === 'keyvalue') {
      add('KeyValue', { pairs: pairsOf(block.kind === 'paragraph' ? block.text.split('\n') : items) ?? [] })
    } else if (choice === 'steps') {
      add('Steps', { items: block.kind === 'paragraph' ? (inlineSteps(block.text) ?? [stripInline(block.text)]) : items })
    } else if (choice === 'list') {
      add('List', { items, ordered: block.kind === 'olist' })
    } else {
      add('Text', { text: block.kind === 'paragraph' || block.kind === 'quote' ? block.text : items.join('\n') })
    }
  })
  elements.page = { type: 'Page', props: {}, children: order }
  return { root: 'page', elements }
}

// --- validation --------------------------------------------------------------------

const isStr = (v: unknown): v is string => typeof v === 'string'
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr)
const MAX_ELEMENTS = 500
const MAX_TEXT = 20000

/** Every way the spec leaves the catalog; empty when it is safe to render. */
export function validateSpec(spec: unknown): string[] {
  const errors: string[] = []
  if (!spec || typeof spec !== 'object') return ['spec is not an object']
  const { root, elements } = spec as { root?: unknown; elements?: unknown }
  if (!isStr(root)) errors.push('root must be a string')
  if (!elements || typeof elements !== 'object' || Array.isArray(elements)) return [...errors, 'elements must be an object']
  const map = elements as Record<string, unknown>
  const ids = Object.keys(map)
  if (ids.length > MAX_ELEMENTS) errors.push(`more than ${MAX_ELEMENTS} elements`)
  if (isStr(root) && !(root in map)) errors.push(`root "${root}" is not an element`)
  for (const id of ids) {
    const el = map[id] as Partial<Element> | null
    const at = `elements.${id}`
    if (!el || typeof el !== 'object') {
      errors.push(`${at} is not an object`)
      continue
    }
    const type = el.type as string
    if (!(type in CATALOG)) {
      errors.push(`${at}: "${String(type)}" is not in the catalog`)
      continue
    }
    const props = (el.props ?? {}) as Record<string, unknown>
    const children = el.children ?? []
    if (!Array.isArray(children) || !children.every(isStr)) errors.push(`${at}.children must be a string array`)
    else {
      if (children.length > 0 && type !== 'Page') errors.push(`${at}: ${type} takes no children`)
      for (const c of children) if (!(c in map)) errors.push(`${at}: child "${c}" is not an element`)
    }
    const text = (key: string) => {
      if (!isStr(props[key])) errors.push(`${at}.props.${key} must be a string`)
      else if ((props[key] as string).length > MAX_TEXT) errors.push(`${at}.props.${key} is over ${MAX_TEXT} characters`)
    }
    switch (type as ComponentType) {
      case 'Heading':
        text('text')
        if (!(Number.isInteger(props.level) && (props.level as number) >= 1 && (props.level as number) <= 4)) errors.push(`${at}.props.level must be 1..4`)
        break
      case 'Text':
        text('text')
        break
      case 'List':
        if (!isStrArray(props.items)) errors.push(`${at}.props.items must be a string array`)
        if (typeof props.ordered !== 'boolean') errors.push(`${at}.props.ordered must be a boolean`)
        break
      case 'Steps':
        if (!isStrArray(props.items)) errors.push(`${at}.props.items must be a string array`)
        break
      case 'Table':
        if (!isStrArray(props.headers)) errors.push(`${at}.props.headers must be a string array`)
        if (!Array.isArray(props.rows) || !props.rows.every(isStrArray)) errors.push(`${at}.props.rows must be a string[][]`)
        break
      case 'KeyValue':
        if (!Array.isArray(props.pairs) || !props.pairs.every((p) => p && isStr((p as { key?: unknown }).key) && isStr((p as { value?: unknown }).value))) {
          errors.push(`${at}.props.pairs must be { key, value }[]`)
        }
        break
      case 'Code':
        text('text')
        if (props.lang !== undefined && !isStr(props.lang)) errors.push(`${at}.props.lang must be a string`)
        break
      case 'Callout':
        text('text')
        if (!(CALLOUT_TONES as readonly unknown[]).includes(props.tone)) errors.push(`${at}.props.tone must be one of ${CALLOUT_TONES.join('|')}`)
        break
      default:
    }
  }
  if (errors.length === 0 && isStr(root)) {
    // reachable from the root, no cycles
    const seen = new Set<string>()
    const walk = (id: string, trail: string[]): void => {
      if (trail.includes(id)) {
        errors.push(`cycle at ${[...trail, id].join(' → ')}`)
        return
      }
      if (seen.has(id)) return
      seen.add(id)
      for (const c of (map[id] as Element).children ?? []) walk(c, [...trail, id])
    }
    walk(root, [])
  }
  return errors
}

// --- renderers ----------------------------------------------------------------------

const TONE_LABEL: Record<Locale, Record<CalloutTone, string>> = {
  ko: { info: '참고', warning: '주의', success: '완료', danger: '위험' },
  en: { info: 'Note', warning: 'Warning', success: 'Done', danger: 'Danger' },
}
const STEP_LABEL: Record<Locale, (n: number) => string> = {
  ko: (n) => `${n}단계`,
  en: (n) => `Step ${n}`,
}
const KV_HEAD: Record<Locale, [string, string]> = { ko: ['항목', '내용'], en: ['Item', 'Value'] }

function* ordered(spec: Spec): Generator<Element> {
  for (const id of spec.elements[spec.root]?.children ?? []) {
    const el = spec.elements[id]
    if (el) yield el
  }
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** Markdown for the transcript. The spec must have passed `validateSpec`. */
export function renderMarkdown(spec: Spec, locale: Locale = 'ko'): string {
  const out: string[] = []
  for (const el of ordered(spec)) {
    const p = el.props as Record<string, any>
    switch (el.type as ComponentType) {
      case 'Heading':
        out.push(`${'#'.repeat(p.level)} ${p.text}`)
        break
      case 'Text':
        out.push(p.text)
        break
      case 'List':
        out.push((p.items as string[]).map((t, i) => (p.ordered ? `${i + 1}. ${t}` : `- ${t}`)).join('\n'))
        break
      case 'Steps':
        out.push((p.items as string[]).map((t, i) => `**${STEP_LABEL[locale](i + 1)}** ${t}`).join('\n\n'))
        break
      case 'Table': {
        const headers = p.headers as string[]
        out.push([`| ${headers.map(cell).join(' | ')} |`, `|${headers.map(() => '---').join('|')}|`, ...(p.rows as string[][]).map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n'))
        break
      }
      case 'KeyValue':
        out.push([`| ${KV_HEAD[locale][0]} | ${KV_HEAD[locale][1]} |`, '|---|---|', ...(p.pairs as { key: string; value: string }[]).map((x) => `| ${cell(x.key)} | ${cell(x.value)} |`)].join('\n'))
        break
      case 'Code': {
        const fence = '```'
        out.push(`${fence}${p.lang ?? ''}\n${p.text}\n${fence}`)
        break
      }
      case 'Callout':
        out.push(`> **${TONE_LABEL[locale][p.tone as CalloutTone]}** — ${String(p.text).split('\n').join('\n> ')}`)
        break
      case 'Divider':
        out.push('---')
        break
      default:
    }
  }
  return out.join('\n\n')
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** `**bold**` and `` `code` `` on already-escaped text; nothing else is interpreted, so no link or image can appear. */
function inlineHtml(s: string): string {
  return escapeHtml(s).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
}

const HTML_CSS = `:root{color-scheme:light dark;--fg:#1f2328;--bg:#fff;--mut:#59636e;--line:#d1d9e0;--soft:#f6f8fa;--info:#0969da;--warning:#9a6700;--success:#1a7f37;--danger:#cf222e}
@media(prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--mut:#9198a1;--line:#3d444d;--soft:#151b23;--info:#4493f8;--warning:#d29922;--success:#3fb950;--danger:#f85149}}
body{font:16px/1.65 system-ui,-apple-system,"Segoe UI","Malgun Gothic",sans-serif;color:var(--fg);background:var(--bg);max-width:46rem;margin:2rem auto;padding:0 1rem}
h1,h2,h3,h4{line-height:1.3;margin:1.6em 0 .5em}p{margin:.8em 0}code,pre{font-family:ui-monospace,Consolas,monospace;font-size:.9em}
pre{background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:.8rem 1rem;overflow:auto}code{background:var(--soft);padding:.1em .3em;border-radius:4px}pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid var(--line);padding:.4rem .7rem;text-align:left;vertical-align:top}th{background:var(--soft)}
ol.steps{list-style:none;padding:0;counter-reset:s}ol.steps li{counter-increment:s;margin:.6rem 0;padding-left:3.4rem;position:relative}ol.steps li::before{content:counter(s);position:absolute;left:0;top:0;width:2.2rem;height:2.2rem;border-radius:50%;background:var(--info);color:#fff;text-align:center;line-height:2.2rem;font-weight:600}
.callout{border-left:4px solid var(--c);background:var(--soft);padding:.6rem 1rem;margin:1em 0;border-radius:0 6px 6px 0}.callout b{color:var(--c)}
.info{--c:var(--info)}.warning{--c:var(--warning)}.success{--c:var(--success)}.danger{--c:var(--danger)}hr{border:0;border-top:1px solid var(--line);margin:1.6em 0}`

/** A self-contained HTML document: no script, no external resource, no link. */
export function renderHtml(spec: Spec, locale: Locale = 'ko'): string {
  const body: string[] = []
  for (const el of ordered(spec)) {
    const p = el.props as Record<string, any>
    switch (el.type as ComponentType) {
      case 'Heading':
        body.push(`<h${p.level}>${inlineHtml(p.text)}</h${p.level}>`)
        break
      case 'Text':
        body.push((p.text as string).split(/\n{2,}/).map((para) => `<p>${inlineHtml(para).replace(/\n/g, '<br>')}</p>`).join('\n'))
        break
      case 'List': {
        const tag = p.ordered ? 'ol' : 'ul'
        body.push(`<${tag}>${(p.items as string[]).map((t) => `<li>${inlineHtml(t)}</li>`).join('')}</${tag}>`)
        break
      }
      case 'Steps':
        body.push(`<ol class="steps">${(p.items as string[]).map((t) => `<li>${inlineHtml(t)}</li>`).join('')}</ol>`)
        break
      case 'Table':
        body.push(
          `<table><thead><tr>${(p.headers as string[]).map((h) => `<th>${inlineHtml(h)}</th>`).join('')}</tr></thead><tbody>${(p.rows as string[][])
            .map((r) => `<tr>${r.map((c) => `<td>${inlineHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`,
        )
        break
      case 'KeyValue':
        body.push(
          `<table><thead><tr><th>${KV_HEAD[locale][0]}</th><th>${KV_HEAD[locale][1]}</th></tr></thead><tbody>${(p.pairs as { key: string; value: string }[])
            .map((x) => `<tr><th>${inlineHtml(x.key)}</th><td>${inlineHtml(x.value)}</td></tr>`)
            .join('')}</tbody></table>`,
        )
        break
      case 'Code':
        body.push(`<pre><code>${escapeHtml(p.text)}</code></pre>`)
        break
      case 'Callout':
        body.push(`<div class="callout ${p.tone}"><b>${TONE_LABEL[locale][p.tone as CalloutTone]}</b> ${inlineHtml(p.text).replace(/\n/g, '<br>')}</div>`)
        break
      case 'Divider':
        body.push('<hr>')
        break
      default:
    }
  }
  return `<!doctype html>\n<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">\n<title>JAO render</title><style>${HTML_CSS}</style></head><body>\n${body.join('\n')}\n</body></html>\n`
}

// --- the whole pass ------------------------------------------------------------------

export type RenderAsk = (state: RenderPlan['state'], questions: Record<string, WireQuestion>) => Promise<WireAnswers>

export interface RenderResult {
  spec: Spec
  blocks: number
  decided: number
  /** Blocks Jev was asked about. */
  asked: number
}

/**
 * Turns an answer into a validated spec. A failed Jev request leaves every
 * block in the markup it came in — a render never fails because of Jev — and
 * throws only if the spec itself is invalid, which a parser bug would cause.
 */
export async function planRender(markdown: string, ask: RenderAsk | null, opts: { locale: Locale; minConfidence: number; maxBlocks?: number }): Promise<RenderResult & { jevError?: string }> {
  const blocks = parseBlocks(markdown)
  const plan = renderQuestions(blocks, opts.locale, opts.maxBlocks)
  let picks = new Map<number, Presentation>()
  let jevError: string | undefined
  if (ask && Object.keys(plan.questions).length > 0) {
    try {
      picks = picksFrom(plan, await ask(plan.state, plan.questions), opts.minConfidence)
    } catch (error) {
      jevError = error instanceof Error ? error.message : String(error)
    }
  }
  const spec = buildSpec(blocks, picks)
  const errors = validateSpec(spec)
  if (errors.length > 0) throw new Error(`internal: built spec is invalid: ${errors.slice(0, 3).join('; ')}`)
  return { spec, blocks: blocks.length, decided: picks.size, asked: Object.keys(plan.questions).length, ...(jevError ? { jevError } : {}) }
}

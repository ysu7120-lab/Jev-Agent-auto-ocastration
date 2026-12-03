/**
 * The type contract of jao-orchestrator's session state (`$.state`), named in
 * plugin.json as `"types"`. `claude plugin validate` holds every `$.state`
 * key the module names to this declaration. A contract is self-contained, so
 * the decision's shape is spelled out here rather than imported.
 */

/**
 * The part of a routing decision the band draws: labels and numbers only. It
 * never holds the user's prompt. Structurally a subset of `Decision` in
 * hooks/types.ts.
 */
export type BandDecision = {
  kind: 'chat' | 'lookup' | 'edit' | 'build' | 'analyze' | 'research' | 'plan' | 'operate'
  /** Null from a classifier that reports no confidence. */
  kindConf: number | null
  advisory: boolean
  flags: { heavy: boolean; risky: boolean; prose: boolean; offTopic: boolean; deep: boolean; shallow: boolean }
  placement: 'inline' | 'delegate' | 'background' | 'session'
  role: string | null
  model: string
  effort: 'low' | 'medium' | 'high' | 'xhigh'
  confirm: boolean
  unknownRole?: string
}

export type BandState = {
  /** The decision; null when the classifier gave none (the turn ran as usual). */
  decision: BandDecision | null
  /** Shadow mode: recorded and shown, not applied. */
  shadow: boolean
  /** Classification latency in milliseconds. */
  ms: number
  /** The numbers line (`kind=… depth=… heavy=…`), shown when the band's numbers toggle is on. */
  numbers: string
}

declare module 'claude-code' {
  interface PluginState {
    'jao-orchestrator': { band: BandState | null; bandNumbers: boolean }
  }
}

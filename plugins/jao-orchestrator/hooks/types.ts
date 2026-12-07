/**
 * JAO shared types. These mirror the standard's JSON files under `spec/`:
 * `intents.*.json` (IntentSet), `routing-policy.default.json` (Policy) and
 * `vectors.json` (Vector). `generated.ts` is produced from those files by
 * `tools/sync_intents.py` and typed against this module.
 */

export type Locale = 'ko' | 'en'

/** The nature of the work a request needs (JAO-SPEC §3.3). */
export type Kind = 'chat' | 'lookup' | 'edit' | 'build' | 'analyze' | 'research' | 'plan' | 'operate'

/** Model tiers, cheapest first. `apex` is off unless the policy enables it. */
export type Tier = 'fast' | 'balanced' | 'deep' | 'apex'

/** Reasoning levels the router may ask for. `max` is never requested by the router. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh'

/** Where the work runs (JAO-SPEC §1). */
export type Placement = 'inline' | 'delegate' | 'background' | 'session'

/** A roster role name. The set is the policy's `roles` map; these four are the defaults (JAO-SPEC §4). */
export type Role = string

export const DEFAULT_ROLES: readonly Role[] = ['scout', 'worker', 'expert', 'writer']

/** Conditions `roleWhen` may key on, in the order they are tried: the first one that is true wins (JAO-SPEC §5 step 4). */
export const ROLE_WHEN_ORDER = ['prose', 'heavy', 'deep', 'offTopic'] as const
export type RoleWhenKey = (typeof ROLE_WHEN_ORDER)[number]

/** Named conditions a kind rule may delegate on. */
export type Flag = 'heavy' | 'offTopic' | 'deep'

/** What the classifier answered, normalised. `null` means the question was not asked or not answered. */
export interface Answers {
  kind: string | null
  /** Jev's calibrated confidence in `kind`; null from a backend that reports none. */
  kindConf: number | null
  /** 0..3 along the depth rubric. */
  depth: number | null
  depthConf: number | null
  heavy: number | null
  risky: number | null
  prose: number | null
  /** P(same topic as the recent requests); null when no recent context was sent. */
  continuity: number | null
  probabilities?: Record<string, number>
}

export interface KindRule {
  placement: Placement
  tier: Tier
  effort: Effort
  role: Role | null
  delegateWhen: readonly Flag[]
  /** Role to use instead of `role` when a flag is true; only the first true one (prose → heavy → deep → offTopic) applies. */
  roleWhen?: Partial<Record<RoleWhenKey, Role>>
  /** @deprecated read as `roleWhen.prose`. */
  proseRole?: Role
  neverDelegate?: boolean
}

export interface Thresholds {
  minKindConfidence: number
  minDepthConfidence: number
  minUpgradeConfidence: number
  minDowngradeConfidence: number
  heavy: number
  risky: number
  prose: number
  offTopic: number
  depthUp: number
  depthDown: number
}

export interface RoleSpec {
  agent: string
  purpose: string
  defaultTier: Tier
  defaultEffort: Effort
  /** D-010: when delegating to this role, its tier is at least the main model's tier. */
  tierAtLeastMain?: boolean
  /** D-010: when the main model is already the top tier, do this instead of delegating (the main loop's effort is raised). */
  whenMainIsTop?: { placement: 'inline'; effort: Effort }
}

/** What the router knows about the main loop when it decides (JAO-SPEC §5 input C). */
export interface Current {
  mainEffort?: string | number
  /** The main loop's model id or alias; null/undefined when not yet seen (the D-010 rules then do not apply). */
  mainModel?: string | null
  /** The model the previous turn actually ran on (after any §5 10a switch); null/undefined before the first turn. Used by §5 10b. */
  prevMainModel?: string | null
}

export interface Policy {
  version: string
  tiers: Record<Tier, string>
  tierOrder: readonly Tier[]
  apexEnabled: boolean
  effortOrder: readonly Effort[]
  thresholds: Thresholds
  kinds: Record<Kind, KindRule>
  modifiers: {
    depth: { effortByScore: readonly Effort[] }
    risky: { tier: Tier; minEffort: Effort; placement: Placement; confirm: boolean }
    offTopic: {
      substantialKinds: readonly Kind[]
      substantialPlacement: Placement
      lightKinds: readonly Kind[]
      lightPlacement: Placement
    }
    /** D-011 option: a kind's own delegate/background placement holds only when the request is heavy (flag-driven delegation is unchanged). */
    delegate?: { baseRequiresHeavy: boolean }
  }
  main: {
    routeEffort: boolean
    routeModel: boolean
    delegateEffort: Effort
    /** D-013 option (§5 10a): with routeModel on, switch the main model only to a tier below the current one and never on a deep turn. */
    modelSwitchGuard?: boolean
    /** D-015 option (§5 10b): an undecided turn keeps the previous turn's lower model instead of returning to the main's, when depth is shallow. */
    stickyModel?: boolean
    /** §5 10b: keep the lower model only while answers.depth < this (default 1.0). */
    stickyMaxDepth?: number
    /** §5 10b: never keep a model below this tier on an undecided turn (default balanced). */
    stickyFloorTier?: Tier
  }
  roles: Record<string, RoleSpec>
  handback: {
    maxLines: number
    preferPathsOverContent: boolean
    /** D-011 option: a compliant handback is relayed as is under a one-line lead-in instead of being rewritten. */
    relayVerbatim?: boolean
  }
  /** D-011 option: short approvals ("네, 시작") send the assistant's last proposal as `state.offer` so the classifier judges the approved work. */
  approval?: { sendOffer: boolean; maxChars: number }
}

export interface Flags {
  heavy: boolean
  risky: boolean
  prose: boolean
  offTopic: boolean
  deep: boolean
  shallow: boolean
}

/** The routing decision for one request (JAO-SPEC §5). */
export interface Decision {
  kind: Kind
  kindConf: number | null
  /** True when the classifier reported no confidence: suggest and raise only, never lower or enforce. */
  advisory: boolean
  depth: number | null
  depthConf: number | null
  flags: Flags
  placement: Placement
  /** The roster role to delegate to; null for inline work. */
  role: Role | null
  /** The agent type to spawn (`jao-orchestrator:worker`), or null. */
  agent: string | null
  /** Set when the rule named a role the policy's `roles` map does not define; role and agent are then null (fail-open). */
  unknownRole?: string
  /** D-010: the main model was already the top tier, so the work stays inline at a raised effort instead of going to the role. */
  mainIsTop?: boolean
  tier: Tier
  /** The model alias for `tier` under the policy's tier map. */
  model: string
  effort: Effort
  /** Ask the user before carrying it out (risky execution). */
  confirm: boolean
  raw: Answers
}

/** The router's operating mode: `active` applies decisions, `shadow` only classifies and records them, `off` does nothing. */
export type Mode = 'active' | 'shadow' | 'off'

/** One line of the decision ledger (JAO-SPEC §10, MEASUREMENT.md step 1): labels and numbers only, never the user's text. */
export interface LedgerRow {
  ts: string
  v: 1
  mode: Mode
  provider: 'typesafe' | 'builtin'
  specHash: string
  policyVersion: string
  promptHash: string
  promptChars: number
  recent: number
  classifyMs: number
  decided: boolean
  kind?: Kind
  kindConf?: number | null
  depth?: number | null
  depthConf?: number | null
  heavy?: number | null
  risky?: number | null
  prose?: number | null
  continuity?: number | null
  placement?: Placement
  role?: Role | null
  tier?: Tier
  effort?: Effort
  confirm?: boolean
  hinted: boolean
  mainEffort?: Effort | null
  /** The assistant's last proposal was sent as `state.offer` (approval option). */
  offer?: boolean
  /** Classification samples averaged for this row (classifySamples), present when more than one. */
  samples?: number
}

export interface JevQuestion {
  type: 'choice' | 'score' | 'noul'
  instructions: string
  criteria?: Record<string, string> | readonly string[]
  /** State keys that must be present for the question to be sent. */
  requires_state?: readonly string[]
}

export interface IntentSet {
  version: string
  locale: Locale
  jev_model: string
  questions: Record<string, JevQuestion>
  /** Words a short approval starts with, in this locale (D-011 approval option). */
  approval_cues?: readonly string[]
}

export interface Vector {
  id: string
  answers: Answers
  current: { mainEffort?: string; mainModel?: string }
  /** Optional policy patch laid over the default policy for this case (objects merge, values replace). */
  policy?: Record<string, unknown>
  expect: Record<string, unknown>
}

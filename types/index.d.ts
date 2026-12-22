export type Limit = { percentUsed: number; resetsAt?: string }

// Figures the status line draws.
export type Line = {
  version: string | null
  effort: string | null
  contextPercent: number | null
  contextWindow: number | null
  cacheExpiresAt: number | null
  fiveHour: Limit | null
  sevenDay: Limit | null
  folder: string
  subPath: string
  branch: string | null
}

// `auto` rolls each reply; `on` and `off` hold for the session.
export type Mode = 'auto' | 'on' | 'off'

declare module 'claude-code' {
  interface PluginState {
    gemibo: {
      line: Line
      now: number
      misses: number
      mode: Mode
      isForced: boolean
      chance: number | null
      turnKinds: string[] | null
      cacheOverride: boolean | null
      refreshes: number
    }
  }
}

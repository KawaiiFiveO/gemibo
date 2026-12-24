import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register, Timer } from 'claude-code'

type On = Parameters<Register>[0]

export type CacheOptions = { isOnByDefault: boolean; maxRefreshes: number }

const MINUTE_MS = 60_000
// Claude Code compacts long idle conversations 6 minutes before expiry; refresh has to come first.
const LEAD_MS = 10 * MINUTE_MS
const MIN_TOKENS = 50_000
const MAX_LIMIT_PERCENT = 90

// Asks for haste in words; on some models, an `effort` other than the session's rebuilds the cache.
const PING = 'Cache refresh. Reply with only "OK", with no thinking.'

// Set by `/gemibo cache`; null uses the option.
const cacheOverride = atom({ plugin: 'gemibo', key: 'cacheOverride' } as const, null as boolean | null)
// Refreshes since the last typed prompt.
const refreshes = atom({ plugin: 'gemibo', key: 'refreshes' } as const, 0)

let timer: Timer | undefined
// Expiry the last refresh was sent for. It moves only when a request succeeds, so a failed refresh isn't repeated.
let attemptedExpiry: number | undefined
// Whether the main loop is in a turn. Session status reads busy during compaction too.
let isInTurn = true

export async function isCacheRefreshOn($: Engine, options: CacheOptions): Promise<boolean> {
  return (await read($, cacheOverride)) ?? options.isOnByDefault
}

export async function readRefreshes($: Engine): Promise<number> {
  return (await read($, refreshes)) ?? 0
}

// Expiry of a cache worth refreshing, else null.
async function readExpiry($: Engine, options: CacheOptions): Promise<number | null> {
  if (!(await isCacheRefreshOn($, options))) return null
  if ((await readRefreshes($)) >= options.maxRefreshes) return null

  const { promptCache: cache, rateLimits } = await $.session.usage()
  if (!cache?.isWarm || cache.expiresAt === undefined || cache.ttl !== '1h') return null
  if (cache.expiresAt === attemptedExpiry) return null
  if ((cache.recacheTokens ?? 0) < MIN_TOKENS) return null
  if (rateLimits.some(limit => limit.percentUsed >= MAX_LIMIT_PERCENT)) return null

  return cache.expiresAt
}

async function refresh($: Engine, options: CacheOptions): Promise<void> {
  // Read again: the cache can expire before the timer fires if the computer slept.
  const expiresAt = await readExpiry($, options)
  if (expiresAt === null) return
  if (expiresAt - (await $.clock.now()) > LEAD_MS) return armCacheRefresh($, options)

  attemptedExpiry = expiresAt
  await update($, refreshes, count => (count ?? 0) + 1)
  const reply = await $.model.fork({ prompt: PING })
  const outcome = reply.isAnswered
    ? `read ${reply.usage.cache_read_input_tokens}, wrote ${reply.usage.cache_creation_input_tokens}`
    : reply.reason
  $.ui.log(`cache refresh: ${outcome}`, { to: 'debug' })
  await armCacheRefresh($, options)
}

// Sets the timer for the next refresh, replacing the last one.
export async function armCacheRefresh($: Engine, options: CacheOptions): Promise<void> {
  const expiresAt = await readExpiry($, options)
  const now = await $.clock.now()
  timer?.cancel()
  timer = undefined
  if (expiresAt === null) return

  timer = $.clock.after(Math.max(0, expiresAt - now - LEAD_MS), () => void refresh($, options))
}

export async function resetRefreshes($: Engine): Promise<void> {
  await update($, refreshes, () => 0)
}

export async function setCacheRefresh($: Engine, options: CacheOptions, isOn: boolean): Promise<void> {
  await update($, cacheOverride, () => isOn)
  await resetRefreshes($)
  await armCacheRefresh($, options)
}

// Sets turn state when the mod loads, which can be mid-turn.
export async function readTurn($: Engine): Promise<void> {
  const { state } = await $.session.info()
  isInTurn = state !== undefined && state.status !== 'idle'
}

export function endTurn(agentId?: string): void {
  if (agentId === undefined) isInTurn = false
}

export function registerCacheRefresh(on: On, options: CacheOptions): void {
  on('session.measure', { changed: 'promptCache' }, async ($, e, next) => {
    await armCacheRefresh($, options)

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) isInTurn = true

    return next(e)
  })

  // Skips idle compaction while a refresh is due. Compaction at the context limit runs in a turn.
  on('session.compact', { trigger: 'auto' }, async ($, e, next) => {
    if (e.agentId !== undefined || isInTurn || (await readExpiry($, options)) === null) return next(e)
    $.ui.log('cache refresh: skipped idle compaction', { to: 'debug' })

    return { skip: 'Gemibo is keeping the prompt cache warm' }
  })
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register, SessionRateLimit } from 'claude-code'

import type { Limit, Line } from '../types'
import { isCacheRefreshOn, readRefreshes } from './cache'
import type { CacheOptions } from './cache'

type On = Parameters<Register>[0]

const EMPTY: Line = {
  version: null,
  effort: null,
  contextPercent: null,
  contextWindow: null,
  cacheExpiresAt: null,
  fiveHour: null,
  sevenDay: null,
  folder: '',
  subPath: '',
  branch: null,
}

const line = atom({ plugin: 'gemibo', key: 'line' } as const, EMPTY)
const now = atom({ plugin: 'gemibo', key: 'now' } as const, 0)
// Written by the `prompt.submit` and `tool.call` hooks in `register.tsx`.
const turnKinds = atom({ plugin: 'gemibo', key: 'turnKinds' } as const, null as string[] | null)

// Store key for the last rate limits seen; a new session has none until its first response.
const LIMITS_KEY = 'rateLimits'
const TICK_MS = 60_000

// Default status line colors; `good` defaults to `tint`.
export const STATUS_COLORS = {
  model: '#7dd3fc',
  effort: '#c4a484',
  label: '#475569',
  dim: '#64748b',
  branch: '#5fb877',
  warn: '#d97706',
  bad: '#dc2626',
}

export type StatusColors = typeof STATUS_COLORS & { good: string }

// Gemibo's face per mood; the face within a mood changes each minute.
export const FACES = {
  happy: ['(๑•̀ㅂ•́)و✧', '(^_^)', '(・ω・)', '(•‿•)'],
  thinking: ['(・_・;)', '(￣～￣;)', '(-_-)...', '(°ー°〃)'],
  sly: ['(>.>)', '(<.<)', '(¬‿¬)'],
  analyzing: ['(◎_◎)', '(⊙_⊙)', '(o_O)'],
  stressed: ['(>_<)', '(>﹏<)', '(°ロ°;)'],
  drained: ['(╥﹏╥)', '(T_T)', '(;_;)'],
} as const

export type Mood = keyof typeof FACES

// Drained at a used-up limit, stressed past a critical threshold. While working: analyzing after
// an image or search, sly on a Gemibo turn, else thinking. Happy when idle.
function toMood(figures: Line, kinds: readonly string[] | null, isWorking: boolean): Mood {
  const limits = [figures.fiveHour, figures.sevenDay].map(limit => limit?.percentUsed ?? 0)
  const context = figures.contextPercent ?? 0
  if (context >= 95 || limits.some(percent => percent >= 100)) return 'drained'
  if (context >= 85 || limits.some(percent => percent >= 80)) return 'stressed'
  if (!isWorking) return 'happy'
  if (kinds?.includes('image') || kinds?.includes('search')) return 'analyzing'

  return kinds ? 'sly' : 'thinking'
}

function toFace(mood: Mood, at: number): string {
  const faces = FACES[mood]
  const minute = Math.floor(at / 60_000)

  return faces[(Math.imul(minute, 2654435761) >>> 0) % faces.length] ?? faces[0]
}

// Version from a model id or name, such as `claude-opus-5-5` or `Opus 5.5`.
function toVersion(model: string): string | null {
  const match = /(?:opus|sonnet|haiku|fable)[- ](\d+)(?:[-.](\d{1,2})(?!\d))?/i.exec(model)
  if (!match) return null

  return match[2] ? `${match[1]}.${match[2]}` : (match[1] ?? null)
}

function toLimit(limits: readonly SessionRateLimit[], kind: string): Limit | null {
  const found = limits.find(limit => limit.kind === kind)

  return found ? { percentUsed: found.percentUsed, resetsAt: found.resetsAt } : null
}

function isLive(limit: SessionRateLimit, at: number): boolean {
  return limit.resetsAt !== undefined && Date.parse(limit.resetsAt) > at
}

async function readUsage($: Engine): Promise<Partial<Line>> {
  const usage = await $.session.usage()
  let limits: readonly SessionRateLimit[] = usage.rateLimits

  if (limits.length > 0) {
    await $.store.set(LIMITS_KEY, limits)
  } else {
    const at = await $.clock.now()
    const stored = (await $.store.get(LIMITS_KEY)) as SessionRateLimit[] | undefined
    limits = (stored ?? []).filter(limit => isLive(limit, at))
  }

  return {
    contextPercent: usage.context.percent ?? null,
    contextWindow: usage.context.window || null,
    cacheExpiresAt: usage.promptCache?.expiresAt ?? null,
    fiveHour: toLimit(limits, 'five_hour'),
    sevenDay: toLimit(limits, 'seven_day'),
  }
}

async function readPlace($: Engine): Promise<Partial<Line>> {
  const [cwd, root] = await Promise.all([$.session.cwd(), $.session.root()])
  const toSlash = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  const cwdPath = toSlash(cwd)
  const rootPath = toSlash(root)
  const subPath = cwdPath.startsWith(`${rootPath}/`) ? cwdPath.slice(rootPath.length + 1) : ''
  const copy = await $.vcs.detect({ path: cwd }).catch(() => null)

  return {
    folder: rootPath.split('/').pop() ?? '',
    subPath,
    branch: copy?.branch ?? null,
  }
}

async function merge($: Engine, parts: Partial<Line>): Promise<void> {
  await update($, line, current => ({ ...(current ?? EMPTY), ...parts }))
}

function formatWindow(size: number): string {
  if (size >= 1_000_000) {
    const millions = size / 1_000_000

    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }

  return `${Math.round(size / 1000)}k`
}

function formatReset(resetsAt: string | undefined, at: number): string {
  if (!resetsAt) return ''

  const minutes = Math.floor((Date.parse(resetsAt) - at) / 60_000)
  if (!(minutes > 0)) return ''

  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days > 0) return `${days}d${hours}h`
  if (hours > 0) return `${hours}h${minutes % 60}m`

  return `${minutes}m`
}

// Fills the line and starts the minute tick; called from `session.start`.
export async function startStatusLine($: Engine): Promise<void> {
  const [model, usage, place, at] = await Promise.all([
    $.session.model(),
    readUsage($),
    readPlace($),
    $.clock.now(),
  ])
  await merge($, { version: toVersion(model), ...usage, ...place })
  await update($, now, () => at)

  $.clock.every(TICK_MS, async () => {
    await merge($, await readUsage($))
    const tickAt = await $.clock.now()
    await update($, now, () => tickAt)
  })
}

// `color.good` is the color of a figure below its warning threshold.
export function registerStatusLine(on: On, color: StatusColors, cacheOptions: CacheOptions): void {
  const percentColor = (percent: number, warnAt: number, badAt: number): string => {
    if (percent >= badAt) return color.bad
    if (percent >= warnAt) return color.warn

    return color.good
  }

  // Effort is known only from the main loop's model requests.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      await merge($, {
        version: toVersion(e.model),
        effort: e.effort === undefined ? null : String(e.effort),
      })
    }

    const result = yield* next(e)
    if (e.agentId === undefined) await merge($, await readUsage($))

    return result
  })

  on('classic.PostModelSwitch', async ($, e, next) => {
    const result = await next(e)
    await merge($, { version: toVersion(e.to_model) })

    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await merge($, await readPlace($))

    return result
  })

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (e.props.maxRows < 1) return next(e)

    const figures = await read($, line)
    const at = (await read($, now)) || (await $.clock.now())
    const { Box, Text } = $.ui.resolve(e)

    const limit = (label: string, value: Limit | null) => {
      if (!value) {
        return (
          <Text>
            <Text bold color={color.label}>{`${label}:`}</Text>
            <Text color={color.dim}>N/A</Text>
          </Text>
        )
      }

      const reset = formatReset(value.resetsAt, at)

      return (
        <Text>
          <Text bold color={color.label}>{`${label}:`}</Text>
          <Text color={percentColor(value.percentUsed, 60, 80)}>
            {`${Math.round(value.percentUsed)}%`}
          </Text>
          {reset ? <Text color={color.dim}>{`(${reset})`}</Text> : null}
        </Text>
      )
    }

    const cache = async () => {
      if (!(await isCacheRefreshOn($, cacheOptions))) return null
      // No expiry is reported until the first response after a start or resume.
      if (!figures.cacheExpiresAt) {
        return (
          <Text>
            <Text> </Text>
            <Text bold color={color.label}>Cache:</Text>
            <Text color={color.dim}>N/A</Text>
          </Text>
        )
      }

      const minutes = Math.ceil((figures.cacheExpiresAt - at) / 60_000)

      return (
        <Text>
          <Text> </Text>
          <Text bold color={color.label}>Cache:</Text>
          <Text color={minutes > 0 ? color.good : color.dim}>{minutes > 0 ? `${minutes}m` : 'cold'}</Text>
          <Text color={color.dim}>{`(${await readRefreshes($)}/${cacheOptions.maxRefreshes})`}</Text>
        </Text>
      )
    }

    const context = figures.contextPercent ?? 0
    const model = figures.version ? `Gemibo ${figures.version}` : 'Gemibo'
    const mood = toMood(figures, await read($, turnKinds), e.props.isWorking)
    const moodColor = mood === 'drained' ? color.bad : mood === 'stressed' ? color.warn : color.good

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" width={e.props.columns}>
          <Text wrap="truncate-end">
            <Text color={color.model}>{model}</Text>
            {figures.effort ? (
              <Text>
                <Text color={color.label}>·</Text>
                <Text color={color.effort}>{figures.effort}</Text>
              </Text>
            ) : null}
            <Text color={moodColor}>{` ${toFace(mood, at)}`}</Text>
            <Text color={color.label}> | </Text>
            <Text bold color={color.label}>C:</Text>
            <Text color={percentColor(context, 70, 85)}>{`${Math.round(context)}%`}</Text>
            {figures.contextWindow ? (
              <Text color={color.dim}>{`(${formatWindow(figures.contextWindow)})`}</Text>
            ) : null}
            <Text> </Text>
            {limit('5h', figures.fiveHour)}
            <Text> </Text>
            {limit('7d', figures.sevenDay)}
            {await cache()}
          </Text>
          <Text wrap="truncate-start">
            <Text color={color.dim}>{`/${figures.folder}`}</Text>
            {figures.subPath ? <Text color={color.label}>{`/${figures.subPath}`}</Text> : null}
            {figures.branch ? <Text color={color.branch}>{` ${figures.branch}`}</Text> : null}
          </Text>
        </Box>
        {await next(e)}
      </Box>
    )
  })
}

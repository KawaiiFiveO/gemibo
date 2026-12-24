import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// How long after the last request Claude Code compacts an idle conversation.
const IDLE_COMPACTION = 54 * MINUTE
const PROMPT = { text: 'hi', wait: false, origin: { kind: 'composer' } } as const
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const
const ON = { options: { cacheRefresh: true, statusLine: false } }
const OFF = { options: { statusLine: false } }
const MESSAGES = [{ role: 'user' as const, text: 'hi', toolUses: [] }]

type Scene = { ttl?: '5m' | '1h'; tokens?: number; percentUsed?: number; isFailing?: boolean; status?: 'busy' | 'idle' }

type World = {
  clock: MockClock
  pings: number[]
  request: () => Promise<void>
  expire: () => void
  compact: (input?: { trigger?: string; agentId?: string }) => Promise<boolean>
  startTurn: (agentId?: string) => Promise<void>
  endTurn: (agentId?: string) => Promise<void>
}

// A session whose cache lasts `ttl` from each request, with the times pings were sent.
async function start($: Engine, on: On, scene: Scene = {}): Promise<World> {
  const clock = mock.clock(on)
  mock.store(on)
  const ttl = scene.ttl ?? '1h'
  const pings: number[] = []
  let expiresAt: number | undefined
  let isExpired = false
  let status = scene.status ?? 'idle'

  const cache = () => ({
    isWarm: !isExpired && expiresAt !== undefined && expiresAt > clock.now(),
    expiresAt,
    ttl,
    recacheTokens: scene.tokens ?? 200_000,
  })
  const request = async () => {
    expiresAt = clock.now() + (ttl === '1h' ? HOUR : 5 * MINUTE)
    await $.session.measure({ context: {}, rateLimits: [], promptCache: cache(), changed: ['promptCache'] } as never)
  }

  on('session.usage', () => ({
    value: {
      context: {},
      rateLimits: [{ kind: 'five_hour', percentUsed: scene.percentUsed ?? 10 }],
      promptCache: cache(),
    },
  }) as never)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.info', () => ({ value: { state: { status } } }) as never)
  on('session.compact', () => ({ messages: MESSAGES }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.log', () => ({ value: undefined }) as never)
  on('model.fork', async () => {
    pings.push(clock.now())
    if (scene.isFailing) return { value: { isAnswered: false, reason: 'api-error' } } as never
    await request()

    return {
      value: { isAnswered: true, text: 'OK', usage: { cache_read_input_tokens: 1, cache_creation_input_tokens: 0 } },
    } as never
  })
  await request()

  const expire = () => {
    isExpired = true
  }

  const startTurn = async (agentId?: string) => {
    if (agentId === undefined) status = 'busy'
    await $.turn.start({ text: 'hi', turnId: 'turn-1', agentId })
  }
  const endTurn = async (agentId?: string) => {
    await $.turn.complete({ turnId: 'turn-1', answer: 'hi', durationMs: 1, isAborted: false, reason: 'answer', agentId })
    if (agentId === undefined) status = 'idle'
  }

  // Whether the compaction ran. The session is busy while compacting, as in Claude Code.
  const compact = async (input = {}) => {
    const before = status
    status = 'busy'
    const result = await $.session.compact({ trigger: 'auto', messages: MESSAGES, ...input } as never)
    status = before

    return result.skip === undefined
  }

  await $.session.start({ cwd: 'C:/project', surface: 'terminal', isInteractive: true })

  return { clock, pings, request, expire, compact, startTurn, endTurn }
}

test('refreshes 10 minutes before expiry, 4 times', ON, async ($, on) => {
  const { clock, pings } = await start($, on)
  await clock.advance(49 * MINUTE)
  expect(pings).toEqual([])
  await clock.advance(10 * HOUR)
  expect(pings).toEqual([50, 100, 150, 200].map(minutes => minutes * MINUTE))
})

test('refreshes before idle compaction, which is skipped until refreshes stop', ON, async ($, on) => {
  const { clock, pings, compact } = await start($, on)
  await clock.advance(IDLE_COMPACTION)
  expect(pings.length).toBe(1)
  expect(await compact()).toBe(false)

  await clock.advance(200 * MINUTE - IDLE_COMPACTION)
  expect(pings.length).toBe(4)
  await clock.advance(IDLE_COMPACTION)
  expect(await compact()).toBe(true)
})

test('compaction in a turn, by hand, or of a subagent still runs', ON, async ($, on) => {
  const { compact, startTurn, endTurn } = await start($, on)
  expect(await compact()).toBe(false)
  expect(await compact({ trigger: 'manual' })).toBe(true)
  expect(await compact({ agentId: 'agent-1' })).toBe(true)

  await startTurn('agent-1')
  expect(await compact()).toBe(false)
  await startTurn()
  await endTurn('agent-1')
  expect(await compact()).toBe(true)
  await endTurn()
  expect(await compact()).toBe(false)
})

test('compaction runs when the mod is loaded in a turn, until it ends', ON, async ($, on) => {
  const { compact, endTurn } = await start($, on, { status: 'busy' })
  expect(await compact()).toBe(true)
  await endTurn()
  expect(await compact()).toBe(false)
})

test('idle compaction runs when refresh is off', OFF, async ($, on) => {
  const { compact } = await start($, on)
  expect(await compact()).toBe(true)
})

test('idle compaction runs after a failed refresh', ON, async ($, on) => {
  const { clock, compact } = await start($, on, { isFailing: true })
  await clock.advance(IDLE_COMPACTION)
  expect(await compact()).toBe(true)
})

test('a typed prompt resets the count', ON, async ($, on) => {
  const { clock, pings, request } = await start($, on)
  await clock.advance(10 * HOUR)
  await $.prompt.submit(PROMPT)
  await request()
  await clock.advance(10 * HOUR)
  expect(pings.length).toBe(8)
})

test('a request in between postpones the refresh', ON, async ($, on) => {
  const { clock, pings, request } = await start($, on)
  await clock.advance(30 * MINUTE)
  await request()
  await clock.advance(49 * MINUTE)
  expect(pings).toEqual([])
  await clock.advance(MINUTE)
  expect(pings).toEqual([80 * MINUTE])
})

test('a failed refresh is not repeated', ON, async ($, on) => {
  const { clock, pings } = await start($, on, { isFailing: true })
  await clock.advance(10 * HOUR)
  expect(pings.length).toBe(1)
})

for (const [name, scene] of [
  ['a 5-minute cache', { ttl: '5m' }],
  ['a small context', { tokens: 40_000 }],
  ['a usage limit nearly reached', { percentUsed: 90 }],
] as const) {
  test(`no refresh with ${name}`, ON, async ($, on) => {
    const { clock, pings } = await start($, on, scene)
    await clock.advance(10 * HOUR)
    expect(pings).toEqual([])
  })
}

test('no refresh when the cache expired before the timer fired', ON, async ($, on) => {
  const { clock, pings, expire } = await start($, on)
  await clock.advance(30 * MINUTE)
  expire()
  await clock.advance(10 * HOUR)
  expect(pings).toEqual([])
})

test('off by default; /gemibo cache turns it on and off', OFF, async ($, on) => {
  const { clock, pings, request } = await start($, on)
  await clock.advance(2 * HOUR)
  expect(pings).toEqual([])

  await request()
  await $.command.run({ ...RUN, command: 'gemibo', args: 'cache on' })
  await clock.advance(56 * MINUTE)
  expect(pings.length).toBe(1)

  await $.command.run({ ...RUN, command: 'gemibo', args: 'cache off' })
  await clock.advance(10 * HOUR)
  expect(pings.length).toBe(1)
})

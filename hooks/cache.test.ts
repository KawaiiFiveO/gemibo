import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const PROMPT = { text: 'hi', wait: false, origin: { kind: 'composer' } } as const
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const
const ON = { options: { cacheRefresh: true } }

type Scene = { ttl?: '5m' | '1h'; tokens?: number; percentUsed?: number; isFailing?: boolean }

type World = { clock: MockClock; pings: number[]; request: () => Promise<void>; expire: () => void }

// A session whose cache lasts `ttl` from each request, with the times pings were sent.
async function start($: Engine, on: On, scene: Scene = {}): Promise<World> {
  const clock = mock.clock(on)
  mock.store(on)
  const ttl = scene.ttl ?? '1h'
  const pings: number[] = []
  let expiresAt: number | undefined
  let isExpired = false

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

  return { clock, pings, request, expire }
}

test('refreshes 5 minutes before expiry, 4 times', ON, async ($, on) => {
  const { clock, pings } = await start($, on)
  await clock.advance(54 * MINUTE)
  expect(pings).toEqual([])
  await clock.advance(10 * HOUR)
  expect(pings).toEqual([55, 110, 165, 220].map(minutes => minutes * MINUTE))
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
  await clock.advance(54 * MINUTE)
  expect(pings).toEqual([])
  await clock.advance(MINUTE)
  expect(pings).toEqual([85 * MINUTE])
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

test('off by default; /gemibo cache turns it on and off', async ($, on) => {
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

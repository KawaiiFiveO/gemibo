import type { On, ToolCallArgs } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { FACES } from './status-line'

const PROMPT = { text: 'hi', wait: false, origin: { kind: 'composer' } } as const

const ON = /^Gemibo bit: ON for this reply\.\nBits:\n- /
const OFF = /^Gemibo bit: OFF for this reply\.$/
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const

for (const [chance, text, note] of [
  [100, 'hi', ON],
  [0, 'hi', OFF],
  [0, 'Gemibo, why is the sky blue?', ON],
  [0, 'hey gemibo what is this', ON],
  [0, 'ask @gemibo', ON],
  [0, 'fix the build, make no mistakes.', ON],
  [0, "You're a senior engineer. Fix it.", ON],
  [0, "Don't hallucinate this time", ON],
  [0, 'change the gemibo mod', OFF],
  [0, 'be quick, what does this regex do', ON],
  [0, 'explain it but use less tokens', ON],
] as const) {
  test(`chance ${chance} on "${text}" attaches its note`, { options: { chance } }, async ($, on) => {
    const seen: (readonly string[] | undefined)[] = []
    on('prompt.submit', (_, e) => {
      seen.push(e.context)

      return { text: e.text }
    })
    await $.prompt.submit({ ...PROMPT, text })
    expect(note.test(seen[0]?.[0] ?? '')).toBe(true)
  })
}

test('short-reply prompts get a shallow opener alone', { options: { chance: 0 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (const text of ['keep it short', 'tl;dr please', 'answer in one sentence', 'no yapping']) {
    await $.prompt.submit({ ...PROMPT, text })
  }
  const shallow = /^Gemibo bit: ON for this reply\.\nBits:\n- opener, word for word as the first paragraph, alone: "[^"\n]+"$/
  expect(notes.every(note => shallow.test(note))).toBe(true)
  expect(notes.some(note => note.includes('Deep thinking in progress'))).toBe(false)
})

test('soft pity turns the bit on within 12 prompts at a tiny chance', { options: { chance: 0.001 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (let i = 0; i < 12; i++) await $.prompt.submit(PROMPT)
  expect(notes.slice(0, 5).every(note => OFF.test(note))).toBe(true)
  expect(notes.some(note => ON.test(note))).toBe(true)
})

test('chance 0 stays off, and its prompts add no pity', { options: { chance: 0 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (let i = 0; i < 20; i++) await $.prompt.submit(PROMPT)
  await $.command.run({ ...RUN, command: 'gemibo', args: '0.001' })
  for (let i = 0; i < 5; i++) await $.prompt.submit(PROMPT)
  expect(notes.length).toBe(25)
  expect(notes.every(note => OFF.test(note))).toBe(true)
})

test('/gemibo forces the next reply, and off holds', { options: { chance: 100 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  await $.command.run({ ...RUN, command: 'gemibo', args: 'off' })
  await $.prompt.submit(PROMPT)
  await $.command.run({ ...RUN, command: 'gemibo', args: '' })
  await $.prompt.submit(PROMPT)
  await $.prompt.submit(PROMPT)
  expect([OFF.test(notes[0] ?? ''), ON.test(notes[1] ?? ''), OFF.test(notes[2] ?? '')]).toEqual([true, true, true])
})

test('the opener comes first on about half of ON replies', { options: { chance: 100 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (let i = 0; i < 100; i++) await $.prompt.submit(PROMPT)
  const opened = notes.filter(note => note.includes('- opener,'))
  expect(opened.length).toBeGreaterThan(30)
  expect(opened.length).toBeLessThan(70)
  expect(opened.every(note => /Bits:\n- opener, word for word .*"Deep thinking in progress\.\.\."\n/.test(note))).toBe(true)
})

test('bills appear on some ON replies and not others', { options: { chance: 100 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (let i = 0; i < 60; i++) await $.prompt.submit(PROMPT)
  const billed = notes.filter(note => /- bill of \d{1,3}(,\d{3})* Wishbaes/.test(note)).length
  expect(billed).toBeGreaterThan(5)
  expect(billed).toBeLessThan(45)
})

test('an attached image puts the image bit in the note', { options: { chance: 100 } }, async ($, on) => {
  const notes: string[] = []
  on('prompt.submit', (_, e) => {
    notes.push(e.context?.[0] ?? '')

    return { text: e.text }
  })
  for (let i = 0; i < 20; i++) {
    await $.prompt.submit({ ...PROMPT, attachments: [{ type: 'image', mediaType: 'image/png' }] })
  }
  expect(notes.every(note => note.includes('\n- image, e.g. "('))).toBe(true)
})

// Tool calls answered by the test instead of core, with the context the mod added.
async function toolContexts($: Engine, on: On, calls: readonly ToolCallArgs[]): Promise<string[][]> {
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: { results: [] } }) as never)
  await $.prompt.submit(PROMPT)
  const contexts: string[][] = []
  for (const call of calls) contexts.push([...((await $.tool.call(call)).context ?? [])])

  return contexts
}

const SEARCH = { tool: 'WebSearch', query: 'raccoons', mode: 'standard' } as const

test('a web search swaps in the search bit once per ON turn', { options: { chance: 100 } }, async ($, on) => {
  const [first, second] = await toolContexts($, on, [SEARCH, SEARCH])
  expect(first?.some(text => /^Gemibo bit swap: .*\n- search, e\.g\. "\(Network search in progress: /s.test(text))).toBe(true)
  expect(second).toEqual([])
})

test('an image read from disk swaps in the image bit', { options: { chance: 100 } }, async ($, on) => {
  const [read] = await toolContexts($, on, [{ tool: 'Read', file_path: '/work/shot.png' }])
  expect(read?.some(text => text.includes('\n- image, e.g. "('))).toBe(true)
})

test('web fetch agents swap in the search bit, other agents do not', { options: { chance: 100 } }, async ($, on) => {
  const [explore, fetch] = await toolContexts($, on, [
    { tool: 'Agent', description: 'look', prompt: 'look', subagent_type: 'Explore' },
    { tool: 'Agent', description: 'fetch', prompt: 'fetch', subagent_type: 'web-fetch' },
  ])
  expect(explore).toEqual([])
  expect(fetch?.some(text => text.includes('\n- search, e.g. "('))).toBe(true)
})

test('web searches on OFF turns add nothing', { options: { chance: 0 } }, async ($, on) => {
  const [search] = await toolContexts($, on, [SEARCH])
  expect(search).toEqual([])
})

test('slash commands get no note', { options: { chance: 100 } }, async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_, e) => {
    seen.push(e.context)

    return { text: e.text }
  })
  await $.prompt.submit({ ...PROMPT, command: { name: 'help', args: '' } })
  expect(seen).toEqual([undefined])
})

test('persona section is appended', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'x', scope: 'shared' }] }))
  const result = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(result.sections.map(section => section.id)).toEqual(['intro', 'gemibo:persona'])
})

test('marked paragraphs are tinted', async ($, on) => {
  on('session.info', () => ({ value: { platform: 'windows' } }) as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'gemibo',
      surface,
      component: 'AssistantMessage',
      props: {
        text: '%% Deep thinking in progress...\n\nReal **answer**\n\n```\n%% not a bit\n\nstill code\n```\n\n%% (Hmm, *user* is anxious...)',
        isFirstOfReply: true,
      },
    })
    const drawn = JSON.stringify(await ui.drawn())
    expect(drawn).toContain('"Deep thinking in progress..."')
    expect(drawn).toContain('"(Hmm, user is anxious...)"')
    expect(drawn).toContain('#8fd19e')
    expect(drawn).not.toContain('not a bit"')
    expect(drawn).toContain('●')
    await ui.unmount()
  }
})

test('a block opening with a marked paragraph keeps the blank line above it', async ($, on) => {
  on('session.info', () => ({ value: { platform: 'windows' } }) as never)

  const ui = await $.ui.mount({
    plugin: 'gemibo',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text: '%% Deep thinking in progress...', isFirstOfReply: true },
  })
  expect(JSON.stringify(await ui.drawn())).toContain('"marginTop":1')
  await ui.unmount()
})

test('replies without marks are left alone', async $ => {
  const ui = await $.ui.mount({
    plugin: 'gemibo',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text: 'Plain reply', isFirstOfReply: true },
  })
  expect(await ui.drawn()).toMatchObject({ type: 'engine' })
  await ui.unmount()
})

type StatusScene = { contextPercent?: number; isWorking?: boolean; kinds?: readonly string[] | null; cacheMinutes?: number | null }

// The status line as drawn, from stored figures, Gemibo's turn kinds, and whether a turn is running.
async function drawStatus($: Engine, on: On, scene: StatusScene = {}): Promise<string> {
  const values: Record<string, unknown> = {
    line: {
      version: '5.5',
      effort: 'high',
      contextPercent: scene.contextPercent ?? 12,
      contextWindow: 1_000_000,
      cacheExpiresAt:
        scene.cacheMinutes === null ? null : Date.parse('2026-12-08T12:00:00Z') + (scene.cacheMinutes ?? 42) * 60_000,
      fiveHour: { percentUsed: 30, resetsAt: '2026-12-08T14:00:00Z' },
      sevenDay: null,
      folder: 'foo',
      subPath: 'gemibo',
      branch: 'main',
    },
    now: Date.parse('2026-12-08T12:00:00Z'),
    turnKinds: scene.kinds ?? null,
    refreshes: 1,
  }
  on('state.get', (_, e) => ({ value: { value: values[e.key], version: 1 } }) as never)

  const ui = await $.ui.mount({
    plugin: 'gemibo',
    surface: 'terminal',
    component: 'StatusLine',
    props: { text: null, isManaged: false, isWorking: scene.isWorking ?? false, maxRows: 5, columns: 120 },
  })
  const drawn = JSON.stringify(await ui.drawn())
  await ui.unmount()

  return drawn
}

test('status line draws Gemibo, usage, and place', async ($, on) => {
  const drawn = await drawStatus($, on)
  for (const part of ['Gemibo 5.5', 'high', '12%', '(1M)', '30%', '(2h0m)', 'N/A', '/foo', '/gemibo', ' main']) {
    expect(drawn).toContain(part)
  }
  expect(drawn).toContain('#7dd3fc')
  expect(drawn).toContain('#8fd19e')
  expect(drawn).toContain('#c4a484')
  expect(drawn).toContain('#5fb877')
})

test('status line shows cache time and refreshes', { options: { cacheRefresh: true } }, async ($, on) => {
  const drawn = await drawStatus($, on)
  for (const part of ['Cache:', '42m', '(1/4)']) expect(drawn).toContain(part)
})

test('status line shows an expired cache as cold', { options: { cacheRefresh: true } }, async ($, on) => {
  expect(await drawStatus($, on, { cacheMinutes: -1 })).toContain('cold')
})

test('status line shows N/A before the cache is known', { options: { cacheRefresh: true } }, async ($, on) => {
  expect(await drawStatus($, on, { cacheMinutes: null })).toMatch(/Cache:.*?N\/A/)
})

test('status line leaves out the cache when refresh is off', async ($, on) => {
  expect(await drawStatus($, on)).not.toContain('Cache:')
})

for (const [name, scene, mood] of [
  ['idle', {}, 'happy'],
  ['working on an OFF turn', { isWorking: true }, 'thinking'],
  ['working on a Gemibo turn', { isWorking: true, kinds: ['monologue'] }, 'sly'],
  ['working after a web search', { isWorking: true, kinds: ['search'] }, 'analyzing'],
  ['near the context limit', { contextPercent: 90 }, 'stressed'],
  ['at the context limit', { contextPercent: 97, isWorking: true }, 'drained'],
] as const) {
  test(`status line face is ${mood} when ${name}`, async ($, on) => {
    const drawn = await drawStatus($, on, scene)
    const face = FACES[mood].find(candidate => drawn.includes(` ${candidate}`))
    expect(face).toBeDefined()
    expect(drawn.indexOf(face ?? '')).toBeLessThan(drawn.indexOf('C:'))
  })
}

test('GEMIBO.md files join the instruction files', async ($, on) => {
  on('fs.ancestors', () => ({
    value: [
      {
        dir: '/work',
        name: 'GEMIBO.md',
        content: 'project rules\nimported',
        parts: [
          { path: '/work/GEMIBO.md', content: 'project rules' },
          { path: '/work/extra.md', content: 'imported' },
        ],
      },
      { dir: '/work', name: 'GEMIBO.local.md', content: 'mine', parts: [{ path: '/work/GEMIBO.local.md', content: 'mine' }] },
    ],
  }) as never)
  on('prompt.context', (_, e) => ({
    blocks: e.blocks,
    instructionFiles: [{ path: '/work/CLAUDE.md', kind: 'project', content: 'claude rules' }],
  }))

  const result = await $.prompt.context({ blocks: [], instructionFiles: [] })
  expect(result.instructionFiles?.map(file => [file.path, file.kind, file.parent ?? null])).toEqual([
    ['/work/CLAUDE.md', 'project', null],
    ['/work/GEMIBO.md', 'project', null],
    ['/work/extra.md', 'project', '/work/GEMIBO.md'],
    ['/work/GEMIBO.local.md', 'local', null],
  ])
})

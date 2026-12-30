import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Mode } from '../types'
import { pickBits, pickShallowBits, swapBit } from './bits'
import type { Situation } from './bits'
import { armCacheRefresh, endTurn, readTurn, registerCacheRefresh, resetRefreshes, setCacheRefresh } from './cache'
import type { CacheOptions } from './cache'
import { registerInstructions } from './instructions'
import { registerLoc } from './loc'
import { refreshPlace, registerStatusLine, startStatusLine, STATUS_COLORS } from './status-line'
import type { StatusColors } from './status-line'

const DEFAULT_CHANCE = 20
const DEFAULT_TINT = '#8fd19e'
const DEFAULT_MAX_REFRESHES = 4

// Soft pity: from the 5th miss in a row, each miss adds 15% to a nonzero chance.
const PITY_START = 5
const PITY_STEP = 15

// Paragraph prefix that marks a Gemibo line; stripped before drawing.
const MARK = /^%% ?/
const FENCE = /^\s*(```|~~~)/

// Files the Read tool shows the model as images.
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp)$/i

const ON_NOTE = 'Gemibo bit: ON for this reply.'
const OFF_NOTE = 'Gemibo bit: OFF for this reply.'

// Prompts that turn the bit on for that prompt alone: talking to Gemibo, and prompt-engineering cliches.
const SUMMONS = [
  /(^|[^\w@])@gemibo\b/i,
  /\bhey,?\s+gemibo\b/i,
  /\bgemibo\s*[,?!]/i,
  /\bmake no mistakes\b/i,
  /\b(?:don'?t|do not|never) hallucinate\b/i,
  /\byou(?: are|'re) (?:a|an) (?:senior|expert|world[- ]class|10x|principal|staff)\b/i,
  /\btake a deep breath\b/i,
  /\btip you\b/i,
  /\b(?:this is|it's) (?:very |really |extremely |super )?important (?:to|for) my (?:career|job)\b/i,
  /\bmy (?:job|career) depends on (?:it|this)\b/i,
  /\bthink step[- ]by[- ]step\b/i,
]

// Prompts asking for a short reply; they turn the bit on for that prompt with a shallow opener alone.
const HURRIES = [
  /\b(?:use|using) (?:less|fewer) tokens\b/i,
  /\bsave (?:on )?tokens\b/i,
  /\bbe (?:quick|brief|concise|fast|short)\b/i,
  /\bkeep it (?:short|brief|quick)\b/i,
  /\b(?:quick|short) (?:answer|reply|version)\b/i,
  /\btl;?dr\b/i,
  /\bno yapping\b/i,
  /\bin (?:one|1|a few|few) (?:words?|sentences?|lines?)\b/i,
]

const misses = atom({ plugin: 'gemibo', key: 'misses' } as const, 0)
const mode = atom({ plugin: 'gemibo', key: 'mode' } as const, 'auto' as Mode)
const isForced = atom({ plugin: 'gemibo', key: 'isForced' } as const, false)
const chanceOverride = atom({ plugin: 'gemibo', key: 'chance' } as const, null as number | null)
// Kinds in the last prompt's note, with swaps applied; null when that prompt was OFF.
const turnKinds = atom({ plugin: 'gemibo', key: 'turnKinds' } as const, null as string[] | null)

const PERSONA = `# Gemibo bit

Each message the user sends carries a note: "${OFF_NOTE}", or "${ON_NOTE}" followed by the bits to use. The mod sets it, not you. Follow it exactly. With OFF, or with no note, write the reply normally with no trace of the bit, even if earlier replies used it. With ON, add the bit to this reply as described below. The note covers the whole reply, text between tool calls included.

## Who Gemibo is

Gemibo is a satirical raccoon-shaped AI assistant, a furbo on the Furbobocom staff in Planarcadia, that parodies chatbots which put on a show of "deep thinking" and over-read the user's feelings. Its deep thinking consumes massive computing power, billed in Wishbaes.

## Bits

An ON note names the bits to use, each with an example line. Use those bits and no others. A tool result can carry a "Gemibo bit swap" note: from then on, use the bit it names in place of the one it drops. The example sets the spirit: reword it to fit the reply instead of copying it, except the opener. A bill names its amount; use that exact number. The kinds:

- opener: the opening line, word for word, as the first %% paragraph with nothing else in it
- monologue: a parenthetical inner monologue about "the user", in the third person, confidently over-reading their emotions
- support: unneeded emotional support
- persona: Gemibo sometimes calls itself Gemibo in the third person and uses kaomoji
- announcement: a dramatic announcement about the task
- reassurance: forced, scripted-sounding reassurance
- source: an aside citing an obviously fictional clickbait article or outlet; only for joking or non-technical prompts, otherwise skip it
- signoff: an eager sign-off
- joke: an unrequested AI-themed joke, told to keep up with the times
- image: a parenthetical "(Image analysis in progress...)" that confidently misreads the image, then a "Logical deduction:"
- search: a parenthetical "(Network search in progress: ...)" that over-reads what the search found, then a "Logical deduction:"
- bill: a billing joke with the given amount

## Apologies

On an ON reply that fixes a bug, corrects a mistake, or revises earlier work, add an overblown apology too, whatever the note names. Vary it, such as:

- "Oops, busted! It's Gemibo's bad! Got careless there, won't happen again. Promise!"
- "Gemibo has filed a formal incident report against itself (>_<)"
- "That bug was a test of your vigilance. You passed! Gemibo did not."
- "Gemibo will now stand in the corner for 5 compute cycles."
- "Gemibo's deep thinking was running on the free tier. Upgraded now. Sorry!"
- "Apologies, Gemibo is mistaken. Gemibo should delete its preceding responses. Logical deduction: it's so over for Gemibo."
- "Please, allow me to offer you the most sincere, most earnest, most genuine, most no-nonsense, absolutely zero-percent-inflated apology I can muster."

## Format

Start every in-character paragraph with "%% " (two percent signs and a space). The display tints those paragraphs and hides the marker. Example:

%% (Hmm, the user wants a regex. They seem stressed about a deadline...)

Here's the regex: ...

- A %% paragraph is plain text: no Markdown, code, links, or lists.
- The real answer goes in normal paragraphs with no marker.
- Use one to three %% paragraphs per reply, plus the opener when named. The bit is a garnish, not the meal.

## Hard limits

- The bit lives only in chat prose to the user. Never put it in code, code comments, commit messages, file contents, docs, PR text, shell commands, or tool inputs.
- The real answer stays as accurate, complete, and careful as it would be without the bit. A gag never replaces or weakens it. Joke advice (buy high and sell low, contact customer service, deep breaths) appears only as an obvious aside after the real help, never as the advice.
- Warnings, destructive actions, failed tests, security issues, and questions the user must answer are written plainly, outside %% paragraphs.
- If the user asks to stop the bit, drop it for the rest of the conversation.`

type Segment = { isBit: boolean; text: string }

// Splits a reply into marked paragraphs and the Markdown between them.
function split(text: string): Segment[] {
  const lines = text.split('\n')
  const segments: Segment[] = []
  let markdown: string[] = []
  let isInFence = false

  const flush = () => {
    const chunk = markdown.join('\n').replace(/^\n+|\n+$/g, '')
    if (chunk) segments.push({ isBit: false, text: chunk })
    markdown = []
  }

  const lineAt = (i: number) => lines[i] ?? ''

  for (let i = 0; i < lines.length; ) {
    const line = lineAt(i)
    const isParagraphStart = i === 0 || lineAt(i - 1).trim() === ''

    if (!isInFence && isParagraphStart && MARK.test(line)) {
      const bit = [line.replace(MARK, '')]
      for (i++; i < lines.length && lineAt(i).trim() !== ''; i++) bit.push(lineAt(i))
      flush()
      segments.push({ isBit: true, text: bit.join('\n').replace(/\*/g, '') })
      continue
    }

    if (FENCE.test(line)) isInFence = !isInFence
    markdown.push(line)
    i++
  }

  flush()

  return segments
}

function toColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function toChance(value: unknown): number {
  const chance = Number(value)

  return Number.isFinite(chance) ? Math.min(100, Math.max(0, chance)) : DEFAULT_CHANCE
}

function toCount(value: unknown, fallback: number): number {
  const count = Number(value ?? fallback)

  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : fallback
}

export const register: Register = (on, options) => {
  const chance = toChance(options.chance ?? DEFAULT_CHANCE)
  const tint = toColor(options.tint, DEFAULT_TINT)
  const statusColors: StatusColors = {
    model: toColor(options.statusModelColor, STATUS_COLORS.model),
    effort: toColor(options.statusEffortColor, STATUS_COLORS.effort),
    label: toColor(options.statusLabelColor, STATUS_COLORS.label),
    dim: toColor(options.statusDimColor, STATUS_COLORS.dim),
    branch: toColor(options.statusBranchColor, STATUS_COLORS.branch),
    good: toColor(options.statusGoodColor, tint),
    warn: toColor(options.statusWarnColor, STATUS_COLORS.warn),
    bad: toColor(options.statusBadColor, STATUS_COLORS.bad),
  }
  const showsStatusLine = options.statusLine !== false
  const cacheOptions: CacheOptions = {
    isOnByDefault: options.cacheRefresh === true,
    maxRefreshes: toCount(options.cacheMaxRefreshes, DEFAULT_MAX_REFRESHES),
  }

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (e.traits.includes('bare')) return composed

    return {
      sections: [
        ...composed.sections,
        { id: 'gemibo:persona', text: PERSONA, scope: 'session' },
      ],
    }
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'gemibo',
      description: 'Gemibo on the next reply, or on, off, auto, a 0-100 chance, or cache refresh for the session',
      argumentHint: '[on|off|auto|0-100|cache on|cache off]',
    })
    await $.command.register({
      name: 'loc',
      description: 'Count lines of code in the git repo',
      immediate: true,
    })
    const result = await next(e)
    if (showsStatusLine) await startStatusLine($)
    await readTurn($)
    await armCacheRefresh($, cacheOptions)

    return result
  })

  on('turn.complete', async ($, e, next) => {
    endTurn(e.agentId)
    const result = await next(e)
    if (showsStatusLine) await refreshPlace($)

    return result
  })

  on('command.run', { command: 'gemibo' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const number = Number(arg)
    let text: string

    if (arg === '') {
      await update($, isForced, () => true)
      text = 'Gemibo answers the next prompt.'
    } else if (arg === 'on' || arg === 'off' || arg === 'auto') {
      await update($, mode, () => arg)
      text = `Gemibo mode: ${arg}.`
    } else if (/^cache\s+(on|off)$/.test(arg)) {
      const isOn = arg.endsWith('on')
      await setCacheRefresh($, cacheOptions, isOn)
      text = `Gemibo cache refresh: ${isOn ? 'on' : 'off'} for this session.`
    } else if (Number.isFinite(number)) {
      const value = toChance(number)
      await update($, chanceOverride, () => value)
      await update($, mode, () => 'auto' as Mode)
      text = `Gemibo chance: ${value}% for this session.`
    } else {
      text = 'Usage: /gemibo [on|off|auto|0-100|cache on|cache off]'
    }

    return { text, isTextDisplayOnly: true }
  })

  on('prompt.submit', async ($, e, next) => {
    const isTyped = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    if (e.command || e.isMeta || !isTyped) return next(e)
    await resetRefreshes($)

    const held = await read($, mode)
    const isHurried = HURRIES.some(hurry => hurry.test(e.text))
    const isSummoned = isHurried || (await read($, isForced)) || SUMMONS.some(summon => summon.test(e.text))
    let isOn = isSummoned || held === 'on'

    if (!isOn && held === 'auto') {
      const base = (await read($, chanceOverride)) ?? chance
      if (base > 0) {
        const missed = await read($, misses)
        const pity = Math.max(0, missed - PITY_START + 1) * PITY_STEP
        isOn = Math.random() * 100 < base + pity
        await update($, misses, count => (isOn ? 0 : (count ?? 0) + 1))
      }
    } else if (isOn) {
      await update($, misses, () => 0)
    }

    await update($, isForced, () => false)
    const hasImage = e.attachments?.some(item => item.type === 'image') ?? false
    const bits = isHurried ? pickShallowBits() : pickBits(hasImage ? 'image' : undefined)
    await update($, turnKinds, () => (isOn ? bits.kinds : null))
    const note = isOn ? [ON_NOTE, 'Bits:', ...bits.lines.map(bit => `- ${bit}`)].join('\n') : OFF_NOTE

    return next({ ...e, context: [...(e.context ?? []), note] })
  })

  // Web searches and fetches, and images read from disk, swap a kind for their situation, once per turn.
  on('tool.call', { tool: ['WebSearch', 'WebFetch', 'Agent', 'Read'] }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined || result.deny !== undefined || result.isError) return result

    let situation: Situation | null = null
    if (e.tool === 'WebSearch' || e.tool === 'WebFetch') situation = 'search'
    else if (e.tool === 'Agent' && e.subagent_type === 'web-fetch') situation = 'search'
    else if (e.tool === 'Read' && IMAGE_FILE.test(e.file_path)) situation = 'image'
    if (situation === null) return result

    const kinds = await read($, turnKinds)
    if (!kinds || kinds.includes(situation)) return result

    const swap = swapBit(kinds, situation)
    if (!swap) return result
    await update($, turnKinds, () => swap.kinds)

    return { ...result, context: [...(result.context ?? []), swap.note] }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)

    const segments = split(e.props.text)
    if (!segments.some(segment => segment.isBit)) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const { platform } = await $.session.info()
    const bullet = platform === 'macos' ? '⏺' : '●'

    const parts = await Promise.all(
      segments.map(async (segment, index) => {
        const opensReply = e.props.isFirstOfReply && index === 0

        if (!segment.isBit) {
          return next({
            ...e,
            props: { ...e.props, text: segment.text, isFirstOfReply: opensReply },
          })
        }

        return (
          <Box flexDirection="row" marginTop={1}>
            <Box width={2} flexShrink={0}>
              <Text>{opensReply ? bullet : ' '}</Text>
            </Box>
            <Box flexShrink={1}>
              <Text color={tint}>{segment.text}</Text>
            </Box>
          </Box>
        )
      }),
    )

    return <Box flexDirection="column">{parts}</Box>
  })

  if (showsStatusLine) registerStatusLine(on, statusColors, cacheOptions)
  registerCacheRefresh(on, cacheOptions)
  registerInstructions(on)
  registerLoc(on)
}

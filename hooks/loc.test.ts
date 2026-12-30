import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const
const OPTIONS = { options: { statusLine: false } }
const ROOT = 'C:/projects/shuttle'
const COPY = {
  vcs: 'git',
  root: ROOT,
  mainRoot: ROOT,
  revision: null,
  branch: 'main',
  defaultBranch: 'main',
  remote: null,
}
const REPORT = {
  total: { files: 1_204, code: 13_050 },
  languages: { TypeScript: { files: 1_200, code: 12_100 }, CSS: { files: 4, code: 950 } },
}

type Scene = { isRepo?: boolean; launchers?: string[]; stdout?: string; stderr?: string; exitCode?: number }

// Runs `/loc` from a subfolder, and returns its text with the commands that were started.
async function runLoc($: Engine, on: On, scene: Scene = {}) {
  const started: string[][] = []
  const launchers = scene.launchers ?? ['python3']
  on('session.cwd', () => ({ value: `${ROOT}/src` }) as never)
  on('vcs.detect', () => ((scene.isRepo ?? true) ? COPY : null))
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    started.push(argv)
    const isCheck = argv[1] === '-c'
    const isFound = launchers.includes(argv[0] ?? '')
    const value = isCheck
      ? { exitCode: isFound ? 0 : 1, stdout: '', stderr: '' }
      : { exitCode: scene.exitCode ?? 0, stdout: scene.stdout ?? JSON.stringify(REPORT), stderr: scene.stderr ?? '' }

    return { value } as never
  })
  const result = await $.command.run({ ...RUN, command: 'loc', args: '' })

  return { result, started }
}

test('/loc counts the whole repo and shows languages to the person alone', OPTIONS, async ($, on) => {
  const { result, started } = await runLoc($, on)
  expect(result.text).toBe(
    ['shuttle: 13,050 lines of code in 1,204 files', '  TypeScript  12,100', '  CSS            950'].join('\n'),
  )
  expect(result.isTextDisplayOnly).toBe(true)
  expect(started.at(-1)?.at(-1)).toBe(ROOT)
})

test('/loc skips launchers that fail the version check', OPTIONS, async ($, on) => {
  const { started } = await runLoc($, on, { launchers: ['python'] })
  expect(started.map(argv => argv[0])).toEqual(['python3', 'python', 'python'])
})

for (const [name, scene, text] of [
  ['outside a git repo', { isRepo: false }, 'Not in a git repo.'],
  ['with no Python', { launchers: [] }, '/loc requires Python 3.10 or later.'],
  ['when the count fails', { exitCode: 1, stderr: 'fatal: dubious ownership\n' }, 'Count failed: fatal: dubious ownership'],
  [
    'in a repo with no code',
    { stdout: '{"total": {"files": 0, "code": 0}, "languages": {}}' },
    'shuttle: no code in tracked files.',
  ],
] as const) {
  test(`/loc ${name}`, OPTIONS, async ($, on) => {
    const { result } = await runLoc($, on, scene as Scene)
    expect(result.text).toBe(text)
  })
}

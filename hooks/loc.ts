import type { EngineInterface as Engine, Register } from 'claude-code'

type On = Parameters<Register>[0]

type Counts = { files: number; code: number }
// The part of the `scripts/loc.py --json` report that is shown.
type Report = { total: Counts; languages: Record<string, Counts> }

const LAUNCHERS = ['python3', 'python', 'py']
const VERSION_CHECK = 'import sys; sys.exit(sys.version_info < (3, 10))'

// On Windows, `python3` can be a Microsoft Store stub that starts and fails, so each launcher is run.
async function findPython($: Engine): Promise<string | null> {
  for (const launcher of LAUNCHERS) {
    const result = await $.process.run([launcher, '-c', VERSION_CHECK]).catch(() => null)
    if (result?.exitCode === 0) return launcher
  }

  return null
}

function formatReport(name: string, { total, languages }: Report): string {
  if (total.files === 0) return `${name}: no code in tracked files.`

  const rows = Object.entries(languages).map(([language, { code }]) => [language, code.toLocaleString('en-US')] as const)
  const nameWidth = Math.max(...rows.map(([language]) => language.length))
  const codeWidth = Math.max(...rows.map(([, code]) => code.length))
  const lines = total.code === 1 ? 'line' : 'lines'
  const files = total.files === 1 ? 'file' : 'files'

  return [
    `${name}: ${total.code.toLocaleString('en-US')} ${lines} of code in ${total.files.toLocaleString('en-US')} ${files}`,
    ...rows.map(([language, code]) => `  ${language.padEnd(nameWidth)}  ${code.padStart(codeWidth)}`),
  ].join('\n')
}

async function countRepo($: Engine): Promise<string> {
  const copy = await $.vcs.detect({ path: await $.session.cwd() })
  if (copy?.vcs !== 'git') return 'Not in a git repo.'

  const python = await findPython($)
  if (python === null) return '/loc requires Python 3.10 or later.'

  const script = `${$.plugin.root}/scripts/loc.py`
  const { exitCode, stdout, stderr } = await $.process.run([python, '-I', script, '--json', copy.root])
  if (exitCode !== 0) return `Count failed: ${stderr.trim() || `exit code ${exitCode}`}`

  const name = copy.root.split(/[\\/]/).filter(Boolean).pop() ?? copy.root

  return formatReport(name, JSON.parse(stdout) as Report)
}

export function registerLoc(on: On): void {
  on('command.run', { command: 'loc' }, async $ => {
    const text = await countRepo($).catch((error: unknown) => `Count failed: ${String(error)}`)

    return { text, isTextDisplayOnly: true }
  })
}

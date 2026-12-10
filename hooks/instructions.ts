import type { EngineInterface as Engine, InstructionFile, InstructionFileKind, Register } from 'claude-code'

type On = Parameters<Register>[0]

// GEMIBO.md files, found as CLAUDE.md files are, by name and tier.
const NAMES: readonly [string, InstructionFileKind][] = [
  ['GEMIBO.md', 'project'],
  ['GEMIBO.local.md', 'local'],
]

// Each file in the working directory and the folders above it, root first, with its `@` imports.
async function readProjectFiles($: Engine): Promise<InstructionFile[]> {
  const found = await $.fs.ancestors({ names: NAMES.map(([name]) => name) })

  return found.flatMap(file => {
    const kind = NAMES.find(([name]) => name === file.name)?.[1] ?? 'project'
    const [main, ...imports] = file.parts
    if (!main) return []

    return [
      { path: main.path, kind, content: main.content },
      ...imports.map(part => ({ path: part.path, kind, content: part.content, parent: main.path })),
    ]
  })
}

export function registerInstructions(on: On): void {
  on('prompt.context', async ($, e, next) => {
    const result = await next(e)
    const files = result.instructionFiles ?? e.instructionFiles
    if (files === undefined) return result

    const known = new Set(files.map(file => file.path))
    const added = (await readProjectFiles($)).filter(
      file => !known.has(file.path),
    )
    if (added.length === 0) return result

    return { ...result, instructionFiles: [...files, ...added] }
  })
}

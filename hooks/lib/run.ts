import type { Run, TestCase } from '../../types'
import { languageOf } from './scan'

export type Project = {
  /** Folder the runner starts in, relative to the repository ('' for its root). */
  dir: string
  /** Names of the files in that folder. */
  files: readonly string[]
  packageJson: string
  hasVenv: boolean
}

/** The files that mark the folder a language's test runner starts in. */
export const MARKERS: Record<string, readonly string[]> = {
  python: ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'setup.py', 'tox.ini', 'requirements.txt'],
  js: ['package.json'],
  go: ['go.mod'],
  rust: ['Cargo.toml'],
}

/** Splits a command as a shell would, quotes included, and runs no shell. */
export const splitCommand = (command: string): string[] =>
  [...command.matchAll(/(?:"((?:\\.|[^"\\])*)"|'([^']*)'|[^\s"']+)+/g)].map(one =>
    one[0].replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_, a?: string, b?: string) => a?.replace(/\\(.)/g, '$1') ?? b ?? ''),
  )

const pattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What runs one case, or every case of its file. Undefined: no runner is known. */
export const testCommand = (
  target: Pick<TestCase, 'path' | 'name' | 'group'>,
  isWholeFile: boolean,
  project: Project,
  template: string,
): string[] | undefined => {
  const file =
    project.dir === '' ? target.path : target.path.slice(project.dir.length + 1)
  if (template.trim() !== '') {
    return splitCommand(template)
      .map(part => (isWholeFile && part === '{name}' ? '' : part))
      .map(part => part.replaceAll('{file}', file).replaceAll('{name}', isWholeFile ? '' : target.name))
      .filter((part, at, all) => part !== '' && !(isWholeFile && part === '-k' && all[at + 1] === ''))
  }
  switch (languageOf(target.path)) {
    case 'python': {
      const runner = project.files.includes('uv.lock') ? ['uv', 'run', 'pytest']
        : project.files.includes('poetry.lock') ? ['poetry', 'run', 'pytest']
          : project.hasVenv ? ['.venv/bin/python', '-m', 'pytest']
            : ['python3', '-m', 'pytest']

      return [...runner, '-q', '--no-header', isWholeFile ? file : [file, ...target.group, target.name].join('::')]
    }
    case 'js': {
      const pkg = project.packageJson
      const isVitest = /"vitest"/.test(pkg)
      const isJest = /"(jest|ts-jest|@jest\/\w+|react-scripts)"/.test(pkg)
      // `%s` and `${x}` in a title are filled in per row: match up to the first.
      const title = [...target.group, target.name].join(' ').split(/%\w|\$\{|\$\w/)[0]!
      const only = isWholeFile ? [] : ['-t', pattern(title)]
      if (isVitest) return ['npx', '--no-install', 'vitest', 'run', file, ...only]
      if (isJest) return ['npx', '--no-install', 'jest', file, ...only]

      return undefined
    }
    case 'go': {
      const folder = file.includes('/') ? `./${file.slice(0, file.lastIndexOf('/'))}` : '.'

      return ['go', 'test', folder, ...(isWholeFile ? [] : ['-run', `^${target.name}$`]), '-count=1', '-v']
    }
    case 'rust':
      return ['cargo', 'test', ...(isWholeFile ? [] : [target.name])]
    default:
      return undefined
  }
}

const NONE = /no tests? (ran|found|to run|files? found)|collected 0 items|not found: |\b0 passed\b(?!.*\b[1-9]\d* passed)|No test files found|Tests\s+\d+ skipped \(\d+\)/i

export const judge = (exitCode: number, output: string): Run['status'] => {
  const isEmpty = NONE.test(output) && !/\b[1-9]\d* (passed|failed)\b/.test(output)
  if (isEmpty) return 'error'
  if (exitCode === 0) return 'passed'

  return /\[setup failed\]|\b(No module named pytest|command not found|could not determine executable|ENOENT)\b/i.test(output)
    ? 'error'
    : 'failed'
}

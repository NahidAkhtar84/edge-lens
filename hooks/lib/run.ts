import type { Run, TestCase } from '../../types'
import { isTestPath, languageOf } from './scan'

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

/** Test files and what they lean on: fixtures, snapshots, conftest. */
export const isTestSupport = (path: string): boolean =>
  isTestPath(path) ||
  /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|testdata|fixtures)\//.test(path) ||
  /(^|\/)conftest\.py$/.test(path)

/** The same command for a copy of the project, still using the real one's installed packages. */
export const onOldCopy = (
  argv: readonly string[],
  project: string,
  copy: string,
  root: string,
): { argv: string[]; env: Record<string, string> } => {
  const [first, ...rest] = argv
  const moved =
    first === 'uv' ? ['uv', 'run', '--no-sync', '--project', project, ...rest.slice(1)]
      : first === 'poetry' ? ['poetry', '--project', project, ...rest]
        : first === '.venv/bin/python' ? [`${project}/.venv/bin/python`, ...rest]
          : [...argv]
  const isPython = rest.includes('pytest')

  return {
    argv: moved,
    // Ahead of site-packages, where an editable install points at today's code.
    env: isPython
      ? { PYTHONPATH: [...new Set([copy, `${copy}/src`, root])].join(':'), PYTHONDONTWRITEBYTECODE: '1' }
      : {},
  }
}

/** Whether the test never got to run its checks: a name or file is missing. */
export const failsToLoad = (output: string): boolean =>
  /\b(ImportError|ModuleNotFoundError|NameError|AttributeError: (module|type object))\b|Cannot find module|Failed to resolve import|is not a function|is not a constructor|\bundefined: \w|\[build failed\]|has no field or method|could not compile/.test(output)

/** What a test's two results say about it. */
export const verdict = (now: Run['status'], old: Run['status']): { text: string; isGood?: boolean } | undefined =>
  now === 'running' || old === 'running' || now === 'error' ? undefined
    : now === 'failed' ? { text: 'It fails on the new code, so fix that first.', isGood: false }
      : old === 'failed' ? { text: 'Catches the old behavior: it fails on the old code and passes on the new.', isGood: true }
        : old === 'passed' ? { text: 'Passes on both, so it does not test what changed.' }
          : undefined

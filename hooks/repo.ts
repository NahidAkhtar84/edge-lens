import type { EngineInterface } from 'claude-code'

import type { CompareMode, FileDetail, FileSummary, Snapshot } from '../types'
import { addedFile, countLines, parseDiff } from './lib/diff'
import type { FileDiff } from './lib/diff'
import { callName, casesOf, changedBlocks, isGap, pairUp, relateTests } from './lib/pair'
import { baseName, dirName, isTestPath, languageOf, sameName, stemOf, subjectOf } from './lib/scan'
import { MARKERS } from './lib/run'
import type { Project } from './lib/run'

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const MAX_FILES = 150
const MAX_TESTS = 25
const MAX_BYTES = 600_000

async function git($: EngineInterface, repo: string, args: readonly string[]) {
  const ran = await $.process.run(
    ['git', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args],
    { cwd: repo, env: { GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }, timeoutMs: 60_000 },
  )

  return { ...ran, isOk: ran.exitCode === 0 }
}

async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    const { kind, size } = await $.fs.stat(path)
    if (kind !== 'file' || size > MAX_BYTES) return undefined
    const text = await $.fs.read(path)

    return text.includes('\u0000') ? undefined : text
  } catch {
    return undefined
  }
}

/** Runs `work` over `items`, a few at a time, answers in order. */
async function each<T, R>(items: readonly T[], work: (item: T) => Promise<R>, width = 6) {
  const out: R[] = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const at = next++
        out[at] = await work(items[at]!)
      }
    }),
  )

  return out
}

export async function topOf($: EngineInterface, folder: string) {
  try {
    const { isOk, stdout } = await git($, folder, ['rev-parse', '--show-toplevel'])

    return isOk ? stdout.trim() : undefined
  } catch {
    return undefined
  }
}

/** The repository of the session, its changed submodules, and any Claude edited in. */
export async function findRepos($: EngineInterface, cwd: string, touched: readonly string[]) {
  const top = await topOf($, cwd)
  const paths = new Set<string>()
  if (top !== undefined) {
    paths.add(top)
    const { stdout } = await git($, top, ['status', '--porcelain=v2', '--untracked-files=no'])
    for (const line of stdout.split('\n')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>, sub "S..." for a submodule
      const match = /^1 \S+ S\S+ (?:\S+ ){5}(.+)$/.exec(line)
      if (match !== null) paths.add(`${top}/${match[1]!}`)
    }
  } else {
    const inside = await $.fs.list(cwd).catch(() => [])
    const folders = inside.filter(one => one.kind === 'dir' && !one.name.startsWith('.')).slice(0, 60)
    const found = await each(folders, one => $.fs.exists(`${cwd}/${one.name}/.git`).catch(() => false))
    folders.forEach((one, at) => found[at] && paths.add(`${cwd}/${one.name}`))
  }
  for (const one of touched) paths.add(one)
  const root = top ?? cwd

  return [...paths].map(path => ({
    path,
    label: path === root ? baseName(path)
      : path.startsWith(`${root}/`) ? path.slice(root.length + 1)
        : path,
  }))
}

async function baseOf($: EngineInterface, repo: string, mode: CompareMode, wanted: string) {
  const has = async (ref: string) =>
    (await git($, repo, ['rev-parse', '-q', '--verify', `${ref}^{commit}`, '--'])).isOk
  if (!(await has('HEAD'))) return { ref: EMPTY_TREE, label: 'nothing (no commits yet)' }
  if (mode === 'last') {
    return (await has('HEAD~1'))
      ? { ref: 'HEAD~1', label: 'the commit before last' }
      : { ref: EMPTY_TREE, label: 'nothing (one commit)' }
  }
  if (mode === 'branch') {
    const remote = await git($, repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])
    const names = [wanted, `origin/${wanted}`, remote.stdout.trim(), 'origin/main', 'origin/master', 'main', 'master', 'develop']
    for (const name of names) {
      if (name === '' || name === 'origin/' || name.startsWith('-') || !(await has(name))) continue
      const merge = await git($, repo, ['merge-base', name, 'HEAD'])
      if (merge.isOk) return { ref: merge.stdout.trim(), label: name }
    }
    throw new Error('No base branch found. Set "Base branch" in the plugin options.')
  }

  return { ref: 'HEAD', label: 'the last commit' }
}

export type Loaded = {
  snapshot: Snapshot
  details: Map<string, FileDetail>
  /** Every test file of the repository, by path. */
  tests: string[]
}

export async function loadRepo(
  $: EngineInterface,
  repo: string,
  repos: Snapshot['repos'],
  mode: CompareMode,
  baseBranch: string,
): Promise<Loaded> {
  const base = await baseOf($, repo, mode, baseBranch.trim())
  const [diffed, listed, loose] = await Promise.all([
    git($, repo, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all',
      '--src-prefix=a/', '--dst-prefix=b/', '-M', '-U3', base.ref, '--']),
    git($, repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    git($, repo, ['ls-files', '-z', '--others', '--exclude-standard']),
  ])
  if (!diffed.isOk) throw new Error(diffed.stderr.trim() || 'git diff failed')

  const messages: string[] = []
  const diffs = parseDiff(diffed.stdout)
  if (diffed.isStdoutTruncated) {
    diffs.pop()
    messages.push('The diff is over 4 MB, so some files are missing.')
  }
  const untracked = loose.stdout.split('\0').filter(one => one !== '' && !one.endsWith('/'))
  // Loose files with no code in them are only listed, never read.
  const looseCode = untracked.filter(one => languageOf(one) !== undefined).slice(0, MAX_FILES)
  const looseTexts = await each(looseCode, one => readText($, `${repo}/${one}`))
  looseCode.forEach((path, at) => {
    const text = looseTexts[at]
    if (text !== undefined) diffs.push(addedFile(path, text))
  })

  const byPath = new Map(diffs.map(one => [one.path, one]))
  const tests = [...new Set(listed.stdout.split('\0').filter(isTestPath))]
  const texts = new Map<string, Promise<string | undefined>>()
  const textOf = (path: string) => {
    let text = texts.get(path)
    if (text === undefined) {
      text = readText($, `${repo}/${path}`)
      texts.set(path, text)
    }

    return text
  }

  const code = diffs.filter(one => languageOf(one.path) !== undefined)
  if (code.length > MAX_FILES) {
    messages.push(`Showing the first ${MAX_FILES} of ${code.length} changed code files.`)
  }

  const analysed = await each(code.slice(0, MAX_FILES), async diff => {
    const text = diff.change === 'deleted' ? '' : ((await textOf(diff.path)) ?? '')
    if (isTestPath(diff.path)) {
      const cases = casesOf(diff.path, text, diff)

      return pairUp({ diff, text }, [{ path: diff.path, reason: 'self' }], cases)
    }
    const words = touchedWords(text, diff)
    const paths = await testsFor($, repo, diff, words, tests)
    const read = await each(paths, async path => ({ path, text: (await textOf(path)) ?? '' }))
    // Rust keeps unit tests in the file they test.
    if (diff.path.endsWith('.rs') && /#\[(\w+::)*test\]/.test(text)) {
      read.unshift({ path: diff.path, text })
    }
    const related = relateTests(diff.path, words, read)
    const cases = related.flatMap(one =>
      casesOf(one.path, read.find(file => file.path === one.path)!.text, byPath.get(one.path)),
    )

    return pairUp({ diff, text }, related, cases)
  })

  const details = new Map(analysed.map(one => [one.path, one]))
  const rank = { code: 0, test: 1, other: 2 }
  const files: FileSummary[] = diffs
    .filter(one => languageOf(one.path) === undefined || details.has(one.path))
    .map(diff => {
      const found = details.get(diff.path)
      const fresh = found?.cases.filter(one => one.status !== 'existing') ?? []

      return {
        path: diff.path,
        kind: found === undefined ? 'other' as const : found.isTest ? 'test' as const : 'code' as const,
        change: diff.change,
        ...countLines(diff.hunks),
        functions: found?.pairs.filter(one => one.kind === 'function').length ?? 0,
        gaps: found?.pairs.filter(isGap).length ?? 0,
        cases: found?.cases.length ?? 0,
        newCases: fresh.length,
      }
    })
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.gaps - a.gaps || a.path.localeCompare(b.path))

  for (const diff of diffs) {
    if (!details.has(diff.path) && languageOf(diff.path) === undefined) {
      details.set(diff.path, pairUp({ diff, text: '' }, [], []))
    }
  }

  return {
    snapshot: {
      status: 'ready', repo, repos, base: base.label,
      baseRef: base.ref === EMPTY_TREE ? '' : base.ref, files: files.slice(0, 400),
      message: messages.join(' '),
    },
    details,
    tests,
  }
}

const touchedWords = (text: string, diff: FileDiff): string[] => {
  const blocks = changedBlocks(text, diff)
  const names = new Set<string>()
  for (const hunk of diff.hunks) {
    let at = hunk.newStart
    for (const line of hunk.lines) {
      if (line[0] !== ' ') {
        for (const one of blocks) {
          if (one.startLine <= at && at <= one.endLine) names.add(callName(one.name))
        }
      }
      if (line[0] !== '-') at++
    }
  }

  return [...names]
}

/** Test files worth reading for a source file: named for it, or naming it or its changes. */
async function testsFor(
  $: EngineInterface,
  repo: string,
  diff: FileDiff,
  words: readonly string[],
  tests: readonly string[],
): Promise<string[]> {
  const { path } = diff
  const own = tests.filter(
    one =>
      languageOf(one) === languageOf(path) &&
      (sameName(subjectOf(one), stemOf(path)) ||
        (path.endsWith('.go') && dirName(one) === dirName(path))),
  )
  const stem = /^(index|__init__|mod)$/.test(stemOf(path)) ? baseName(dirName(path)) : stemOf(path)
  const wanted = [stem, ...words.filter(one => one.length >= 6)].filter(one => one !== '').slice(0, 40)
  const known = new Set(tests)
  const { stdout } = await git($, repo, [
    'grep', '-l', '-z', '-I', '-w', '-F', '--untracked', ...wanted.flatMap(one => ['-e', one]),
  ])
  const naming = stdout
    .split('\0')
    .filter(one => known.has(one) && languageOf(one) === languageOf(path))

  return [...new Set([...own, ...naming])].slice(0, MAX_TESTS)
}

/** The folder a test's runner starts in: the nearest one that holds a project file. */
export async function projectOf($: EngineInterface, repo: string, path: string): Promise<Project> {
  const markers = MARKERS[languageOf(path) ?? ''] ?? []
  let dir = dirName(path)
  for (;;) {
    const at = dir === '' ? repo : `${repo}/${dir}`
    const files = (await $.fs.list(at).catch(() => [])).map(one => one.name)
    if (dir === '' || files.some(one => markers.includes(one))) {
      return {
        dir,
        files,
        packageJson: files.includes('package.json') ? ((await readText($, `${at}/package.json`)) ?? '') : '',
        hasVenv: await $.fs.exists(`${at}/.venv/bin/python`).catch(() => false),
      }
    }
    dir = dirName(dir)
  }
}

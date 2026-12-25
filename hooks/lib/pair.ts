import type { FileDetail, Pair, TestCase, TestFile } from '../../types'
import { addedLines, countLines, formatHunks, splitByOwner } from './diff'
import type { FileDiff } from './diff'
import {
  baseName, dirName, isTestPath, languageOf, readable, sameName, scanBlocks, scanCases, stemOf,
  subjectOf,
} from './scan'
import type { Block } from './scan'

const MODULE = '(outside functions)'
/** One drawing holds 100,000 characters of code in all; these stay well under. */
const DIFF_LIMIT = 45_000
const CASE_LIMIT = 8_000

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The word tests would call it by: the method, or its class for a constructor. */
export const callName = (name: string): string => {
  const path = name.split('.')
  const last = path.at(-1)!

  return /^(__init__|constructor|initialize|__construct|new)$/.test(last) && path.length > 1
    ? path.at(-2)!
    : last
}

const mentions = (source: string, word: string) =>
  new RegExp(`(?<![\\w$])${escape(word)}(?![\\w$])`).test(source)

export const casesOf = (
  path: string,
  text: string,
  diff: FileDiff | undefined,
): TestCase[] => {
  const language = languageOf(path)
  if (language === undefined) return []
  const lines = text.split('\n')
  const added = addedLines(diff?.hunks ?? [])
  const seen = new Map<string, number>()

  return scanCases(text, language).map(one => {
    const numbers: number[] = []
    for (let at = one.startLine; at <= one.endLine; at++) {
      if ((lines[at - 1] ?? '').trim() !== '') numbers.push(at)
    }
    const fresh = numbers.filter(at => added.has(at)).length
    const key = [path, ...one.group, one.name].join('::')
    const count = seen.get(key) ?? 0
    seen.set(key, count + 1)

    return {
      id: count === 0 ? key : `${key}#${count}`,
      path,
      name: one.name,
      title: readable(one.name, language),
      group: one.group,
      rows: one.rows,
      startLine: one.startLine,
      endLine: one.endLine,
      source: lines.slice(one.startLine - 1, one.endLine).join('\n'),
      status:
        fresh === 0 ? 'existing' : fresh === numbers.length ? 'new' : 'changed',
    }
  })
}

/** Whether a test file loads the source file, by its import lines. */
export const importsFile = (testText: string, sourcePath: string): boolean => {
  const stem = stemOf(sourcePath)
  const generic = /^(index|__init__|main|mod|lib|utils?|helpers?|types?|models?|views?)$/i.test(stem)
  const folder = baseName(dirName(sourcePath))
  const names = generic && folder !== '' ? [`${folder}[./\\\\:]+${escape(stem)}`] : [escape(stem)]
  if (/^(index|__init__|mod)$/.test(stem) && folder !== '') names.push(escape(folder))
  const line = /^.*\b(import|from|require|require_relative|use|using|mock|jest\.mock|vi\.mock)\b.*$/gm
  const word = new RegExp(`(?<![\\w$-])(${names.join('|')})(?![\\w$-])`)

  return [...testText.matchAll(line)].some(one => word.test(one[0]))
}

export const changedBlocks = (text: string, diff: FileDiff): Block[] => {
  const language = languageOf(diff.path)
  if (language === undefined) return []

  return scanBlocks(text, language)
}

/** Which test files belong to a source file, strongest reason first. */
export const relateTests = (
  sourcePath: string,
  words: readonly string[],
  tests: readonly { path: string; text: string }[],
): TestFile[] => {
  const order: TestFile['reason'][] = ['self', 'name', 'package', 'import', 'mention']
  const found: TestFile[] = []
  for (const test of tests) {
    const isSame = languageOf(test.path) === languageOf(sourcePath)
    if (!isSame) continue
    const reason =
      test.path === sourcePath ? 'self'
        : sameName(subjectOf(test.path), stemOf(sourcePath)) ? 'name'
          : sourcePath.endsWith('.go') && dirName(test.path) === dirName(sourcePath) ? 'package'
            : importsFile(test.text, sourcePath) ? 'import'
              : words.some(word => word.length >= 6 && mentions(test.text, word)) ? 'mention'
                : undefined
    if (reason !== undefined) found.push({ path: test.path, reason })
  }

  return found.sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason))
}

export type Source = {
  diff: FileDiff
  /** The file as it stands, '' when deleted. */
  text: string
}

/** The changed parts of a file, each with the cases that mention it by name. */
export const pairUp = (
  source: Source,
  testFiles: readonly TestFile[],
  cases: readonly TestCase[],
): FileDetail => {
  const { diff, text } = source
  const isTest = isTestPath(diff.path)
  const blocks = isTest ? [] : changedBlocks(text, diff)
  const parts = splitByOwner(diff.hunks, line => {
    let owner: Block | undefined
    for (const block of blocks) {
      if (block.startLine <= line && line <= block.endLine) owner = block
    }

    return owner === undefined ? MODULE : `${owner.startLine}:${owner.name}`
  })

  let room = DIFF_LIMIT
  const pairs: Pair[] = []
  for (const [id, hunks] of parts) {
    const block = blocks.find(one => `${one.startLine}:${one.name}` === id)
    const { text: shown, isCut } = formatHunks(hunks, Math.max(400, Math.min(20_000, room)))
    room -= shown.length
    pairs.push({
      id: `${diff.path}#${block?.name ?? MODULE}@${pairs.length}`,
      name: block?.name ?? (isTest ? baseName(diff.path) : MODULE),
      kind: block?.kind ?? 'module',
      ...countLines(hunks),
      diff: shown,
      isCut,
      caseIds:
        isTest
          ? cases.filter(one => one.path === diff.path && one.status !== 'existing').map(one => one.id)
          : block === undefined
            ? []
            : cases
                .filter(one => mentions(one.source, callName(block.name)))
                .map(one => one.id),
    })
  }
  // Functions first, in file order; the code around them after.
  pairs.sort((a, b) => Number(a.kind === 'module') - Number(b.kind === 'module'))

  const paired = new Set(pairs.flatMap(one => one.caseIds))
  // A file that only mentions a changed name brings those cases, not the rest.
  const strong = new Set(testFiles.filter(one => one.reason !== 'mention').map(one => one.path))
  const others = cases.filter(
    one => !paired.has(one.id) && (strong.has(one.path) || one.path === diff.path),
  )
  const shown = [...cases.filter(one => paired.has(one.id)), ...others].slice(0, 300)

  return {
    path: diff.path,
    isTest,
    pairs,
    cases: shown.map(one =>
      one.source.length > CASE_LIMIT
        ? { ...one, source: `${one.source.slice(0, CASE_LIMIT)}\n...` }
        : one,
    ),
    otherIds: others.map(one => one.id).filter(id => shown.some(one => one.id === id)),
    testFiles: [...testFiles],
    note: diff.isBinary
      ? 'Binary file, nothing to show.'
      : diff.hunks.length === 0
        ? 'Only the name or the mode changed.'
        : '',
  }
}

export const isGap = (pair: Pair) => pair.kind === 'function' && pair.caseIds.length === 0

/** Where a first test for this file would go, following what the repository has. */
export const newTestPath = (sourcePath: string, tests: readonly string[]): string | undefined => {
  const language = languageOf(sourcePath)
  const stem = stemOf(sourcePath)
  const folder = dirName(sourcePath)
  const join = (dir: string, name: string) => (dir === '' ? name : `${dir}/${name}`)
  if (language === 'go') return join(folder, `${stem}_test.go`)
  if (language === 'js') {
    const extension = /\.\w+$/.exec(sourcePath)![0]
    const sample = tests.find(one => languageOf(one) === 'js')
    const kind = sample !== undefined && /\.spec\./.test(sample) ? 'spec' : 'test'
    const name = `${stem}.${kind}${extension}`

    return sample !== undefined && /(^|\/)__tests__\//.test(sample)
      ? join(join(folder, '__tests__'), name)
      : join(folder, name)
  }
  if (language === 'python') {
    const folders = tests.filter(one => languageOf(one) === 'python').map(dirName)
    // The test folder that shares the longest path with the source.
    const shared = (dir: string) => {
      const a = dir.split('/')
      const b = folder.split('/')
      let at = 0
      while (at < a.length && a[at] === b[at]) at++

      return at
    }
    const best = [...new Set(folders)].sort(
      (a, b) => shared(b) - shared(a) || a.length - b.length,
    )[0]

    return join(best ?? 'tests', `test_${stem}.py`)
  }

  return undefined
}

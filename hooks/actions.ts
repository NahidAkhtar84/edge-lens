import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions } from 'claude-code'

import type { Band, CompareMode, Editor, FileDetail, Pair, Run, TestCase, TestFile, View } from '../types'
import { editHunk, formatHunks } from './lib/diff'
import { newTestPath } from './lib/pair'
import { testCommand } from './lib/run'
import { dirName, isTestPath, languageOf } from './lib/scan'
import { askClaude, drawable, gapBefore, newFile, replaceLines, scaffold } from './lib/write'
import { runOnOld, runTest } from './old'
import { findRepos, loadRepo, projectOf, topOf } from './repo'
import { EMPTY_SNAPSHOT, EMPTY_VIEW, PANE } from './state'

// The validator reads each state value off a const of the file that uses it.
const view = atom({ plugin: 'edge-lens', key: 'view' } as const, EMPTY_VIEW, { shape: 'view-1' })
const snapshot = atom({ plugin: 'edge-lens', key: 'snapshot' } as const, EMPTY_SNAPSHOT, { shape: 'snapshot-2' })
const detail = atom({ plugin: 'edge-lens', key: 'detail' } as const, null as FileDetail | null, { shape: 'detail-1' })
const editor = atom({ plugin: 'edge-lens', key: 'editor' } as const, null as Editor | null, { shape: 'editor-1' })
const runs = atom({ plugin: 'edge-lens', key: 'runs' } as const, {} as Record<string, Run>, { shape: 'runs-1' })
const band = atom({ plugin: 'edge-lens', key: 'band' } as const, null as Band | null, { shape: 'band-1' })

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

let options: PluginOptions = {}
let details = new Map<string, FileDetail>()
let tests: string[] = []
let ticket = 0
/** Typed but not yet previewed; a redraw must not put older text back. */
let typed: string | undefined
const touched: string[] = []

const text = (key: string) => (typeof options[key] === 'string' ? (options[key] as string) : '')

/** Runs a press's work; what goes wrong is said, never lost. */
export async function attempt($: EngineInterface, work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    $.ui.toast(`Edge Lens: ${messageOf(error)}`)
  }
}

export async function show($: EngineInterface, path: string) {
  typed = undefined
  await update($, editor, () => null)
  await update($, view, one => ({ ...one, path, openCase: '', collapsed: [], showOther: false }))
  await update($, detail, () => details.get(path) ?? null)
}

export async function refresh($: EngineInterface) {
  const mine = ++ticket
  await update($, snapshot, one => ({ ...one, status: 'loading' as const }))
  try {
    const { repo: wanted, mode } = await read($, view)
    const repos = await findRepos($, await $.session.root(), touched)
    if (repos.length === 0) throw new Error('This folder holds no git repository.')
    const chosen = repos.find(one => one.path === wanted)
    const order = chosen !== undefined ? [chosen] : [
      ...repos.filter(one => touched.includes(one.path)),
      ...repos.filter(one => !touched.includes(one.path)),
    ].slice(0, 6)
    let loaded = await loadRepo($, order[0]!.path, repos, mode, text('baseBranch'))
    // With no choice made, open on a repository that has code to show.
    for (const one of order.slice(1)) {
      if (loaded.snapshot.files.some(file => file.kind !== 'other')) break
      const next = await loadRepo($, one.path, repos, mode, text('baseBranch')).catch(() => undefined)
      if (next?.snapshot.files.some(file => file.kind !== 'other')) loaded = next
    }
    if (mine !== ticket) return
    details = loaded.details
    tests = loaded.tests
    const { path } = await read($, view)
    const next = details.has(path) ? path : (loaded.snapshot.files.find(one => details.has(one.path))?.path ?? '')
    await update($, snapshot, () => loaded.snapshot)
    // Results speak of the code as it was read before; only what still runs stays.
    await update($, runs, all => Object.fromEntries(Object.entries(all).filter(([, one]) => one.status === 'running')))
    await update($, view, one => ({ ...one, repo: loaded.snapshot.repo, path: next }))
    await update($, detail, () => details.get(next) ?? null)
  } catch (error) {
    if (mine !== ticket) return
    details = new Map()
    await update($, snapshot, one => ({
      ...EMPTY_SNAPSHOT, repo: one.repo, repos: one.repos, status: 'error' as const, message: messageOf(error),
    }))
    await update($, detail, () => null)
  }
}

export async function select($: EngineInterface, change: Partial<Pick<View, 'repo' | 'mode'>>) {
  typed = undefined
  await update($, editor, () => null)
  await update($, runs, () => ({}))
  await update($, view, one => ({ ...one, ...change, path: '', openCase: '' }))
  await refresh($)
}

export async function isOpen($: EngineInterface) {
  return (await $.ui.panes()).some(one => one.id === PANE)
}

export async function open($: EngineInterface, isFull: boolean) {
  await update($, band, () => null)
  await $.ui.open({ id: PANE, title: 'Edge Lens', ...(isFull ? { placement: 'full' as const } : {}) })
  // The first look reads the repository; the pane says so meanwhile.
  void refresh($)
}

async function absolute($: EngineInterface, path: string) {
  return `${(await read($, snapshot)).repo}/${path}`
}

export async function openFile($: EngineInterface, path: string) {
  const full = await absolute($, path)
  const { version } = await $.fs.stat(full)

  if (version === undefined) throw new Error('This file cannot be edited safely here.')

  return { text: await $.fs.read(full), version }
}

export async function start($: EngineInterface, next: Editor) {
  typed = undefined
  await update($, editor, () => next)
  await update($, view, one => ({ ...one, side: 'tests' as const, collapsed: one.collapsed.filter(id => id !== next.pairId) }))
}

/** The case a new one goes after: the last that covers this part, else the last of the closest file. */
const anchorOf = (file: FileDetail, pair: Pair | undefined): TestCase | undefined => {
  const covering = file.cases.filter(one => pair?.caseIds.includes(one.id))
  const near = file.testFiles.find((one: TestFile) => one.reason !== 'mention')?.path
  const pool = covering.length > 0 ? covering : file.cases.filter(one => one.path === near)
  const first = pool[0]?.path

  return pool.filter(one => one.path === first).at(-1)
}

export async function describe($: EngineInterface, pair: Pair | undefined) {
  const file = await read($, detail)
  if (file === null) return
  await start($, {
    kind: 'describe', step: 'write', pairId: pair?.id ?? '',
    symbol: pair?.kind === 'module' ? '' : (pair?.name ?? ''),
    testPath: anchorOf(file, pair)?.path ?? file.testFiles.find(one => one.reason === 'name')?.path ?? '',
    startLine: 0, endLine: 0, original: '', draft: '', version: 0, diff: '', error: '',
  })
}

export async function ask($: EngineInterface) {
  const now = await read($, editor)
  const file = await read($, detail)
  if (now === null || file === null) return
  const words = (typed ?? now.draft).trim()
  if (words === '') {
    await update($, editor, one => one && { ...one, error: 'Describe the edge case first.' })

    return
  }
  const prompt = askClaude({
    text: words,
    sourcePath: await absolute($, file.path),
    symbol: now.symbol,
    testPath: now.testPath === '' ? '' : await absolute($, now.testPath),
  })
  // It waits for the running turn; the press is over as soon as it is sent.
  $.prompt
    .submit({ text: prompt, consent: 'Pressed "Ask Claude to write it" in Edge Lens' })
    .catch((error: unknown) => $.ui.toast(`Edge Lens: ${messageOf(error)}`))
  typed = undefined
  await update($, editor, () => null)
  $.ui.toast('Sent to Claude. The new test shows here when the turn ends.')
}

/** From the description to a scaffold the person fills in. */
export async function writeMyself($: EngineInterface) {
  const now = await read($, editor)
  const file = await read($, detail)
  if (now === null || file === null) return
  const words = (typed ?? now.draft).trim().replace(/\s+/g, ' ')
  const pair = file.pairs.find(one => one.id === now.pairId)
  const symbol = now.symbol === '' ? 'subject' : now.symbol
  const anchor = anchorOf(file, pair)
  const named = (body: string) =>
    words === '' ? body : body.replace('describe the edge case', languageOf(file.path) === 'js' ? words.replace(/(['\\])/g, '\\$1') : words)
  if (anchor !== undefined) {
    const { version } = await openFile($, anchor.path)
    await start($, {
      ...now, kind: 'add', testPath: anchor.path, startLine: anchor.endLine + 1, endLine: anchor.endLine,
      original: '', draft: named(scaffold(anchor.path, symbol, anchor)), version, error: '',
    })

    return
  }
  const path = newTestPath(file.path, tests)
  if (path === undefined || (await $.fs.exists(await absolute($, path)))) {
    await update($, editor, one => one && {
      ...one,
      error: path === undefined
        ? 'No test file to add to, and no known place for a new one. Ask Claude instead.'
        : `${path} exists but holds no test Edge Lens can read. Ask Claude instead.`,
    })

    return
  }
  await start($, {
    ...now, kind: 'create', testPath: path, startLine: 1, endLine: 0, original: '',
    draft: named(newFile(path, file.path, symbol)), version: 0, error: '',
  })
}

export async function edit($: EngineInterface, one: TestCase, pairId: string, isCopy: boolean) {
  const { text: whole, version } = await openFile($, one.path)
  // The full lines from disk: the drawn source may be cut.
  const lines = drawable(whole).split('\n').slice(one.startLine - 1, one.endLine).join('\n')
  if (!lines.startsWith(one.source.slice(0, 200).trimEnd())) {
    await refresh($)
    throw new Error('That file changed since it was read. It is up to date now, try again.')
  }
  const next = languageOf(one.path) === 'js' ? `${one.name} (copy)` : `${one.name}_copy`
  await start($, {
    kind: isCopy ? 'add' : 'edit', step: 'write', pairId, symbol: one.name, testPath: one.path,
    startLine: isCopy ? one.endLine + 1 : one.startLine, endLine: one.endLine,
    original: isCopy ? '' : lines, draft: isCopy ? lines.replace(one.name, () => next) : lines,
    version, diff: '', error: '',
  })
}

export async function preview($: EngineInterface) {
  const now = await read($, editor)
  if (now === null) return
  const draft = (typed ?? now.draft).replace(/\s+$/, '')
  if (draft === '' || draft === now.original) {
    await update($, editor, one => one && {
      ...one, draft: typed ?? one.draft, error: draft === '' ? 'Nothing to save yet.' : 'Nothing changed yet.',
    })

    return
  }
  const file = now.kind === 'create' ? [] : drawable((await openFile($, now.testPath)).text).split('\n')
  const added = now.kind === 'add' ? [...gapBefore(now.testPath, draft), ...draft.split('\n')] : draft.split('\n')
  const hunk = editHunk(file, now.startLine, now.kind === 'edit' ? now.original.split('\n') : [], added)
  const { text: diff } = formatHunks([hunk], 20_000)
  typed = undefined
  await update($, editor, one => one && { ...one, step: 'preview' as const, draft, diff, error: '' })
}

export async function save($: EngineInterface, thenRun: boolean) {
  const now = await read($, editor)
  if (now === null || now.step !== 'preview') return
  const full = await absolute($, now.testPath)
  const added = now.kind === 'add' ? [...gapBefore(now.testPath, now.draft), ...now.draft.split('\n')] : now.draft.split('\n')
  const whole = now.kind === 'create'
    ? `${now.draft}\n`
    : replaceLines((await openFile($, now.testPath)).text, now.startLine, now.endLine, added)
  // Written only while the file is the one the edit started from.
  const { isSet } = await $.fs.write(full, whole, { ifVersion: now.version })
  if (!isSet) {
    await update($, editor, one => one && {
      ...one, step: 'write' as const,
      error: 'The file changed since you opened this, so nothing was saved. Copy your text, cancel, and open it again.',
    })

    return
  }
  await update($, editor, () => null)
  await refresh($)
  $.ui.toast(`Saved ${now.testPath}`)
  if (!thenRun) return
  const file = await read($, detail)
  const last = now.startLine + added.length - 1
  const saved = file?.cases.find(
    one => one.path === now.testPath && one.startLine >= now.startLine && one.startLine <= last,
  )
  if (saved === undefined) $.ui.toast('Saved, but no test was found in it to run.')
  else {
    await update($, view, one => ({ ...one, openCase: saved.id }))
    await runCase($, saved, false)
  }
}

export async function runCase($: EngineInterface, one: TestCase, isWholeFile: boolean) {
  const id = isWholeFile ? `file:${one.path}` : one.id
  const { repo } = await read($, snapshot)
  const template = text('testCommand')
  const project = await projectOf($, repo, one.path)
  const argv = testCommand(one, isWholeFile, project, template)
  const put = (next: Run) => update($, runs, all => ({ ...all, [id]: next }))
  if (argv === undefined || argv.length === 0) {
    await put({ status: 'error', command: '', output: 'No test runner found for this file. Set "Test command" in the plugin options.' })

    return
  }
  await put({ status: 'running', command: argv.join(' '), output: '' })
  await put(await runTest($, argv, project.dir === '' ? repo : `${repo}/${project.dir}`))
}

/** Runs a test on today's code, then on the code from before the change. */
export async function compareCase($: EngineInterface, one: TestCase) {
  const { repo, baseRef } = await read($, snapshot)
  const id = `old:${one.id}`
  await update($, runs, all => ({ ...all, [id]: { status: 'running' as const, command: '', output: '' } }))
  await runCase($, one, false)
  const old: Run = baseRef === ''
    ? { status: 'error', command: '', output: 'There is no earlier commit to compare with.' }
    : await runOnOld($, repo, baseRef, one, await projectOf($, repo, one.path), text('testCommand'))
  await update($, runs, all => ({ ...all, [id]: old }))
}

/** A file Claude wrote: remembers its repository, and says whether it holds code. */
export async function noteEdit($: EngineInterface, path: string) {
  if (languageOf(path) === undefined) return false
  const top = await topOf($, dirName(path) || '/')
  if (top === undefined) return false
  const at = touched.indexOf(top)
  if (at >= 0) touched.splice(at, 1)
  touched.unshift(top)

  return !isTestPath(path)
}

/** The person's plugin options, given once as the module loads. */
export function configure(next: PluginOptions) {
  options = next
}

export const showsBand = () => options.showBand !== false

export const setTyped = (value: string) => {
  typed = value
}

export const draftOf = (now: Editor) => typed ?? now.draft

export async function cancel($: EngineInterface) {
  typed = undefined
  await update($, editor, () => null)
}

export async function backToWriting($: EngineInterface) {
  await update($, editor, one => one && { ...one, step: 'write' as const })
}

export async function setView($: EngineInterface, change: (one: View) => Partial<View>) {
  await update($, view, one => ({ ...one, ...change(one) }))
}

export async function setMode($: EngineInterface, mode: string) {
  await select($, { mode: mode as CompareMode })
}

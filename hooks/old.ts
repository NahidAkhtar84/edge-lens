import type { EngineInterface } from 'claude-code'

import type { Run, TestCase } from '../types'
import { failsToLoad, isTestSupport, judge, onOldCopy, testCommand } from './lib/run'
import type { Project } from './lib/run'
import { isTestPath, languageOf } from './lib/scan'
import { drawable } from './lib/write'

const LIMIT_MS = 300_000

/** Runs a command that has to work; what it says when it does not is the error. */
async function must(
  $: EngineInterface,
  argv: readonly string[],
  cwd: string,
  more: { env?: Record<string, string>; stdin?: string } = {},
): Promise<string> {
  const ran = await $.process.run(argv, { cwd, timeoutMs: 120_000, ...more })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || `${argv[0]} failed`)

  return ran.stdout
}

/** Runs a test command and judges what it printed. */
export async function runTest(
  $: EngineInterface,
  argv: readonly string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<Run> {
  const command = argv.join(' ')
  try {
    const ran = await $.process.run(argv, {
      cwd, env: { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', ...env }, timeoutMs: LIMIT_MS,
    })
    const output = drawable(`${ran.stdout}\n${ran.stderr}`).trim()

    return { status: judge(ran.exitCode, output), command, output: output.slice(-4_000) }
  } catch (error) {
    return { status: 'error', command, output: drawable(error instanceof Error ? error.message : String(error)) }
  }
}

async function copyInto($: EngineInterface, repo: string, copy: string, paths: readonly string[]) {
  if (paths.length === 0) return
  const list = `${paths.map(one => `./${one}`).join('\n')}\n`
  await must($, ['tar', '-cf', `${copy}/files.tar`, '-C', repo, '-T', '-'], repo, { stdin: list })
  await must($, ['tar', '-xf', `${copy}/files.tar`, '-C', `${copy}/tree`], repo)
}

/**
 * Runs one test, as it is now, against the code as it was at `ref`. All of it
 * happens in a temporary copy: the repository, its index and its files stay as they are.
 */
export async function runOnOld(
  $: EngineInterface,
  repo: string,
  ref: string,
  one: Pick<TestCase, 'path' | 'name' | 'group'>,
  project: Project,
  template: string,
): Promise<Run> {
  const no = (output: string): Run => ({ status: 'error', command: '', output })
  if (template.trim() !== '') return no('Not available with your own "Test command": Edge Lens cannot point it at the old code.')
  if (!isTestPath(one.path)) return no('This test sits in the same file as the code, so the old code cannot be tried without it.')
  const argv = testCommand(one, false, project, '')
  if (argv === undefined) return no('No test runner found for this file.')

  let copy = ''
  try {
    copy = (await must($, ['mktemp', '-d'], repo)).trim()
    const tree = `${copy}/tree`
    // An index of its own, so the person's staged changes are not touched.
    const env = { GIT_INDEX_FILE: `${copy}/index`, GIT_LFS_SKIP_SMUDGE: '1' }
    await must($, ['mkdir', tree], repo)
    await must($, ['git', 'read-tree', ref], repo, { env })
    await must($, ['git', 'checkout-index', '-a', '-q', `--prefix=${tree}/`], repo, { env })

    const names = (text: string) => text.split('\0').filter(path => path !== '' && !path.includes('\n') && !path.endsWith('/'))
    const changed = names(await must($, ['git', 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', '--ignore-submodules=all', ref, '--'], repo))
    const loose = names(await must($, ['git', 'ls-files', '-z', '--others', '--exclude-standard'], repo))
      .filter(path => languageOf(path) !== undefined || isTestSupport(path))
    const now = [...changed, ...loose]
    await copyInto($, repo, copy, now.filter(isTestSupport))

    for (const dir of new Set(['', project.dir])) {
      const inside = dir === '' ? '' : `/${dir}`
      if (languageOf(one.path) !== 'js' || !(await $.fs.exists(`${repo}${inside}/node_modules`))) continue
      await must($, ['mkdir', '-p', `${tree}${inside}`], repo)
      if (!(await $.fs.exists(`${tree}${inside}/node_modules`))) {
        await must($, ['ln', '-s', `${repo}${inside}/node_modules`, `${tree}${inside}/node_modules`], repo)
      }
    }

    const at = project.dir === '' ? tree : `${tree}/${project.dir}`
    const from = project.dir === '' ? repo : `${repo}/${project.dir}`
    const { argv: moved, env: runEnv } = onOldCopy(argv, from, at, tree)
    await must($, ['mkdir', '-p', at], repo)
    const old = await runTest($, moved, at, runEnv)
    if (old.status !== 'failed') return old
    if (failsToLoad(old.output)) {
      return { ...old, status: 'error', output: `The old code has no such name or file yet, so the test cannot run on it.\n\n${old.output}` }
    }
    // A failure counts only if today's code passes in the very same place.
    await copyInto($, repo, copy, now)
    const control = await runTest($, moved, at, runEnv)

    return control.status === 'passed' ? old : {
      ...control, status: 'error',
      output: `Cannot tell: in a temporary copy this test does not pass with today's code either. It may need files git does not track.\n\n${control.output}`,
    }
  } catch (error) {
    return no(drawable(error instanceof Error ? error.message : String(error)))
  } finally {
    if (/^\/.+\/[^/]+$/.test(copy)) await $.process.run(['rm', '-rf', copy], { cwd: repo }).catch(() => undefined)
  }
}

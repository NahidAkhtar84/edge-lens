import type { Elements, EngineInterface, RenderElement } from 'claude-code'

import type { Editor, FileDetail, FileSummary, Pair, Run, Snapshot, TestCase, View } from '../types'
import {
  ask, attempt, backToWriting, cancel, compareCase, describe, draftOf, edit, open, preview, refresh, runCase, save, select, setMode, setTyped,
  setView, show, writeMyself,
} from './actions'
import { isGap } from './lib/pair'
import { verdict } from './lib/run'
import { baseName, dirName } from './lib/scan'
import { drawable } from './lib/write'

/** The elements every surface draws. */
type Kit = Pick<Elements['desktop'], 'Box' | 'Text' | 'Button' | 'Input' | 'Select' | 'Code' | 'Markdown' | 'Progress'>

export type Scene = {
  kit: Kit
  columns: number
  isFull: boolean
  view: View
  snapshot: Snapshot
  detail: FileDetail | null
  editor: Editor | null
  runs: Record<string, Run>
}

/** Both sides fit from here; the file list has its own column from the second. */
const TWO_SIDES = 84
const SIDEBAR = 140

const MODES = [
  { value: 'uncommitted', label: 'Uncommitted changes' },
  { value: 'branch', label: 'Whole branch' },
  { value: 'last', label: 'Last commit and after' },
]

const REASONS = {
  self: 'in this file', name: 'named for this file', import: 'imports this file',
  package: 'same package', mention: 'mentions a changed name',
} as const

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const RUN_LOOK = {
  running: { color: 'suggestion', label: 'running' },
  passed: { color: 'success', label: 'passed' },
  failed: { color: 'error', label: 'failed' },
  error: { color: 'warning', label: 'could not run' },
} as const

export function drawPane($: EngineInterface, scene: Scene): RenderElement {
  const { kit: { Box, Text }, snapshot, columns } = scene
  const hasSidebar = columns >= SIDEBAR && snapshot.files.length > 0

  return (
    <Box flexDirection="column" gap={1} paddingX={1}>
      {drawToolbar($, scene)}
      {snapshot.message !== '' && (
        <Text color={snapshot.status === 'error' ? 'error' : 'warning'}>{drawable(snapshot.message)}</Text>
      )}
      {snapshot.files.length === 0
        ? drawEmpty($, scene)
        : hasSidebar
          ? (
            <Box flexDirection="row" gap={2}>
              <Box flexDirection="column" width={34} flexShrink={0}>{drawFileList($, scene)}</Box>
              <Box flexDirection="column" flexGrow={1} flexShrink={1} gap={1} width={columns - 40}>
                {drawFile($, scene, columns - 40)}
              </Box>
            </Box>
          )
          : (
            <Box flexDirection="column" gap={1}>
              {drawFilePicker($, scene)}
              {drawFile($, scene, columns - 2)}
            </Box>
          )}
    </Box>
  )
}

function drawEmpty($: EngineInterface, { kit: { Box, Text, Progress }, snapshot }: Scene) {
  return (
  <Box flexDirection="column" paddingY={1}>
    {snapshot.status === 'loading' || snapshot.status === 'idle'
      ? <Progress label="Reading changes" />
      : snapshot.status === 'ready' && (
        <Box flexDirection="column">
          <Text weight="semibold">No changes</Text>
          <Text dimColor>Nothing differs from {snapshot.base}. Pick another comparison above, or ask Claude for a change.</Text>
        </Box>
      )}
  </Box>
  )
}

function drawToolbar($: EngineInterface, scene: Scene) {
  const { kit: { Box, Text, Button, Select }, view, snapshot, isFull } = scene
  const code = snapshot.files.filter(one => one.kind === 'code')
  const functions = code.reduce((sum, one) => sum + one.functions, 0)
  const gaps = code.reduce((sum, one) => sum + one.gaps, 0)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1}>
        <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
          {snapshot.repos.length > 1 && (
            <Select
              key="repo" label="Repository" value={snapshot.repo}
              options={snapshot.repos.map(one => ({ value: one.path, label: one.label }))}
              onSelect={repo => void attempt($, () => select($, { repo }))}
            />
          )}
          <Select
            key="mode" label="Show" value={view.mode} options={MODES}
            onSelect={mode => void attempt($, () => setMode($, mode))}
          />
        </Box>
        <Box flexDirection="row" gap={1}>
          <Button
            key="gaps" hotkey="g"
            label={view.onlyGaps ? 'Show everything' : 'Only untested'}
            onPress={() => setView($, one => ({ onlyGaps: !one.onlyGaps }))}
          />
          <Button
            key="refresh" hotkey="r" label={snapshot.status === 'loading' ? 'Reading...' : 'Refresh'}
            onPress={() => void attempt($, () => refresh($))}
          />
          {!isFull && (
            <Button
              key="full" hotkey="f" variant="primary" label="Full window"
              onPress={() => attempt($, () => open($, true))}
            />
          )}
        </Box>
      </Box>
      {snapshot.status === 'ready' && functions > 0 && (
        <Text>
          <Text weight="semibold">{count(functions, 'changed function')}</Text>
          {gaps === 0
            ? <Text color="success"> · each one is named in a test</Text>
            : <Text color="warning"> · {gaps} not named in any test</Text>}
        </Text>
      )}
    </Box>
  )
}

/** The files to walk through: with "Only untested" on, those with a gap. */
const shownFiles = ({ snapshot, view }: Scene) =>
  snapshot.files.filter(one => !view.onlyGaps || one.gaps > 0 || one.path === view.path)

const badge = (one: FileSummary): { text: string; color?: string } =>
  one.kind === 'test' ? { text: one.newCases > 0 ? `${one.newCases} new or changed` : count(one.cases, 'test') }
    : one.kind === 'other' ? { text: '' }
      : one.gaps > 0 ? { text: `${one.gaps} untested`, color: 'warning' }
        : one.cases > 0 ? { text: count(one.cases, 'test'), color: 'success' }
          : { text: 'no tests', color: 'warning' }

function drawFileList($: EngineInterface, scene: Scene) {
  const { kit: { Box, Text, Button }, view } = scene
  const files = shownFiles(scene)
  const groups = [
    { title: 'Code', kind: 'code' }, { title: 'Tests', kind: 'test' }, { title: 'Other files', kind: 'other' },
  ] as const

  return (
    <Box flexDirection="column" gap={1}>
      {groups.map(group => {
        const list = files.filter(one => one.kind === group.kind)
        if (list.length === 0) return null

        return (
          <Box flexDirection="column">
            <Text dimColor size="caption">{group.title} ({list.length})</Text>
            {list.slice(0, 80).map(one => {
              const mark = badge(one)
              const isShown = one.path === view.path

              return (
                <Button
                  key={`file:${one.path}`} plain label={one.path}
                  onPress={() => attempt($, () => show($, one.path))}
                >
                  <Box
                    flexDirection="column" paddingX={1}
                    {...(isShown ? { backgroundColor: 'promptBorder' } : {})}
                  >
                    <Text wrap="truncate-start" weight={isShown ? 'semibold' : 'regular'}>
                      {dirName(one.path) !== '' && <Text dimColor>{baseName(dirName(one.path))}/</Text>}
                      {baseName(one.path)}
                    </Text>
                    <Text wrap="truncate-end" size="caption" dimColor>
                      +{one.added} -{one.removed}
                      {mark.text !== '' && <Text {...(mark.color === undefined ? {} : { color: mark.color })}>  {mark.text}</Text>}
                    </Text>
                  </Box>
                </Button>
              )
            })}
            {list.length > 80 && <Text dimColor>and {list.length - 80} more</Text>}
          </Box>
        )
      })}
    </Box>
  )
}

function drawFilePicker($: EngineInterface, scene: Scene) {
  const { kit: { Box, Button, Select }, view } = scene
  const files = shownFiles(scene)
  if (files.length === 0) return null
  const at = files.findIndex(one => one.path === view.path)
  const go = (step: number) => {
    const next = files[(at + step + files.length) % files.length]

    return next === undefined ? undefined : attempt($, () => show($, next.path))
  }

  return (
    <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
      <Select
        key="file" label={`File ${at + 1} of ${files.length}`} {...(at < 0 ? {} : { value: view.path })}
        options={files.map(one => {
          const mark = badge(one).text

          return { value: one.path, label: mark === '' ? one.path : `${one.path} (${mark})` }
        })}
        onSelect={path => void attempt($, () => show($, path))}
      />
      <Button key="previous" hotkey="p" label="Previous" onPress={() => void go(-1)} />
      <Button key="next" hotkey="n" label="Next" onPress={() => void go(1)} />
    </Box>
  )
}

function drawFile($: EngineInterface, scene: Scene, width: number) {
  const { kit: { Box, Text, Button }, view, detail, editor } = scene
  if (detail === null) return <Text dimColor>Pick a file to see its change.</Text>
  const isWide = width >= TWO_SIDES
  const pairs = detail.pairs.filter(one => !view.onlyGaps || isGap(one))
  const others = detail.cases.filter(one => detail.otherIds.includes(one.id))
  const strongest = detail.testFiles.slice(0, 4)

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text>
          {dirName(detail.path) !== '' && <Text dimColor>{dirName(detail.path)}/</Text>}
          <Text weight="semibold">{baseName(detail.path)}</Text>
        </Text>
        {!detail.isTest && (
          <Text dimColor size="footnote">
            {strongest.length === 0
              ? 'No test file found for it'
              : `Tests: ${strongest.map(one => `${one.path} (${REASONS[one.reason]})`).join(', ')}${detail.testFiles.length > 4 ? `, ${detail.testFiles.length - 4} more` : ''}`}
          </Text>
        )}
      </Box>
      {!isWide && (
        <Box flexDirection="row" gap={1}>
          {(['code', 'tests'] as const).map(side => (
            <Button
              key={`side:${side}`} label={side === 'code' ? 'Code' : 'Tests'}
              variant={view.side === side ? 'primary' : 'secondary'}
              onPress={() => setView($, () => ({ side }))}
            />
          ))}
        </Box>
      )}
      {isWide && pairs.length > 0 && (
        <Box flexDirection="row" gap={2}>
          <Box width="50%"><Text dimColor size="caption">Code change</Text></Box>
          <Box width="50%"><Text dimColor size="caption">Regression tests</Text></Box>
        </Box>
      )}
      {detail.note !== '' && <Text dimColor>{detail.note}</Text>}
      {pairs.length === 0 && detail.note === '' && (
        <Text dimColor>{view.onlyGaps ? 'Every changed function here is named in a test.' : 'No line changes.'}</Text>
      )}
      {pairs.map(pair => drawPair($, scene, detail, pair, isWide))}
      {others.length > 0 && !view.onlyGaps && (
        <Box flexDirection="column" gap={view.showOther ? 1 : 0}>
          <Button
            key="others" plain
            label={`${view.showOther ? '▾' : '▸'} ${count(others.length, 'other test')} in ${detail.isTest ? 'this file' : 'these test files'}`}
            onPress={() => setView($, one => ({ showOther: !one.showOther }))}
          />
          {view.showOther && others.map(one => drawCase($, scene, one, 'others'))}
        </Box>
      )}
      {editor !== null && editor.pairId === '' && drawEditor($, scene, editor)}
    </Box>
  )
}

function drawPair($: EngineInterface, scene: Scene, detail: FileDetail, pair: Pair, isWide: boolean) {
  const { kit: { Box, Text, Button, Code }, view, editor } = scene
  const isShut = view.collapsed.includes(pair.id)
  const cases = pair.caseIds.flatMap(id => detail.cases.filter(one => one.id === id))
  // What this change brought comes first.
  const rank = { new: 0, changed: 1, existing: 2 }
  cases.sort((a, b) => rank[a.status] - rank[b.status])
  const isUntested = isGap(pair)
  const adding = editor !== null && editor.pairId === pair.id && editor.kind !== 'edit' ? editor : null

  const code = (
    <Box flexDirection="column" {...(isWide ? { width: '50%' } : {})}>
      {pair.diff !== '' && <Code source={drawable(pair.diff)} format="diff" path={detail.path} />}
      {pair.isCut && <Text dimColor>This change is long, so only the start is shown.</Text>}
    </Box>
  )
  const tests = (
    <Box flexDirection="column" gap={1} {...(isWide ? { width: '50%' } : {})}>
      {cases.length === 0 && adding === null && (
        <Text dimColor>
          {pair.kind === 'module'
            ? detail.isTest ? 'No whole test was added or changed here.' : 'Imports, constants and other lines outside functions.'
            : `No test mentions ${pair.name.split('.').at(-1)} by name. It may still run through another function.`}
        </Text>
      )}
      {cases.map(one => drawCase($, scene, one, pair.id))}
      {adding !== null && drawEditor($, scene, adding)}
      {adding === null && !detail.isTest && pair.kind !== 'module' && (
        <Box flexDirection="row">
          <Button
            key={`add:${pair.id}`} label="Add edge case" variant={isUntested ? 'primary' : 'secondary'}
            onPress={() => attempt($, () => describe($, pair))}
          />
        </Box>
      )}
    </Box>
  )

  return (
    <Box
      flexDirection="column" gap={isShut ? 0 : 1} borderStyle="round" paddingX={1}
      borderColor={isUntested ? 'warning' : 'promptBorder'}
    >
      <Box flexDirection="row" justifyContent="space-between" gap={2}>
        <Button
          key={`fold:${pair.id}`} plain
          onPress={() => setView($, one => ({
            collapsed: isShut ? one.collapsed.filter(id => id !== pair.id) : [...one.collapsed, pair.id],
          }))}
        >
          {isShut ? '▸ ' : '▾ '}<Text weight="semibold">{pair.name}</Text>
          <Text dimColor>  +{pair.added} -{pair.removed}</Text>
        </Button>
        {pair.kind !== 'module' && (
          <Text color={cases.length > 0 ? 'success' : 'warning'}>
            {cases.length > 0 ? count(cases.length, 'test') : 'untested'}
          </Text>
        )}
      </Box>
      {!isShut && (isWide
        ? <Box flexDirection="row" gap={2} alignItems="flex-start">{code}{tests}</Box>
        : view.side === 'code' ? code : tests)}
    </Box>
  )
}

function drawRun($: EngineInterface, { kit: { Box, Text, Code, Progress } }: Scene, run: Run, title = '') {
  return (
  <Box flexDirection="column">
    {run.status === 'running'
      ? <Progress label={title === '' ? 'Running' : `${title}: running`} />
      : <Text>{title === '' ? '' : `${title}: `}<Text color={RUN_LOOK[run.status].color}>{RUN_LOOK[run.status].label}</Text></Text>}
    {run.command !== '' && <Text dimColor size="footnote" mono>{drawable(run.command)}</Text>}
    {run.status !== 'passed' && run.output !== '' && <Code source={run.output} language="text" />}
  </Box>
  )
}

function drawCase($: EngineInterface, scene: Scene, one: TestCase, pairId: string) {
  const { kit: { Box, Text, Button, Code, Markdown }, view, runs, editor, snapshot } = scene
  const key = `${pairId}|${one.id}`
  const isOpen = view.openCase === one.id
  const run = runs[one.id]
  const old = runs[`old:${one.id}`]
  const says = run !== undefined && old !== undefined ? verdict(run.status, old.status) : undefined
  const whole = runs[`file:${one.path}`]
  const isEdited =
    editor?.kind === 'edit' && editor.pairId === pairId && editor.testPath === one.path && editor.startLine === one.startLine
  const link = `file://${encodeURI(`${snapshot.repo}/${one.path}`).replace(/[()#?]/g, encodeURIComponent)}`

  return (
    <Box flexDirection="column" gap={isOpen ? 1 : 0}>
      <Button
        key={`case:${key}`} plain
        onPress={() => setView($, now => ({ openCase: now.openCase === one.id ? '' : one.id }))}
      >
        {isOpen ? '▾ ' : '▸ '}
        {one.group.length > 0 && <Text dimColor>{one.group.join(' › ')} › </Text>}
        <Text>{one.title}</Text>
        {one.status !== 'existing' && (
          <Text color={one.status === 'new' ? 'success' : 'warning'}>  {one.status}</Text>
        )}
        {run !== undefined && <Text color={RUN_LOOK[run.status].color}>  {RUN_LOOK[run.status].label}</Text>}
      </Button>
      {one.rows.length > 0 && (
        <Text dimColor size="footnote" maxLines={isOpen ? 12 : 2}>
          {count(one.rows.length, 'row')}: {drawable(one.rows.join(', '))}
        </Text>
      )}
      {isEdited && drawEditor($, scene, editor)}
      {isOpen && !isEdited && (
        <Box flexDirection="column" gap={1}>
          <Markdown text={`[${one.path.replace(/[[\]\\]/g, '\\$&')}](${link}) line ${one.startLine}`} dimColor />
          <Code source={drawable(one.source)} path={one.path} startLine={one.startLine} />
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key={`run:${key}`} label="Run" variant="primary" onPress={() => { void attempt($, () => runCase($, one, false)) }} />
            <Button key={`runfile:${key}`} label="Run whole file" onPress={() => { void attempt($, () => runCase($, one, true)) }} />
            <Button key={`old:${key}`} label="Check on old code" onPress={() => { void attempt($, () => compareCase($, one)) }} />
            <Button key={`copy:${key}`} label="Copy as new case" onPress={() => attempt($, () => edit($, one, pairId, true))} />
            <Button key={`edit:${key}`} label="Edit" onPress={() => attempt($, () => edit($, one, pairId, false))} />
          </Box>
          {says !== undefined && (
            <Text weight="semibold" color={says.isGood === undefined ? 'warning' : says.isGood ? 'success' : 'error'}>{says.text}</Text>
          )}
          {run !== undefined && drawRun($, scene, run, old === undefined ? '' : 'New code')}
          {old !== undefined && drawRun($, scene, old, 'Old code')}
          {whole !== undefined && (
            <Box flexDirection="column">
              <Text dimColor size="caption">Whole file</Text>
              {drawRun($, scene, whole)}
            </Box>
          )}
        </Box>
      )}
      {isOpen && editor?.kind === 'add' && editor.pairId === 'others' && pairId === 'others' &&
        editor.startLine === one.endLine + 1 && editor.testPath === one.path && drawEditor($, scene, editor)}
    </Box>
  )
}

function drawEditor($: EngineInterface, scene: Scene, now: Editor) {
  const { kit: { Box, Text, Button, Input, Code } } = scene
  const draft = draftOf(now)
  const press = (work: () => Promise<unknown>) => () => attempt($, work)
  const cancelButton = <Button key="cancel" label="Cancel" onPress={press(() => cancel($))} />
  const error = now.error !== '' && <Text color="error">{now.error}</Text>

  if (now.kind === 'describe') {
    return (
      <Box flexDirection="column" gap={1} borderStyle="round" borderColor="suggestion" paddingX={1}>
        <Text weight="semibold">New edge case{now.symbol === '' ? '' : ` for ${now.symbol}`}</Text>
        <Input
          key="describe" rows={3} value={draft} autoFocus submitLabel="ask Claude"
          placeholder="What should happen, and when? Example: rejects a refund larger than the payment"
          onInput={setTyped}
          onSubmit={value => { setTyped(value); void attempt($, () => ask($)) }}
        />
        {error}
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <Button key="ask" variant="primary" label="Ask Claude to write it" onPress={press(() => ask($))} />
          <Button key="self" label="Write it myself" onPress={press(() => writeMyself($))} />
          {cancelButton}
        </Box>
        <Text dimColor size="footnote">
          {now.testPath === '' ? 'Goes in a new test file.' : `Goes in ${now.testPath}.`}
        </Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1} borderStyle="round" borderColor="suggestion" paddingX={1}>
      <Text weight="semibold">
        {now.kind === 'edit' ? 'Edit test' : now.kind === 'create' ? 'New test file' : 'New test'}
        <Text dimColor weight="regular">  {now.testPath}</Text>
      </Text>
      {now.step === 'write'
        ? (
          <Input
            key="source" value={draft} autoFocus submitLabel="review"
            rows={Math.min(26, Math.max(8, draft.split('\n').length + 2))}
            onInput={setTyped}
            onSubmit={value => { setTyped(value); void attempt($, () => preview($)) }}
          />
        )
        : <Code source={drawable(now.diff)} format="diff" path={now.testPath} />}
      {error}
      {now.step === 'write'
        ? (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="preview" variant="primary" label="Review change" onPress={press(() => preview($))} />
            {cancelButton}
          </Box>
        )
        : (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="save-run" variant="primary" label="Save and run" onPress={() => { void attempt($, () => save($, true)) }} />
            <Button key="save" label="Save" onPress={press(() => save($, false))} />
            <Button key="back" label="Keep editing" onPress={press(() => backToWriting($))} />
            {cancelButton}
          </Box>
        )}
      {now.step === 'write' && (
        <Text dimColor size="footnote">Shift+Enter for a new line, Enter to review. Nothing is written until you save.</Text>
      )}
    </Box>
  )
}

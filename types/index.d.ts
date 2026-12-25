export type CompareMode = 'uncommitted' | 'branch' | 'last'

export type CaseStatus = 'new' | 'changed' | 'existing'

/** One regression test, as read from its file. Lines are 1-based, inclusive. */
export type TestCase = {
  id: string
  path: string
  /** The name the test runner knows it by. */
  name: string
  /** The name as a person reads it. */
  title: string
  /** Enclosing classes or describe blocks, outermost first. */
  group: string[]
  /** Named rows of a table test: t.Run names, pytest.param ids. */
  rows: string[]
  startLine: number
  endLine: number
  source: string
  status: CaseStatus
}

/** One changed function (or the code outside any function) and its tests. */
export type Pair = {
  id: string
  name: string
  kind: 'function' | 'type' | 'module'
  added: number
  removed: number
  /** Unified-diff hunks of this part alone. */
  diff: string
  isCut: boolean
  caseIds: string[]
}

export type TestFile = {
  path: string
  /** Why it is shown beside the code. */
  reason: 'name' | 'import' | 'package' | 'mention' | 'self'
}

export type FileDetail = {
  path: string
  isTest: boolean
  pairs: Pair[]
  cases: TestCase[]
  /** Cases in related test files that mention none of the changed parts. */
  otherIds: string[]
  testFiles: TestFile[]
  note: string
}

export type FileSummary = {
  path: string
  kind: 'code' | 'test' | 'other'
  change: 'added' | 'modified' | 'deleted' | 'renamed'
  added: number
  removed: number
  functions: number
  gaps: number
  cases: number
  newCases: number
}

export type Snapshot = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** Absolute path of the repository shown. */
  repo: string
  repos: { path: string; label: string }[]
  base: string
  /** The commit "old code" means, '' where there is none. */
  baseRef: string
  files: FileSummary[]
  message: string
}

export type View = {
  repo: string
  mode: CompareMode
  path: string
  onlyGaps: boolean
  openCase: string
  collapsed: string[]
  showOther: boolean
  /** Which side shows when the pane is too narrow for both. */
  side: 'code' | 'tests'
}

export type Editor = {
  kind: 'describe' | 'edit' | 'add' | 'create'
  step: 'write' | 'preview'
  pairId: string
  symbol: string
  testPath: string
  startLine: number
  endLine: number
  original: string
  draft: string
  version: number
  diff: string
  error: string
}

export type Run = {
  status: 'running' | 'passed' | 'failed' | 'error'
  command: string
  output: string
}

export type Band = { files: number; functions: number; gaps: number }

declare module 'claude-code' {
  interface PluginState {
    'edge-lens': {
      view: Shaped<View>
      snapshot: Shaped<Snapshot>
      detail: Shaped<FileDetail | null>
      editor: Shaped<Editor | null>
      runs: Shaped<Record<string, Run>>
      band: Shaped<Band | null>
    }
  }
}

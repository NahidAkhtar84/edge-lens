import type { Snapshot, View } from '../types'

export const PANE = 'edge-lens'

export const EMPTY_VIEW: View = {
  repo: '', mode: 'uncommitted', path: '', onlyGaps: false, openCase: '', collapsed: [],
  showOther: false, side: 'code',
}
export const EMPTY_SNAPSHOT: Snapshot = {
  status: 'idle', repo: '', repos: [], base: '', baseRef: '', files: [], message: '',
}

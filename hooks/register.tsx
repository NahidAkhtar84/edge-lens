import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Band, Editor, FileDetail, Run } from '../types'

import { attempt, configure, isOpen, noteEdit, open, refresh, showsBand } from './actions'
import { drawPane } from './draw'
import { EMPTY_SNAPSHOT, EMPTY_VIEW } from './state'

// The validator reads each state value off a const of the file that uses it.
const view = atom({ plugin: 'edge-lens', key: 'view' } as const, EMPTY_VIEW, { shape: 'view-1' })
const snapshot = atom({ plugin: 'edge-lens', key: 'snapshot' } as const, EMPTY_SNAPSHOT, { shape: 'snapshot-1' })
const detail = atom({ plugin: 'edge-lens', key: 'detail' } as const, null as FileDetail | null, { shape: 'detail-1' })
const editor = atom({ plugin: 'edge-lens', key: 'editor' } as const, null as Editor | null, { shape: 'editor-1' })
const runs = atom({ plugin: 'edge-lens', key: 'runs' } as const, {} as Record<string, Run>, { shape: 'runs-1' })
const band = atom({ plugin: 'edge-lens', key: 'band' } as const, null as Band | null, { shape: 'band-1' })

export const register: Register = (on, options) => {
  configure(options)
  let hasEditedCode = false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'edge-lens',
      description: 'Show changed code beside its regression tests, and add edge cases',
    })
    // A reload starts the module over; an open pane reads its repository again.
    if (await isOpen($).catch(() => false)) void refresh($)

    return next(e)
  })

  on('command.run', { command: 'edge-lens' }, async $ => {
    await open($, true)

    return { text: 'Edge Lens is open.' }
  })

  on('tool.call', { tool: ['Edit', 'Write'] }, async ($, e, next) => {
    const ran = await next(e)
    if (await noteEdit($, e.file_path).catch(() => false)) hasEditedCode = true

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const isShown = await isOpen($).catch(() => false)
    const isNews = hasEditedCode && showsBand() && !isShown
    hasEditedCode = false
    if (isShown || isNews) {
      void (async () => {
        await refresh($)
        if (!isNews) return
        const { status, files } = await read($, snapshot)
        const code = files.filter(one => one.kind === 'code')
        const functions = code.reduce((sum, one) => sum + one.functions, 0)
        await update($, band, () =>
          status === 'ready' && functions > 0
            ? { files: code.length, functions, gaps: code.reduce((sum, one) => sum + one.gaps, 0) }
            : null,
        )
      })()
    }

    return done
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, band)
    if (now === null) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text>
          {now.functions} changed {now.functions === 1 ? 'function' : 'functions'},{' '}
          <Text color={now.gaps > 0 ? 'warning' : 'success'}>
            {now.gaps > 0 ? `${now.gaps} not named in any test` : 'all named in a test'}
          </Text>
        </Text>
        <Button key="review" label="Review in Edge Lens" onPress={() => attempt($, () => open($, true))} />
        <Button key="dismiss" role="dismiss" label="Dismiss" onPress={() => update($, band, () => null)} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: 'edge-lens' }, async ($, e) => {
    const kit = $.ui.resolve(e)
    const now = await read($, snapshot)
    if (e.props.placement === 'widget') {
      const { Box, Text } = kit
      const gaps = now.files.reduce((sum, one) => sum + one.gaps, 0)

      return (
        <Box flexDirection="column">
          <Text weight="semibold">Edge Lens</Text>
          <Text color={gaps > 0 ? 'warning' : 'success'}>
            {gaps > 0 ? `${gaps} untested` : 'No gaps'}
          </Text>
        </Box>
      )
    }

    return drawPane($, {
      kit,
      columns: e.props.bodyColumns,
      isFull: e.props.placement === 'full',
      view: await read($, view),
      snapshot: now,
      detail: await read($, detail),
      editor: await read($, editor),
      runs: await read($, runs),
    })
  })
}

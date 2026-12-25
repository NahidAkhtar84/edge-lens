import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const REPO = '/work/shop'
const DIFF = `diff --git a/cart.py b/cart.py
--- a/cart.py
+++ b/cart.py
@@ -1,5 +1,5 @@
 def add(a, b):
-    return a
+    return a + b
 
 def drop(a):
-    return a
+    return None
`
const TESTS = 'from cart import add\n\ndef test_adds():\n    assert add(1, 2) == 3\n'

const PANE = (bodyColumns: number) => ({
  plugin: 'edge-lens', component: 'Pane', requestId: 'edge-lens',
  props: {
    title: 'Edge Lens', isFocused: false, bodyColumns, placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const)

/** A repository in memory: one changed file, one test file. */
const world = (on: On) => {
  const files = new Map([
    [`${REPO}/cart.py`, 'def add(a, b):\n    return a + b\n\ndef drop(a):\n    return None\n'],
    [`${REPO}/test_cart.py`, TESTS],
  ])
  const versions = new Map([...files.keys()].map(path => [path, 1]))
  const ran: string[][] = []
  const sent: string[] = []
  /** What the test does in the temporary copy, one entry a run. */
  const inCopy: string[] = []
  const commands: string[] = []
  const out = (stdout: string, exitCode = 0) => ({
    value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: REPO }))
  on('command.register', () => ({ value: { command: 'edge-lens' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    commands.push(line)
    if (e.argv[0] === 'mktemp') return out('/tmp/copy.1\n')
    if (/^(mkdir|tar|rm|ln)$/.test(e.argv[0]!)) return out('')
    if (e.argv[0] !== 'git') {
      ran.push([...e.argv])
      if (e.init?.cwd?.startsWith('/tmp/copy.1')) {
        const said = inCopy.shift()!

        return out(said, said.includes('failed') ? 1 : 0)
      }

      return out('1 passed in 0.01s')
    }
    if (line.includes('--show-toplevel')) return out(`${REPO}\n`)
    if (line.includes('--name-only')) return out('cart.py\0test_cart.py\0')
    if (line.includes('rev-parse')) return out('abc\n')
    if (line.includes(' diff ')) return out(DIFF)
    if (line.includes('--cached')) return out('cart.py\0test_cart.py\0')
    if (line.includes(' grep ')) return out('test_cart.py\0')

    return out('')
  })
  on('fs.stat', (_, e) =>
    files.has(e.path)
      ? { value: { kind: 'file', size: 10, mtimeMs: 0, isLink: false, version: versions.get(e.path)! } }
      : { deny: 'failed: ENOENT' })
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', (_, e) => {
    const now = versions.get(e.path) ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== now) return { value: { isSet: false, version: now } }
    files.set(e.path, e.text)
    versions.set(e.path, now + 1)

    return { value: { isSet: true, version: now + 1 } }
  })

  return { files, versions, ran, sent, inCopy, commands }
}

const start = { cwd: REPO, surface: 'desktop', isInteractive: true } as const

test('each changed function stands beside its tests, on every surface', async ($, on) => {
  world(on)
  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
    await $.session.start(start)
    const ui = await $.ui.mount({ ...PANE(120), surface })
    await ui.press({ key: 'refresh' })
    const fold = await ui.findAll({ type: 'Button', text: /▾/ })
    expect(fold.map(one => one.text.split('  ')[0])).toEqual(['▾ add', '▾ drop'])
    expect(await ui.find({ type: 'Button', text: /adds/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /No test mentions drop/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Code' })).map(one => one.props.format)).toEqual(['diff', 'diff'])
    await ui.unmount()
  }
})

test('a narrow pane shows one side at a time', async ($, on) => {
  world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(50), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.findAll({ type: 'Code' })).toHaveLength(2)
  await ui.press({ key: 'side:tests' })
  expect(await ui.findAll({ type: 'Code' })).toHaveLength(0)
  expect(await ui.find({ type: 'Button', text: /adds/ })).toBeDefined()
})

test('"Only untested" leaves the gaps', async ($, on) => {
  world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(120), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'gaps' })
  expect((await ui.findAll({ type: 'Button', text: /▾/ })).map(one => one.text.split('  ')[0])).toEqual(['▾ drop'])
})

test('an edge case is written, reviewed, saved and run', async ($, on) => {
  const { files, ran } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(120), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const add = (await ui.findAll({ type: 'Button', text: 'Add edge case' }))[0]!
  await ui.press({ key: add.key! })
  await ui.input({ key: 'describe', text: 'adds negatives', kind: 'change' })
  await ui.press({ key: 'self' })
  expect((await ui.find({ key: 'source' }))?.props.value).toContain('# adds negatives')
  await ui.input({ key: 'source', text: 'def test_adds_negatives():\n    assert add(-1, -2) == -3', kind: 'change' })
  await ui.press({ key: 'preview' })
  expect(files.get(`${REPO}/test_cart.py`)).toBe(TESTS)
  await ui.press({ key: 'save-run' })
  expect(files.get(`${REPO}/test_cart.py`)).toBe(`${TESTS}\n\ndef test_adds_negatives():\n    assert add(-1, -2) == -3\n`)
  expect(ran.at(-1)?.at(-1)).toBe('test_cart.py::test_adds_negatives')
  expect(await ui.find({ type: 'Button', text: /adds negatives.*passed/ })).toBeDefined()
})

test('a file that changed meanwhile is never overwritten', async ($, on) => {
  const { files, versions } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(120), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const row = await ui.find({ type: 'Button', text: /adds/ })
  await ui.press({ key: row!.key! })
  await ui.press({ key: (await ui.find({ type: 'Button', text: 'Edit' }))!.key! })
  await ui.input({ key: 'source', text: 'def test_adds():\n    assert True', kind: 'change' })
  await ui.press({ key: 'preview' })
  versions.set(`${REPO}/test_cart.py`, 9)
  await ui.press({ key: 'save' })
  expect(files.get(`${REPO}/test_cart.py`)).toBe(TESTS)
  expect(await ui.find({ type: 'Text', text: /nothing was saved/ })).toBeDefined()
})

test('asking Claude sends the case, the code and the test file', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(120), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: (await ui.findAll({ type: 'Button', text: 'Add edge case' }))[1]!.key! })
  await ui.press({ key: 'ask' })
  expect(sent).toHaveLength(0)
  await ui.input({ key: 'describe', text: 'drops nothing twice', kind: 'submit' })
  expect(sent[0]).toContain('drops nothing twice')
  expect(sent[0]).toContain(`${REPO}/cart.py (drop)`)
  expect(sent[0]).toContain(`${REPO}/test_cart.py`)
})

test('a test is checked on the old code, and both results show', async ($, on) => {
  const { inCopy, commands, files } = world(on)
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE(120), surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: (await ui.find({ type: 'Button', text: /adds/ }))!.key! })
  const check = (await ui.find({ type: 'Button', text: 'Check on old code' }))!.key!

  // Fails on the old code, passes in the same copy once today's code is in it.
  inCopy.push('E assert 1 == 3\n1 failed', '1 passed')
  await ui.press({ key: check })
  expect(await ui.find({ type: 'Text', text: /Catches the old behavior/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'New code: passed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Old code: failed' })).toBeDefined()

  // Fails with today's code too: the copy is at fault, not the old code.
  inCopy.push('1 failed', '1 failed')
  await ui.press({ key: check })
  expect(await ui.find({ type: 'Text', text: /Catches/ })).toBeUndefined()
  expect(await ui.find({ type: 'Code', text: /Cannot tell/ })).toBeDefined()

  expect(commands.filter(one => one === 'rm -rf /tmp/copy.1')).toHaveLength(2)
  expect(files.get(`${REPO}/test_cart.py`)).toBe(TESTS)

  // Reading the code again drops results that spoke of the code before.
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /Old code/ })).toBeUndefined()
})

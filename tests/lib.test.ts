import { describe, expect, test } from 'claude-code/testing'

import { addedFile, editHunk, formatHunks, parseDiff, splitByOwner } from '../hooks/lib/diff'
import { casesOf, importsFile, newTestPath, pairUp, relateTests } from '../hooks/lib/pair'
import { failsToLoad, isTestSupport, judge, onOldCopy, splitCommand, testCommand, verdict } from '../hooks/lib/run'
import { drawable, replaceLines, scaffold } from '../hooks/lib/write'

const DIFF = `diff --git a/src/cart.py b/src/cart.py
index 1..2 100644
--- a/src/cart.py
+++ b/src/cart.py
@@ -1,6 +1,7 @@
 def add(a, b):
-    return a
+    return a + b
 
 def drop(a):
--- a/not/a/header
+    if a: return
     return None
+X = 1
diff --git a/old name.py b/new name.py
similarity index 100%
rename from old name.py
rename to new name.py
diff --git a/logo.png b/logo.png
new file mode 100644
Binary files /dev/null and b/logo.png differ
`
const CART = 'def add(a, b):\n    return a + b\n\ndef drop(a):\n    if a: return\n    return None\nX = 1\n'

describe('diff', () => {
  test('reads git, a removed line that looks like a header included', async () => {
    const files = parseDiff(DIFF)
    expect(files.map(one => [one.path, one.change, one.isBinary])).toEqual([
      ['src/cart.py', 'modified', false], ['new name.py', 'renamed', false], ['logo.png', 'added', true],
    ])
    expect(files[0]!.hunks[0]!.lines).toHaveLength(9)
  })

  test('splits a hunk by function, with numbers that still hold', async () => {
    const [file] = parseDiff(DIFF)
    const parts = splitByOwner(file!.hunks, line => (line <= 3 ? 'add' : line <= 6 ? 'drop' : 'rest'))
    expect([...parts.keys()]).toEqual(['add', 'drop', 'rest'])
    expect(formatHunks(parts.get('drop')!).text).toBe(
      '@@ -4,3 +4,3 @@\n def drop(a):\n--- a/not/a/header\n+    if a: return\n     return None',
    )
  })

  test('a preview shows only what an edit changes', async () => {
    const hunk = editHunk(['a', 'b', 'c', 'd'], 2, ['b', 'c'], ['b', 'x'], 1)
    expect(formatHunks([hunk]).text).toBe('@@ -2,3 +2,3 @@\n b\n-c\n+x\n d')
  })
})

describe('pairing', () => {
  const tests = 'from src.cart import add\n\ndef test_adds():\n    assert add(1, 2) == 3\n\ndef test_address():\n    assert address\n'

  test('a function gets the tests that name it, and only whole names count', async () => {
    const [diff] = parseDiff(DIFF)
    const fresh = addedFile('tests/test_cart.py', tests)
    const files = relateTests('src/cart.py', ['add', 'drop'], [{ path: 'tests/test_cart.py', text: tests }])
    const found = pairUp({ diff: diff!, text: CART }, files, casesOf('tests/test_cart.py', tests, fresh))
    expect(found.testFiles).toEqual([{ path: 'tests/test_cart.py', reason: 'name' }])
    expect(found.pairs.map(one => [one.name, one.caseIds])).toEqual([
      ['add', ['tests/test_cart.py::test_adds']], ['drop', []], ['(outside functions)', []],
    ])
    expect(found.otherIds).toEqual(['tests/test_cart.py::test_address'])
    expect(found.cases[0]!.status).toBe('new')
  })

  test('imports are read off import lines, not any mention', async () => {
    expect(importsFile("import { a } from '../src/cart'", 'src/cart.ts')).toBe(true)
    expect(importsFile('// the cart is full', 'src/cart.ts')).toBe(false)
    expect(importsFile("import x from 'lodash/index'", 'src/cart/index.ts')).toBe(false)
    expect(importsFile("import x from '../cart'", 'src/cart/index.ts')).toBe(true)
  })

  test('a new test file goes where the others are', async () => {
    expect(newTestPath('app/cart.py', ['tests/unit/test_a.py', 'tests/test_b.py'])).toBe('tests/test_cart.py')
    expect(newTestPath('src/cart.ts', ['src/a.spec.ts'])).toBe('src/cart.spec.ts')
    expect(newTestPath('pkg/cart.go', [])).toBe('pkg/cart_test.go')
  })
})

describe('writing', () => {
  test('inserting and replacing keep the rest, Windows line ends too', async () => {
    expect(replaceLines('a\nb\n', 2, 1, ['x'])).toBe('a\nx\nb\n')
    expect(replaceLines('a\r\nb\r\n', 2, 2, ['x', 'y'])).toBe('a\r\nx\r\ny\r\n')
  })

  test('a scaffold follows the case it goes after', async () => {
    const [one] = casesOf('test_a.py', 'class TestA:\n    async def test_x(self):\n        pass\n', undefined)
    expect(scaffold('test_a.py', 'Cart.add', one)).toStartWith('    async def test_add_edge_case(self):')
  })

  test('terminal colors and control characters never reach a drawing', async () => {
    expect(drawable('\u001b[31mred\u001b[0m\r\nx\u0007')).toBe('red\nx')
  })
})

describe('running', () => {
  const one = { path: 'api/tests/test_a.py', name: 'test_x', group: ['TestA'] }
  const project = { dir: 'api', files: ['uv.lock'], packageJson: '', hasVenv: false }

  test('names one case, from its own project folder', async () => {
    expect(testCommand(one, false, project, '')).toEqual(['uv', 'run', 'pytest', '-q', '--no-header', 'tests/test_a.py::TestA::test_x'])
    expect(testCommand({ path: 'a.test.ts', name: 'adds (%s)', group: ['cart'] }, false, { ...project, dir: '', packageJson: '{"vitest":"3"}' }, ''))
      .toEqual(['npx', '--no-install', 'vitest', 'run', 'a.test.ts', '-t', 'cart adds \\('])
  })

  test('a template is split without a shell', async () => {
    expect(splitCommand(`docker exec "my app" pytest '{file}'`)).toEqual(['docker', 'exec', 'my app', 'pytest', '{file}'])
    const evil = { ...one, name: 'x; rm -rf /' }
    expect(testCommand(evil, false, project, 'pytest {file} -k {name}')).toEqual(['pytest', 'tests/test_a.py', '-k', 'x; rm -rf /'])
    expect(testCommand(one, true, project, 'pytest {file} -k {name}')).toEqual(['pytest', 'tests/test_a.py'])
  })

  test('a run that found no test did not pass', async () => {
    expect(judge(0, '1 passed in 0.1s')).toBe('passed')
    expect(judge(1, '1 failed, 2 passed')).toBe('failed')
    expect(judge(0, 'testing: warning: no tests to run\nok')).toBe('error')
    expect(judge(0, 'Tests  10 skipped (10)')).toBe('error')
    expect(judge(4, 'ERROR: not found: a.py::test_x\n\nno tests ran in 0.00s')).toBe('error')
    expect(judge(1, 'FAIL\tdemo/cart [setup failed]')).toBe('error')
    expect(judge(1, '/usr/bin/python3: No module named pytest')).toBe('error')
  })
})

describe('old code', () => {
  test('the copy uses the real packages, with its own code ahead of them', async () => {
    const moved = onOldCopy(['uv', 'run', 'pytest', '-q', 'a.py'], '/work/api', '/tmp/x/tree/api', '/tmp/x/tree')
    expect(moved.argv).toEqual(['uv', 'run', '--no-sync', '--project', '/work/api', 'pytest', '-q', 'a.py'])
    expect(moved.env.PYTHONPATH).toBe('/tmp/x/tree/api:/tmp/x/tree/api/src:/tmp/x/tree')
    expect(onOldCopy(['.venv/bin/python', '-m', 'pytest'], '/work', '/tmp/t', '/tmp/t').argv[0]).toBe('/work/.venv/bin/python')
    expect(onOldCopy(['go', 'test', './a'], '/work', '/tmp/t', '/tmp/t')).toEqual({ argv: ['go', 'test', './a'], env: {} })
  })

  test('only a failed check on the old code counts as a catch', async () => {
    expect(verdict('passed', 'failed')?.isGood).toBe(true)
    expect(verdict('passed', 'passed')?.text).toContain('does not test what changed')
    expect(verdict('failed', 'failed')?.isGood).toBe(false)
    expect(verdict('passed', 'error')).toBeUndefined()
    expect(verdict('passed', 'running')).toBeUndefined()
    expect(failsToLoad("ImportError: cannot import name 'cap'")).toBe(true)
    expect(failsToLoad('fee_test.go:9:5: undefined: Cap')).toBe(true)
    expect(failsToLoad('E  assert 50 == 20')).toBe(false)
  })

  test('tests travel with their fixtures, code does not', async () => {
    for (const path of ['tests/test_a.py', 'tests/helpers.py', 'conftest.py', 'src/__snapshots__/a.snap']) {
      expect(isTestSupport(path), path).toBe(true)
    }
    expect(isTestSupport('src/cart.py')).toBe(false)
  })
})

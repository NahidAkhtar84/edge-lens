import { describe, expect, test } from 'claude-code/testing'

import { isTestPath, readable, scanBlocks, scanCases, subjectOf } from '../hooks/lib/scan'

const spans = (text: string, language: Parameters<typeof scanBlocks>[1]) =>
  scanBlocks(text, language).map(one => `${one.name} ${one.startLine}-${one.endLine}`)

describe('blocks', () => {
  test('python: decorators, multi-line signatures, methods, nested functions', async () => {
    const text = `import os

@cache
def total(
    items,
    tax=0,
) -> int:
    """def not_a_function():
    text"""
    def inner():
        return 1

    return inner()


class Cart:
    size = 0

    async def add(self, item):
        self.size += 1

LAST = 1
`
    expect(spans(text, 'python')).toEqual(['total 3-13', 'Cart 16-20', 'Cart.add 19-20'])
  })

  test('typescript: arrows, classes, templates, regexes and braces in strings', async () => {
    const text = `export const price = (n: number): string => {
  return \`\${n > 0 ? \`{\${n}\` : '}'} total\`
}

export function parse(text: string): { ok: boolean } {
  if (/[{/]\\}/.test(text)) return { ok: true }
  return { ok: false } // }
}

const double = (n: number) =>
  n * 2

export class Cart<T> {
  private items: T[] = []
  constructor(readonly name: string) {
    this.items = []
  }

  async add(item: T): Promise<void> {
    for (const one of this.items) { use(one) }
  }
}
export const LIMIT = 5
`
    expect(spans(text, 'js')).toEqual([
      'price 1-3', 'parse 5-8', 'double 10-11', 'Cart 13-22', 'Cart.constructor 15-17', 'Cart.add 19-21',
    ])
  })

  test('go, rust, java and ruby', async () => {
    expect(spans('package a\n\nfunc (c *Cart) Add(n int) (int, error) {\n\treturn n, nil\n}\n', 'go')).toEqual(['Add 3-5'])
    expect(spans("impl<'a> Cart<'a> {\n    pub fn add(&self, c: char) -> bool {\n        c == '{'\n    }\n}\n", 'rust')).toEqual(['Cart 1-5', 'Cart.add 2-4'])
    expect(spans('public class Cart {\n    @Override\n    public int add(int n) throws IOException {\n        return n;\n    }\n}\n', 'java')).toEqual(['Cart 1-6', 'Cart.add 2-5'])
    expect(spans('class Cart\n  def add(n)\n    n if n\n  end\nend\n', 'ruby')).toEqual(['Cart 1-5', 'Cart.add 2-4'])
  })

  test('unclosed brackets while code is half written do not fail', async () => {
    expect(spans('function a() {\n  if (x) {\n', 'js')).toEqual(['a 1-2'])
    expect(scanCases("it('x', () => {", 'js')).toEqual([])
  })
})

describe('cases', () => {
  test('pytest: classes, parametrize ids, helpers left out', async () => {
    const found = scanCases(`def make():
    pass

@pytest.mark.parametrize(
    "n",
    [
        pytest.param(0, id="zero"),
        pytest.param(-1, id="negative"),
    ],
)
def test_rejects(n):
    assert make()

class TestCart:
    def test_add(self):
        pass
`, 'python')
    expect(found).toEqual([
      { name: 'test_rejects', group: [], rows: ['zero', 'negative'], startLine: 4, endLine: 12 },
      { name: 'test_add', group: ['TestCart'], rows: [], startLine: 15, endLine: 16 },
    ])
  })

  test('vitest and jest: describe blocks, each, skip, quotes in names', async () => {
    const found = scanCases(`describe('cart', () => {
  describe("add", () => {
    it('keeps the user\\'s order', () => { expect(1).toBe(1) })
    test.each([[1], [2]])('adds %s', n => {
      expect(n)
    })
  })
  it.skip(\`empty\`, () => {})
})
submit('not a test', () => {})
`, 'js')
    expect(found.map(one => [...one.group, one.name].join(' > '))).toEqual([
      "cart > add > keeps the user's order", 'cart > add > adds %s', 'cart > empty',
    ])
    expect([found[1]!.startLine, found[1]!.endLine]).toEqual([4, 6])
  })

  test('go tables name their rows, TestMain is no test', async () => {
    const found = scanCases(`func TestMain(m *testing.M) {}

func TestAdd(t *testing.T) {
	for _, tc := range []struct{ name string }{
		{name: "empty cart"},
		{name: "two items"},
	} {
		t.Run(tc.name, func(t *testing.T) {})
	}
}
`, 'go')
    expect(found.map(one => [one.name, one.rows])).toEqual([['TestAdd', ['empty cart', 'two items']]])
  })

  test('rust, java and ruby', async () => {
    expect(scanCases('#[cfg(test)]\nmod tests {\n    fn helper() {}\n    #[test]\n    fn adds() {}\n}\n', 'rust').map(one => one.name)).toEqual(['adds'])
    expect(scanCases('class CartTest {\n    @Test\n    void adds() {\n    }\n    void helper() {\n    }\n}\n', 'java').map(one => one.name)).toEqual(['adds'])
    expect(scanCases("describe Cart do\n  it 'adds' do\n    x\n  end\nend\n", 'ruby')).toEqual([{ name: 'adds', group: ['Cart'], rows: [], startLine: 2, endLine: 4 }])
  })
})

test('test files and what they are named for', async () => {
  for (const path of ['tests/test_cart.py', 'src/cart.test.ts', 'a/__tests__/cart.tsx', 'cart_test.go', 'CartTest.java', 'cart_spec.rb']) {
    expect(isTestPath(path), path).toBe(true)
    expect(subjectOf(path).toLowerCase(), path).toBe('cart')
  }
  for (const path of ['src/testing.py', 'src/contest.ts', 'latest.go', 'tests/data.json', 'tests/conftest.py']) {
    expect(isTestPath(path), path).toBe(false)
  }
  expect(readable('test_rejects_negative_amount', 'python')).toBe('rejects negative amount')
  expect(readable('TestRejectsNegative', 'go')).toBe('Rejects negative')
})

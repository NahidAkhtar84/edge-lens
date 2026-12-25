import type { TestCase } from '../../types'
import { callName } from './pair'
import { dirName, languageOf, stemOf } from './scan'

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0]

/** Text a drawing takes: tab and newline are its only control characters. */
export const drawable = (text: string): string =>
  text
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')

const TODO = 'describe the edge case'

/** A new empty case in the style of the one it goes after. */
export const scaffold = (path: string, symbol: string, after: TestCase | undefined): string => {
  const language = languageOf(path)
  const call = callName(symbol)
  const snake = call.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/\W+/g, '_').toLowerCase()
  const pascal = call.replace(/(^|_)(\w)/g, (_, __, one: string) => one.toUpperCase())
  const head =
    after?.source.split('\n').find(line => /\b(def|it|test|func|fn|void|fun|function)\b/.test(line)) ?? ''
  const pad = indentOf(head)
  switch (language) {
    case 'python': {
      const self = /\(\s*self\b/.test(head) ? 'self' : ''
      const isAsync = /^\s*async\b/.test(head) ? 'async ' : ''

      return `${pad}${isAsync}def test_${snake}_edge_case(${self}):\n${pad}    # ${TODO}\n${pad}    assert ${call}() == ...`
    }
    case 'js': {
      const word = /^\s*test\b/.test(head) ? 'test' : 'it'

      return `${pad}${word}('${TODO}', () => {\n${pad}  expect(${call}()).toBe()\n${pad}})`
    }
    case 'go':
      return `func Test${pascal}EdgeCase(t *testing.T) {\n\t// ${TODO}\n\tt.Fatal("not written yet")\n}`
    case 'rust':
      return `${pad}#[test]\n${pad}fn ${snake}_edge_case() {\n${pad}    // ${TODO}\n${pad}    todo!()\n${pad}}`
    default:
      return after?.source ?? ''
  }
}

/** A first test file for a source file that has none. */
export const newFile = (testPath: string, sourcePath: string, symbol: string): string => {
  const body = scaffold(testPath, symbol, undefined)
  const name = symbol.split('.')[0]!
  switch (languageOf(testPath)) {
    case 'python': {
      const module = sourcePath.replace(/\.py$/, '').replace(/^src\//, '').replace(/\//g, '.')

      return `from ${module} import ${name}\n\n\n${body}\n`
    }
    case 'js': {
      const up = dirName(testPath) === dirName(sourcePath) ? './' : '../'

      return `import { ${name} } from '${up}${stemOf(sourcePath)}'\n\n${body}\n`
    }
    case 'go':
      return `package ${(dirName(sourcePath).split('/').at(-1) || 'main').replace(/\W/g, '')}\n\nimport "testing"\n\n${body}\n`
    default:
      return `${body}\n`
  }
}

/** The blank lines a new case is set apart by. */
export const gapBefore = (path: string, draft: string): string[] =>
  languageOf(path) === 'python' && !/^\s/.test(draft) ? ['', ''] : ['']

/** Replaces lines `start`..`end`, or with `end < start` inserts before `start`. */
export const replaceLines = (
  text: string,
  start: number,
  end: number,
  draft: readonly string[],
): string => {
  const isWindows = /\r\n/.test(text)
  const lines = text.split(/\r?\n/)
  lines.splice(start - 1, Math.max(0, end - start + 1), ...draft)

  return lines.join(isWindows ? '\r\n' : '\n')
}

export const askClaude = (ask: {
  text: string
  sourcePath: string
  symbol: string
  testPath: string
}): string =>
  [
    `Add a regression test for this edge case: ${ask.text.trim()}`,
    '',
    `Code under test: ${ask.sourcePath}${ask.symbol === '' ? '' : ` (${ask.symbol})`}`,
    ask.testPath === ''
      ? "There is no test file for it yet: create one where this repository's conventions put it."
      : `Test file: ${ask.testPath}. Put it beside the related cases and follow their style.`,
    '',
    'Run only the new test and say whether it passes. If it fails because the code is wrong, leave the code as it is and tell me what is wrong.',
  ].join('\n')

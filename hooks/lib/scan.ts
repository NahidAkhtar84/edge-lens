/**
 * A light reading of source code: enough to find functions and tests with
 * their line ranges in several languages, with no parser to ship.
 */

export type Language =
  | 'python' | 'js' | 'go' | 'rust' | 'java' | 'csharp' | 'php' | 'ruby'

const EXTENSIONS: Record<string, Language> = {
  py: 'python',
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js',
  go: 'go', rs: 'rust', java: 'java', kt: 'java', cs: 'csharp', php: 'php', rb: 'ruby',
}

export const languageOf = (path: string): Language | undefined =>
  /\.d\.[cm]?ts$/.test(path)
    ? undefined
    : EXTENSIONS[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '']

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirName = (path: string) =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
export const stemOf = (path: string) => baseName(path).replace(/(\.\w+)$/, '')

export const isTestPath = (path: string): boolean => {
  const name = baseName(path)
  switch (languageOf(path)) {
    case 'python':
      return /^test_.*\.py$|_test\.py$|^tests\.py$/.test(name)
    case 'js':
      return /\.(test|spec|e2e|cy)\.\w+$/.test(name) ||
        /(^|\/)__tests__\//.test(path)
    case 'go':
      return name.endsWith('_test.go')
    case 'rust':
      return /(^|\/)tests\//.test(path)
    case 'java':
    case 'csharp':
      return /(Test|Tests|IT|Spec)\.\w+$/.test(name)
    case 'php':
      return /Test\.php$/.test(name)
    case 'ruby':
      return /_(spec|test)\.rb$|^test_.*\.rb$/.test(name)
    default:
      return false
  }
}

/** What a test file is named for: `test_billing.py` and `billing.test.ts` give `billing`. */
export const subjectOf = (testPath: string): string =>
  stemOf(testPath)
    .replace(/\.(test|spec|e2e|cy)$/, '')
    .replace(/^test_|_test$|_spec$/g, '')
    .replace(/(Tests?|IT|Spec)$/, '')

export const sameName = (a: string, b: string): boolean => {
  const plain = (text: string) => text.replace(/[-_.]/g, '').toLowerCase()

  return plain(a) !== '' && plain(a) === plain(b)
}

/**
 * The text with the inside of every string and comment blanked, same length
 * and same line breaks, so brackets and keywords found in it are code.
 */
export const maskText = (text: string, language: Language): string => {
  const out = text.split('')
  const blank = (from: number, to: number) => {
    for (let i = from; i < to && i < out.length; i++) {
      if (out[i] !== '\n') out[i] = ' '
    }
  }
  const hasHash = ['python', 'ruby', 'php'].includes(language)
  const hasSlash = language !== 'python' && language !== 'ruby'
  // One entry per open template literal: the depth of braces in its `${ }`.
  const templates: number[] = []
  let i = 0

  const template = (from: number) => {
    let at = from
    while (at < text.length) {
      if (text[at] === '\\') at += 2
      else if (text[at] === '`') {
        blank(from, at)

        return at + 1
      } else if (text[at] === '$' && text[at + 1] === '{') {
        blank(from, at + 2)
        templates.push(0)

        return at + 2
      } else at++
    }
    blank(from, at)

    return at
  }

  while (i < text.length) {
    const c = text[i]!
    if (hasHash && c === '#' && !(language === 'php' && text[i + 1] === '[')) {
      const end = text.indexOf('\n', i)
      const to = end < 0 ? text.length : end
      blank(i, to)
      i = to
    } else if (hasSlash && c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i)
      const to = end < 0 ? text.length : end
      blank(i, to)
      i = to
    } else if (hasSlash && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const to = end < 0 ? text.length : end + 2
      blank(i, to)
      i = to
    } else if (
      (language === 'python' || language === 'java' || language === 'csharp') &&
      (text.startsWith('"""', i) || (language === 'python' && text.startsWith("'''", i)))
    ) {
      const quote = text.slice(i, i + 3)
      let end = text.indexOf(quote, i + 3)
      while (end > 0 && text[end - 1] === '\\') end = text.indexOf(quote, end + 1)
      const to = end < 0 ? text.length : end + 3
      blank(i, to)
      i = to
    } else if (c === '`' && language === 'go') {
      const end = text.indexOf('`', i + 1)
      const to = end < 0 ? text.length : end
      blank(i + 1, to)
      i = to + 1
    } else if (c === '`' && language === 'js') {
      i = template(i + 1)
    } else if (templates.length > 0 && c === '{') {
      templates[templates.length - 1]!++
      i++
    } else if (templates.length > 0 && c === '}') {
      if (templates.at(-1) === 0) {
        templates.pop()
        blank(i, i + 1)
        i = template(i + 1)
      } else {
        templates[templates.length - 1]!--
        i++
      }
    } else if (c === "'" && language === 'rust') {
      // A lifetime ('a) opens no string; a char ('x', '\n') does.
      const char = /^'(\\.[^']*|[^\\'])'/.exec(text.slice(i, i + 12))
      if (char !== null) blank(i + 1, i + char[0].length - 1)
      i += char?.[0].length ?? 1
    } else if (c === '"' || c === "'") {
      let end = i + 1
      const isLong = language === 'php' || language === 'ruby' || language === 'rust'
      while (end < text.length && text[end] !== c && (isLong || text[end] !== '\n')) {
        end += text[end] === '\\' ? 2 : 1
      }
      blank(i + 1, end)
      i = end + 1
    } else if (c === '/' && language === 'js') {
      const before = /(^|[(,=:[!&|?{};\n]|=>|\breturn)\s*$/.test(
        text.slice(Math.max(0, i - 12), i),
      )
      const literal = before
        ? /^\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//.exec(
            text.slice(i, i + 500),
          )
        : null
      if (literal !== null) blank(i, i + literal[0].length)
      i += literal?.[0].length ?? 1
    } else i++
  }

  return out.join('')
}

/** Index just past the bracket that closes the one at `open`, or -1. */
const closeOf = (masked: string, open: number): number => {
  let depth = 0
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]!
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }

  return -1
}

/** Past the `{ }` body that follows `from`; a `{ }` return type before it is stepped over. */
const bodyEnd = (masked: string, from: number): number => {
  for (let i = from; i < masked.length; i++) {
    const c = masked[i]!
    if (c === ';') return i + 1
    if (c === '(' || c === '[') {
      const past = closeOf(masked, i)
      if (past < 0) return masked.length
      i = past - 1
    } else if (c === '{') {
      const past = closeOf(masked, i)
      if (past < 0) return masked.length
      const next = /^\s*(\{|\|\s|&\s|\[\]\s*\{)/.exec(masked.slice(past, past + 40))
      if (next === null) return past
      i = past - 1
    }
  }

  return masked.length
}

/** Past a `const x = ...` statement, semicolons or not. */
const statementEnd = (masked: string, from: number): number => {
  for (let i = from; i < masked.length; i++) {
    const c = masked[i]!
    if (c === '(' || c === '[' || c === '{') {
      const past = closeOf(masked, i)
      if (past < 0) return masked.length
      i = past - 1
    } else if (c === ';') return i + 1
    else if (c === '\n') {
      const before = masked.slice(from, i).trimEnd()
      const after = masked.slice(i).trimStart()
      const goesOn =
        /(=>|[=,+\-*/&|?:<(]|\bas|\bsatisfies|\bawait|\bextends)$/.test(before) ||
        before === '' ||
        /^(\.|\?|:|&&|\|\||\+|=|\)|\]|as\b|satisfies\b|<)/.test(after)
      if (!goesOn) return i
    }
  }

  return masked.length
}

class Lines {
  private readonly starts: number[] = [0]
  readonly count: number

  constructor(readonly text: string) {
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') this.starts.push(i + 1)
    }
    this.count = text.endsWith('\n') ? this.starts.length - 1 : this.starts.length
  }

  /** 1-based line of an offset. */
  at(offset: number): number {
    let low = 0
    let high = this.starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (this.starts[mid]! <= offset) low = mid
      else high = mid - 1
    }

    return low + 1
  }

  line(number: number): string {
    const from = this.starts[number - 1]
    if (from === undefined) return ''
    const to = this.starts[number]

    return this.text.slice(from, to === undefined ? undefined : to - 1)
  }
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].length

/** Last line of an indented block whose header ends on `headerEnd`. */
const indentedEnd = (lines: Lines, headerEnd: number, indent: number): number => {
  let last = headerEnd
  for (let at = headerEnd + 1; at <= lines.count; at++) {
    const line = lines.line(at)
    if (line.trim() === '') continue
    if (indentOf(line) <= indent) break
    last = at
  }

  return last
}

export type Block = {
  name: string
  kind: 'function' | 'type'
  startLine: number
  endLine: number
}

const NOT_METHODS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'super', 'using',
  'with', 'lock', 'foreach', 'elseif', 'sizeof', 'typeof', 'await', 'new', 'throw',
  'synchronized', 'try', 'else', 'do', 'when',
])

/** Decorators, attributes and doc comments directly above belong to the block. */
const withLeading = (raw: Lines, start: number, language: Language): number => {
  const leading =
    language === 'python' || language === 'js'
      ? /^\s*@/
      : language === 'csharp'
        ? /^\s*\[.*\]\s*$/
        : /^\s*(@|#!?\[)/
  let at = start
  while (at > 1 && leading.test(raw.line(at - 1))) at--

  return at
}

const scanPython = (raw: Lines, masked: Lines): Block[] => {
  const blocks: Block[] = []
  const pattern = /^([ \t]*)(?:async[ \t]+)?(def|class)[ \t]+(\w+)/gm
  for (const match of masked.text.matchAll(pattern)) {
    const start = masked.at(match.index)
    const after = match.index + match[0].length
    const paren = /^\s*(\[|\()/.exec(masked.text.slice(after, after + 80))
    const past =
      paren === null ? after : closeOf(masked.text, after + paren[0].length - 1)
    const headerEnd = masked.at(past < 0 ? after : past)
    blocks.push({
      name: match[3]!,
      kind: match[2] === 'def' ? 'function' : 'type',
      startLine: pythonDecorated(raw, masked, start, match[1]!.length),
      endLine: indentedEnd(masked, headerEnd, match[1]!.length),
    })
  }

  return blocks
}

/** A decorator may span lines (`@pytest.mark.parametrize(...)`), so walk back to its `@`. */
const pythonDecorated = (raw: Lines, masked: Lines, start: number, indent: number) => {
  let first = start
  for (let at = start - 1; at >= 1; at--) {
    const line = masked.line(at)
    if (raw.line(at).trim() === '') break
    if (indentOf(raw.line(at)) < indent) break
    if (indentOf(line) === indent && /^\s*@/.test(line)) first = at
    else if (indentOf(raw.line(at)) === indent && !/^\s*[)\]}#@]/.test(raw.line(at))) break
  }

  return first
}

const scanRuby = (raw: Lines, masked: Lines): Block[] => {
  const blocks: Block[] = []
  const pattern = /^([ \t]*)(def|class|module)[ \t]+(?:self\.)?([\w:]+[?!]?)/gm
  for (const match of masked.text.matchAll(pattern)) {
    const start = masked.at(match.index)
    blocks.push({
      name: match[3]!,
      kind: match[2] === 'def' ? 'function' : 'type',
      startLine: start,
      endLine: rubyEnd(masked, start, match[1]!.length),
    })
  }

  return blocks
}

const rubyEnd = (masked: Lines, start: number, indent: number) => {
  for (let at = start + 1; at <= masked.count; at++) {
    const line = masked.line(at)
    if (indentOf(line) === indent && /^\s*end\b/.test(line)) return at
  }

  return start
}

type Rule = {
  pattern: RegExp
  kind: Block['kind']
  end: 'body' | 'statement' | 'call'
}

const TYPE_RULE = (words: string): Rule => ({
  pattern: new RegExp(
    `^[ \\t]*(?:[\\w@]+[ \\t]+)*?(?:${words})[ \\t]+(\\w+)`, 'gm',
  ),
  kind: 'type',
  end: 'body',
})

const RULES: Partial<Record<Language, Rule[]>> = {
  js: [
    {
      pattern: /^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?function[ \t]*\*?[ \t]*([\w$]+)/gm,
      kind: 'function', end: 'body',
    },
    {
      pattern: /^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?class[ \t]+([\w$]+)/gm,
      kind: 'type', end: 'body',
    },
    {
      pattern: /^[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+([\w$]+)(?:[ \t]*:[^=\n]+)?[ \t]*=[ \t]*(?=(?:async\b[ \t]*)?(?:\(|<|function\b|[\w$]+[ \t]*=>))/gm,
      kind: 'function', end: 'statement',
    },
    {
      pattern: /^(?:export[ \t]+)?const[ \t]+([\w$]+)[^=\n]*=[ \t]*(?=[\w$.]+(?:<[^\n]*>)?\()/gm,
      kind: 'function', end: 'statement',
    },
    {
      pattern: /^[ \t]+(?:(?:public|private|protected|static|async|override|readonly|get|set)[ \t]+)*[*#]?([\w$]+)[ \t]*(?:<[^>\n]*>)?\(/gm,
      kind: 'function', end: 'call',
    },
  ],
  go: [
    { pattern: /^func[ \t]+(?:\([^)]*\)[ \t]*)?(\w+)/gm, kind: 'function', end: 'body' },
    { pattern: /^type[ \t]+(\w+)[ \t]+(?:struct|interface)/gm, kind: 'type', end: 'body' },
  ],
  rust: [
    {
      pattern: /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:const[ \t]+|async[ \t]+|unsafe[ \t]+)*fn[ \t]+(\w+)/gm,
      kind: 'function', end: 'body',
    },
    {
      pattern: /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:struct|enum|trait|mod)[ \t]+(\w+)/gm,
      kind: 'type', end: 'body',
    },
    {
      pattern: /^[ \t]*impl(?:<[^>\n]*>)?[ \t]+(?:[\w:<>, ']+[ \t]+for[ \t]+)?(\w+)/gm,
      kind: 'type', end: 'body',
    },
  ],
  java: [
    TYPE_RULE('class|interface|enum|record|object'),
    { pattern: /^[ \t]*(?:[\w@]+[ \t]+)*fun[ \t]+(?:<[^>\n]*>[ \t]*)?(?:\w+\.)?(\w+|`[^`\n]+`)/gm, kind: 'function', end: 'body' },
    { pattern: /^[ \t]+(?:[\w<>[\],.?]+[ \t]+)+(\w+)[ \t]*\(/gm, kind: 'function', end: 'call' },
  ],
  csharp: [
    TYPE_RULE('class|interface|enum|record|struct'),
    { pattern: /^[ \t]+(?:[\w<>[\],.?]+[ \t]+)+(\w+)[ \t]*(?:<[^>\n]*>)?\(/gm, kind: 'function', end: 'call' },
  ],
  php: [
    TYPE_RULE('class|interface|trait|enum'),
    { pattern: /^[ \t]*(?:\w+[ \t]+)*function[ \t]+&?(\w+)/gm, kind: 'function', end: 'body' },
  ],
}

const scanBraces = (raw: Lines, masked: Lines, language: Language): Block[] => {
  const text = masked.text
  const blocks: Block[] = []
  for (const rule of RULES[language] ?? []) {
    for (const match of text.matchAll(rule.pattern)) {
      const name = match[1]!
      if (NOT_METHODS.has(name)) continue
      const after = match.index + match[0].length
      let end: number
      if (rule.end === 'body') end = bodyEnd(text, after)
      else if (rule.end === 'statement') end = statementEnd(text, after)
      else {
        // `name(...)` is a method only where a body follows the arguments.
        if (/\b(return|new|throw|await|else)\b/.test(match[0])) continue
        const past = closeOf(text, after - 1)
        if (past < 0) continue
        const tail = /^\s*(?::[^;{}=]*|->[^;{}=]*|throws[^;{]*|where[^;{]*)?\s*(\{|=>)/.exec(
          text.slice(past, past + 300),
        )
        if (tail === null || (tail[1] === '=>' && language !== 'csharp')) continue
        end = tail[1] === '{'
          ? bodyEnd(text, past + tail[0].length - 1)
          : statementEnd(text, past + tail[0].length)
      }
      const start = masked.at(match.index)
      blocks.push({
        name: name.replace(/`/g, ''),
        kind: rule.kind,
        startLine: withLeading(raw, start, language),
        endLine: Math.max(start, masked.at(Math.max(match.index, end - 1))),
      })
    }
  }

  return blocks
}

/**
 * Functions and types with their lines, methods as `Type.method`. A function
 * inside another function belongs to the outer one and is left out.
 */
export const scanBlocks = (text: string, language: Language): Block[] => {
  const raw = new Lines(text)
  const masked = new Lines(maskText(text, language))
  const found =
    language === 'python' ? scanPython(raw, masked)
      : language === 'ruby' ? scanRuby(raw, masked)
        : scanBraces(raw, masked, language)
  found.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)

  const kept: Block[] = []
  for (const block of found) {
    const around = kept.filter(
      one => one.startLine <= block.startLine && one.endLine >= block.endLine,
    )
    if (around.some(one => one.kind === 'function')) continue
    if (kept.some(one => one.startLine === block.startLine && one.endLine === block.endLine)) {
      continue
    }
    const owner = around.at(-1)
    kept.push(
      owner !== undefined && block.kind === 'function'
        ? { ...block, name: `${owner.name}.${block.name}` }
        : block,
    )
  }

  return kept
}

export type RawCase = {
  name: string
  group: string[]
  rows: string[]
  startLine: number
  endLine: number
}

const readString = (text: string, at: number): string | undefined => {
  const quote = text[at]
  if (quote !== '"' && quote !== "'" && quote !== '`') return undefined
  let out = ''
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      out += text[i + 1] ?? ''
      i++
    } else if (text[i] === quote) return out
    else out += text[i]
  }

  return undefined
}

const scanJsCases = (raw: Lines, masked: Lines): RawCase[] => {
  const text = masked.text
  const calls: { isGroup: boolean; name: string; start: number; end: number }[] = []
  const pattern =
    /(?<![\w$.])(describe|suite|context|it|test|specify)((?:\.(?:only|skip|concurrent|sequential|todo|fails|serial|parallel))*)(\.(?:each|for))?\s*(?=[(`])/g
  for (const match of text.matchAll(pattern)) {
    let open = match.index + match[0].length
    // `it.each(table)(name, fn)`: the table first, the name in the second call.
    if (match[3] !== undefined) {
      const past = text[open] === '`' ? text.indexOf('`', open + 1) + 1 : closeOf(text, open)
      if (past <= 0) continue
      open = past + /^\s*/.exec(text.slice(past))![0].length
    }
    if (text[open] !== '(') continue
    const end = closeOf(text, open)
    if (end < 0) continue
    const first = open + 1 + /^\s*/.exec(raw.text.slice(open + 1))![0].length
    const name = readString(raw.text, first)
    if (name === undefined) continue
    calls.push({
      isGroup: /^(describe|suite|context)$/.test(match[1]!),
      name,
      start: match.index,
      end,
    })
  }

  return calls
    .filter(call => !call.isGroup)
    .map(call => ({
      name: call.name,
      group: calls
        .filter(one => one.isGroup && one.start < call.start && one.end >= call.end)
        .map(one => one.name),
      rows: [],
      startLine: masked.at(call.start),
      endLine: masked.at(call.end - 1),
    }))
}

const scanRubyCases = (raw: Lines, masked: Lines): RawCase[] => {
  const blocks: (RawCase & { isGroup: boolean })[] = []
  const pattern = /^([ \t]*)(?:RSpec\.)?(describe|context|it|specify|test|scenario)[ \t(]+(?=["'\w:])/gm
  for (const match of masked.text.matchAll(pattern)) {
    const start = masked.at(match.index)
    if (!/\bdo\b/.test(masked.line(start))) continue
    const at = match.index + match[0].length
    blocks.push({
      isGroup: match[2] === 'describe' || match[2] === 'context',
      name: readString(raw.text, at) ?? /^[\w:]+/.exec(raw.text.slice(at))?.[0] ?? '',
      group: [],
      rows: [],
      startLine: start,
      endLine: rubyEnd(masked, start, match[1]!.length),
    })
  }

  return blocks
    .filter(one => !one.isGroup)
    .map(({ isGroup: _, ...one }) => ({
      ...one,
      group: blocks
        .filter(outer => outer.isGroup && outer.startLine < one.startLine && outer.endLine >= one.endLine)
        .map(outer => outer.name),
    }))
}

const bodyOf = (raw: Lines, from: number, to: number) => {
  const out: string[] = []
  for (let at = from; at <= to; at++) out.push(raw.line(at))

  return out.join('\n')
}

export const scanCases = (text: string, language: Language): RawCase[] => {
  const raw = new Lines(text)
  if (language === 'js') return scanJsCases(raw, new Lines(maskText(text, language)))

  const cases: RawCase[] =
    language === 'ruby' ? scanRubyCases(raw, new Lines(maskText(text, language))) : []
  for (const block of scanBlocks(text, language)) {
    if (block.kind !== 'function') continue
    const path = block.name.split('.')
    const name = path.at(-1)!
    const source = bodyOf(raw, block.startLine, block.endLine)
    const isCase =
      language === 'python' || language === 'ruby' ? /^test/.test(name)
        : language === 'go' ? /^(Test|Fuzz)([A-Z_0-9]|$)/.test(name) && name !== 'TestMain'
          : language === 'rust' ? /#\[(?:\w+::)*(test|rstest)\b/.test(source)
            : language === 'java' ? /@(Test|ParameterizedTest|RepeatedTest)\b/.test(source)
              : language === 'csharp' ? /\[(Fact|Theory|Test|TestCase|TestMethod)\b/.test(source)
                : /^test/.test(name) || /#\[Test\]|@test\b/.test(source)
    if (!isCase) continue
    const rows =
      language === 'go'
        ? [...source.matchAll(/(?:t\.Run\(|\b[nN]ame:\s*)"((?:\\.|[^"\\])*)"/g)].map(one => one[1]!)
        : language === 'python'
          ? [...source.matchAll(/\bid=["']([^"'\n]+)["']/g)].map(one => one[1]!)
          : []
    cases.push({
      name,
      group: path.slice(0, -1),
      rows,
      startLine: block.startLine,
      endLine: block.endLine,
    })
  }

  return cases.sort((a, b) => a.startLine - b.startLine)
}

/** `test_rejects_negative_amount` and `TestRejectsNegativeAmount` as words. */
export const readable = (name: string, language: Language): string => {
  if (language === 'js' || /\s/.test(name)) return name
  const words = name
    .replace(/^(test|Test|Fuzz)_?(?=.)/, '')
    .replace(/_+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()

  return words === '' ? name : words.replace(/ [A-Z](?=[a-z])/g, one => one.toLowerCase())
}

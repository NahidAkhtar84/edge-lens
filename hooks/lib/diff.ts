/** Unified diffs: reading git's, and writing small ones for previews. */

export type Hunk = { oldStart: number; newStart: number; lines: string[] }

export type FileDiff = {
  path: string
  change: 'added' | 'modified' | 'deleted' | 'renamed'
  isBinary: boolean
  hunks: Hunk[]
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

const unquote = (name: string): string => {
  const text = name.replace(/\t$/, '')
  if (!text.startsWith('"')) return text
  try {
    return JSON.parse(text) as string
  } catch {
    return text.slice(1, -1)
  }
}

export const parseDiff = (text: string): FileDiff[] => {
  const files: FileDiff[] = []
  let file: FileDiff | undefined
  let hunk: Hunk | undefined
  let oldLeft = 0
  let newLeft = 0

  for (const line of text.split('\n')) {
    // Inside a hunk the counts decide, so a removed line "-- a/x" is no header.
    if (hunk !== undefined && (oldLeft > 0 || newLeft > 0)) {
      const mark = line[0]
      if (mark === '+') newLeft--
      else if (mark === '-') oldLeft--
      else if (mark !== '\\') {
        oldLeft--
        newLeft--
      }
      if (mark !== '\\') hunk.lines.push(line === '' ? ' ' : line)
      continue
    }
    if (line.startsWith('diff --git ')) {
      const same = /^diff --git a\/(.*) b\/\1$/.exec(line)
      file = {
        path: same?.[1] ?? '',
        change: 'modified',
        isBinary: false,
        hunks: [],
      }
      files.push(file)
      hunk = undefined
      continue
    }
    if (file === undefined) continue
    const header = HUNK.exec(line)
    if (header !== null) {
      oldLeft = Number(header[2] ?? 1)
      newLeft = Number(header[4] ?? 1)
      hunk = {
        oldStart: Number(header[1]),
        newStart: Number(header[3]),
        lines: [],
      }
      file.hunks.push(hunk)
    } else if (line.startsWith('new file mode')) file.change = 'added'
    else if (line.startsWith('deleted file mode')) file.change = 'deleted'
    else if (line.startsWith('rename to ')) {
      file.change = 'renamed'
      file.path = unquote(line.slice(10))
    } else if (line.startsWith('--- a/') && file.path === '') {
      file.path = unquote(line.slice(6))
    } else if (line.startsWith('+++ b/')) file.path = unquote(line.slice(6))
    else if (line.startsWith('Binary files ')) file.isBinary = true
  }

  return files.filter(one => one.path !== '')
}

/** A whole file as one added hunk: what git leaves out for untracked files. */
export const addedFile = (path: string, text: string): FileDiff => {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()

  return {
    path,
    change: 'added',
    isBinary: false,
    hunks:
      lines.length === 0
        ? []
        : [{ oldStart: 0, newStart: 1, lines: lines.map(one => `+${one}`) }],
  }
}

export const countLines = (hunks: readonly Hunk[]) => {
  let added = 0
  let removed = 0
  for (const { lines } of hunks) {
    for (const line of lines) {
      if (line[0] === '+') added++
      else if (line[0] === '-') removed++
    }
  }

  return { added, removed }
}

/** New-side numbers of the added lines. */
export const addedLines = (hunks: readonly Hunk[]): Set<number> => {
  const found = new Set<number>()
  for (const hunk of hunks) {
    let at = hunk.newStart
    for (const line of hunk.lines) {
      if (line[0] === '+') found.add(at)
      if (line[0] !== '-') at++
    }
  }

  return found
}

/**
 * Splits hunks by who owns each line, so that one function's change reads on
 * its own. A removed line goes with the line before it, or else the next one.
 */
export const splitByOwner = (
  hunks: readonly Hunk[],
  ownerOf: (newLine: number) => string,
): Map<string, Hunk[]> => {
  const parts = new Map<string, Hunk[]>()

  for (const hunk of hunks) {
    let oldAt = hunk.oldStart
    let newAt = hunk.newStart
    let current: { owner: string; hunk: Hunk } | undefined
    const close = () => {
      if (current?.hunk.lines.some(line => line[0] !== ' ')) {
        const list = parts.get(current.owner) ?? []
        list.push(current.hunk)
        parts.set(current.owner, list)
      }
      current = undefined
    }
    for (const line of hunk.lines) {
      const owner: string =
        line[0] === '-' && current !== undefined ? current.owner : ownerOf(newAt)
      if (current?.owner !== owner) {
        close()
        current = {
          owner,
          hunk: { oldStart: oldAt, newStart: newAt, lines: [] },
        }
      }
      current!.hunk.lines.push(line)
      if (line[0] !== '+') oldAt++
      if (line[0] !== '-') newAt++
    }
    close()
  }

  return parts
}

/** Hunks as text, cut at a line once `limit` characters are written. */
export const formatHunks = (hunks: readonly Hunk[], limit = 30_000) => {
  const out: string[] = []
  let size = 0
  let isCut = false
  for (const hunk of hunks) {
    if (isCut) break
    const kept: string[] = []
    for (const line of hunk.lines) {
      if (size + line.length > limit) {
        isCut = true
        break
      }
      kept.push(line)
      size += line.length + 1
    }
    if (kept.length === 0) break
    const olds = kept.filter(line => line[0] !== '+').length
    const news = kept.filter(line => line[0] !== '-').length
    out.push(
      `@@ -${hunk.oldStart},${olds} +${hunk.newStart},${news} @@`,
      ...kept,
    )
  }

  return { text: out.join('\n'), isCut }
}

/** The change from one run of lines to another, with the rest of the file around it. */
export const editHunk = (
  file: readonly string[],
  start: number,
  removed: readonly string[],
  added: readonly string[],
  context = 3,
): Hunk => {
  let head = 0
  while (
    head < removed.length &&
    head < added.length &&
    removed[head] === added[head]
  ) {
    head++
  }
  let tail = 0
  while (
    tail < removed.length - head &&
    tail < added.length - head &&
    removed[removed.length - 1 - tail] === added[added.length - 1 - tail]
  ) {
    tail++
  }
  const from = start - 1 + head
  const to = start - 1 + removed.length - tail
  const first = Math.max(0, from - context)

  return {
    oldStart: first + 1,
    newStart: first + 1,
    lines: [
      ...file.slice(first, from).map(line => ` ${line}`),
      ...removed.slice(head, removed.length - tail).map(line => `-${line}`),
      ...added.slice(head, added.length - tail).map(line => `+${line}`),
      ...file.slice(to, to + context).map(line => ` ${line}`),
    ],
  }
}

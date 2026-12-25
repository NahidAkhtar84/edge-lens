# Edge Lens

A Claude Code plugin that shows every changed function next to the regression tests that cover it. You see which edge cases are covered, which functions no test mentions, and you add the missing cases without leaving the pane.

It works in the Claude Code desktop app and in the terminal.

## What it does

- **Code and tests side by side.** Each changed function is one row: its diff on the left, its tests on the right. New and changed tests are marked and come first.
- **Gaps stand out.** Functions that no test names are marked `untested`. **Only untested** hides the rest.
- **Add an edge case.** Describe it in a sentence and Claude writes it, or write it yourself from a scaffold in the style of the tests around it. You can also copy or edit an existing test.
- **Review, save, run.** You see the exact change before anything is written, and can run one test or its whole file from the pane.
- **Any comparison.** Uncommitted changes, the whole branch, or the last commit and after. Submodules and repositories Claude edited are in the repository picker.

After Claude edits code, a line above the prompt says how many changed functions no test names, with a button to review them.

## Install

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `NahidAkhtar84/edge-lens`, then **Add plugin**.

At the prompt of a terminal session:

```
/plugin install edge-lens --marketplace NahidAkhtar84/edge-lens
```

From a shell:

```bash
claude plugin install edge-lens --marketplace NahidAkhtar84/edge-lens
```

## Use

Type `/edge-lens`. With the pane focused: `n` and `p` change file, `g` shows only untested functions, `r` refreshes, `f` opens the full window.

## Languages

| Language | Finds tests | Runs tests with |
| --- | --- | --- |
| Python | pytest, unittest | uv, poetry, `.venv` or `python3 -m pytest` |
| JavaScript, TypeScript | `it`, `test`, `describe`, `.each` | Vitest, Jest |
| Go | `TestX`, with table rows | `go test` |
| Rust | `#[test]`, inline modules too | `cargo test` |
| Java, Kotlin, C#, PHP, Ruby | JUnit, xUnit, NUnit, PHPUnit, RSpec, Minitest | your own **Test command** |

## Options

| Option | Meaning |
| --- | --- |
| Base branch | What "Whole branch" compares with. Detected when empty. |
| Test command | Replaces the detected command. `{file}` and `{name}` are filled in, for example `docker compose exec -T api pytest {file} -k {name}`. |
| Show the summary above the prompt | On by default. |

## How tests are matched

Edge Lens reads names; it does not measure coverage. A test belongs to a function when its body mentions the function by name. So:

- A function reached only through another one, or through an HTTP route, shows as `untested`. Tests from the same test files are listed under **other tests**.
- Two functions with the same name in different files can share a test that belongs to only one of them.

## What it touches

It runs `git` to read changes. It writes a test file only when you press **Save**, and never over a version you have not seen. It runs tests only when you press **Run**. It sends nothing over the network; **Ask Claude to write it** starts an ordinary turn in your session.

## Develop

```bash
claude --plugin-dir .
```

```bash
claude plugin validate . && claude plugin test .
```

MIT licensed.

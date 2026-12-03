
# Overview for AI Agents

## Project Abstract

Ink-Editor (`@rse/ink-editor`) is a TypeScript text editor for the terminal,
built on top of Ink and the Textarea widget of `better-ink-ui`, with the
four exchangeable editing modes Vim, Emacs, Nano, and VS Code, plus
Shiki-based syntax highlighting. It is both a CLI application
(`ink-editor`) and a library (`Editor` widget), built to ESM only
(Ink is ESM-only), with `ink` and `react` as peer dependencies.

## Technology Stack

Build-Tools: npm, @rse/stx, vite, eslint, typescript
Language:    TypeScript
Libraries:   ink, react, better-ink-ui, shiki
Runtime:     Node.js (>= 22.18.0)

## Build Commands

Build and development commands use NPM and STX (`@rse/stx`) as the task runner:

```bash
npm install          # install dependencies

npm start lint       # standard: perform static code analysis
npm start build      # standard: build everything
npm start test       # standard: run unit test suite

npm start test-cov   # run unit test suite with code coverage
npm start dev        # development watch mode (rebuild on change)
npm start run        # run src/ink-editor-cli.ts via `tsx`

npm start clean      # remove dst-stage1/ and dst-stage2/
npm start distclean  # remove node_modules/ and package-lock.json
npm start publish    # publish to npm (restricted to maintainer host)
```

## Build Pipeline

Two-stage build:

1. **Stage 1** — TypeScript → JavaScript + `.d.ts` declarations (output: `dst-stage1/`)
   configured via `etc/tsc.json` (target ES2023, module ESNext, strict mode).

2. **Stage 2** — Vite bundles stage-1 output into ESM (output: `dst-stage2/`):
   `ink-editor.esm.js` (library) and `ink-editor-cli.esm.js` (CLI, the `bin`),
   where the CLI imports the library bundle. All NPM packages and Node.js built-ins stay external.

Configuration lives in `etc/`: `tsc.json`, `vite.mts`, `eslint.mts`,
`knip.jsonc`, `c8.json`, `stx.conf`. NPM patches live in `package.d/`.
For regression testing always use the all-in-one command `npm start build test`.

## Architecture

### Layering

```
    ink-editor-text         — line geometry and text operations (dependency-free)
  ↓ ink-editor-engine-*     — editing engines Vim/Emacs/Nano/VS Code on string + key tokens (dependency-free)
  ↓ ink-editor-mode         — contract between widget, host, and modes (dependency-free)
  ↓ ink-editor-mode-*       — editing modes, adapting the engines to the contract (dependency-free)
  ↓ ink-editor-syntax       — Shiki-based syntax highlighting as styled ranges
  ↓ ink-editor-widget       — Editor Ink widget on top of the better-ink-ui Textarea
  ↓ ink-editor              — library entry point (public API)
  ↓ ink-editor-cli          — CLI application (file loading/writing, argument parsing)
```

### Key Source Files

- `src/ink-editor.ts`: library entry point, re-exports the public API and provides `editorModes`
- `src/ink-editor-cli.ts`: CLI application, uses only the library entry point
- `src/ink-editor-text.ts`: line geometry of a text and the `TextOps` of the front end
- `src/ink-editor-mode.ts`: `EditorMode`, `EditorHost`, `EditorKey`, `EditorStatus` contract types
- `src/ink-editor-engine-{vim,emacs,nano,vscode}.ts`: the editing engines
- `src/ink-editor-mode-{vim,emacs,nano,vscode}.ts`: the editing modes (`VimMode`, `EmacsMode`, `NanoMode`, `CodeMode`)
- `src/ink-editor-syntax.ts`: syntax language detection and highlighting
- `src/ink-editor-widget.ts`: the `Editor` widget

### Key Test Files

- `tst/ink-editor-1-vim.spec.ts`: terminal-free tests of the Vim engine
- `tst/ink-editor-2-emacs.spec.ts`: terminal-free tests of the Emacs engine
- `tst/ink-editor-3-nano.spec.ts`: terminal-free tests of the Nano engine
- `tst/ink-editor-4-vscode.spec.ts`: terminal-free tests of the VS Code-style engine
- `tst/tsc.json`: TypeScript configuration for the test directory

Tests use Mocha and Chai and run via `tsx`.

## Coding Style

- 4-space indentation, double quotes, no semicolons
- Stroustrup brace style (`else`/`catch`/`finally` on new line after closing brace)
- Comments: `/*  ...  */` with two leading/trailing spaces; no `//` end-of-line comments
- Vertical alignment of similar operators on consecutive lines
- No JSX: React elements are created via `React.createElement` (aliased `h`)
- Imports of internal modules are extension-less (module resolution "Bundler")


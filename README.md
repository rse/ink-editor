
Ink-Editor
==========

Text Editor with Exchangeable Editing Modes for Ink

[![github (author stars)](https://img.shields.io/github/stars/rse?logo=github&label=author%20stars&color=%233377aa)](https://github.com/rse)
[![github (author followers)](https://img.shields.io/github/followers/rse?label=author%20followers&logo=github&color=%234477aa)](https://github.com/rse)

About
-----

**Ink-Editor** is a text editor for the terminal, built on top of
[Ink](https://github.com/vadimdemedes/ink) and the *Textarea* widget of
[better-ink-ui](https://www.npmjs.com/package/better-ink-ui).
It provides the four exchangeable editing modes *Vim*, *Emacs*, *Nano*,
and *VS Code*, plus syntax highlighting via [Shiki](https://shiki.style/).

**Ink-Editor** is both a stand-alone text editor application
(`ink-editor`) and a library, providing the reusable `Editor`
widget for embedding the editor into your own Ink application.
The editing engines are dependency-free, i.e., they know nothing
about React, Ink, or any terminal, and are tested terminal-free.

Installation
------------

**Ink-Editor** is published as a Node Package Manager (NPM) package
named [`@rse/ink-editor`](https://npmjs.com/@rse/ink-editor). Install it, as an
application, globally with the help of the NPM Command-Line Interface (CLI):

```shell
$ npm install -g @rse/ink-editor
```

Or install it, as a library, together with its peer dependencies Ink and React:

```shell
$ npm install react ink @rse/ink-editor
```

Application Usage
-----------------

```txt
$ ink-editor [--mode=vim|emacs|nano|vscode] [--no-syntax] [<file>]
```

- `--mode=<mode>`: the editing mode (default: `vim`).
- `--no-syntax`: disable the syntax highlighting.
- `<file>`: the file to edit (optional; created on the first write if it does not exist).

Line endings (LF/CRLF) and the final newline of a file are preserved on writing.

Library Usage
-------------

```ts
import React                   from "react"
import { render }              from "better-ink-ui"
import { Editor, editorModes } from "@rse/ink-editor"

function App () {
    const [ value, setValue ] = React.useState("Hello World")
    return React.createElement(Editor, {
        value, onChange: setValue, height: 10, mode: editorModes.emacs
    })
}
render(React.createElement(App))
```

The `render` function of better-ink-ui wraps the standard input of Ink
in order to enable mouse input. The main exports are:

- `Editor`: the editor widget, driven by an editing mode.
  Its properties are `value`, `onChange`, `height`, `width`, `focus`, `mode`,
  `host` (file operations and quitting), `file`, and `syntax`.
- `editorModes`: the editing mode factories, by their name (`vim`, `emacs`, `nano`, `vscode`).
- `VimMode`, `EmacsMode`, `NanoMode`, `CodeMode`: the editing mode classes.
- `syntaxLanguage` and `syntaxLoad`: the detection of the language of a file
  and the loading of its Shiki-based syntax highlighting.
- `EditorMode`, `EditorModeFactory`, `EditorHost`, `EditorResult`, etc.:
  the TypeScript types of the contract between widget, host, and modes.

Development
-----------

```shell
$ npm install
$ npm start build test
$ npm start run -- --mode=nano README.md
```

License
-------

Copyright &copy; 2026 Dr. Ralf S. Engelschall (http://engelschall.com/)

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.


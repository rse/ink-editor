#!/usr/bin/env node
/*
**  Ink-Editor -- Text Editor with Exchangeable Editing Modes for Ink
**  Copyright (c) 2026 Dr. Ralf S. Engelschall <rse@engelschall.com>
**
**  Permission is hereby granted, free of charge, to any person obtaining
**  a copy of this software and associated documentation files (the
**  "Software"), to deal in the Software without restriction, including
**  without limitation the rights to use, copy, modify, merge, publish,
**  distribute, sublicense, and/or sell copies of the Software, and to
**  permit persons to whom the Software is furnished to do so, subject to
**  the following conditions:
**
**  The above copyright notice and this permission notice shall be included
**  in all copies or substantial portions of the Software.
**
**  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
**  EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
**  MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
**  IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
**  CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
**  TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
**  SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/

/*  text editor application, on top of the editor widget of the library
    Usage: ink-editor [--mode=vim|emacs|nano|vscode] [--no-syntax] [<file>]  */

/*  external dependencies  */
import fs                                                from "node:fs"
import React                                             from "react"
import { useApp, useWindowSize }                         from "ink"
import { render }                                        from "better-ink-ui"

/*  internal dependencies  */
import { Editor, editorModes as modes,
    syntaxLanguage, syntaxLoad }                         from "./ink-editor.js"
import type { Syntax, EditorModeFactory,
    EditorHost, EditorResult }                           from "./ink-editor.js"

const h = React.createElement

/*  a loaded file (without its final newline and with its line endings normalized), whether
    it was a single empty line, and the outcome of loading it (null without a file name)  */
type Loaded = { text: string, crlf: boolean, blank: boolean, result: EditorResult | null }

/*  statistics of the data of a file on disk  */
const stats = (data: string) => {
    const lines = data === "" ? 0 : data.split("\n").length - (data.endsWith("\n") ? 1 : 0)
    return { lines, bytes: Buffer.byteLength(data) }
}

/*  load a file, if it exists  */
const load = (name: string): Loaded => {
    if (name === "")
        return { text: "", crlf: false, blank: false, result: null }
    if (!fs.existsSync(name))
        return { text: "", crlf: false, blank: false, result: { name, isNew: true, crlf: false, lines: 0, bytes: 0 } }
    let text: string
    try {
        text = fs.readFileSync(name, "utf8")
    }
    catch {
        return { text: "", crlf: false, blank: false, result: { error: "read", detail: name } }
    }
    const info = stats(text)
    const crlf = text.includes("\r\n")
    if (crlf)
        text = text.replaceAll("\r\n", "\n")
    const blank = text === "\n"
    if (text.endsWith("\n"))
        text = text.slice(0, -1)
    return { text, crlf, blank, result: { name, isNew: false, crlf, ...info } }
}

/*  the editor application  */
function App (props: { name: string, file: Loaded, mode: EditorModeFactory, syntax: Syntax | null }) {
    const app          = useApp()
    const { rows }     = useWindowSize()

    /*  the text  */
    const [ value, setValue ] = React.useState(props.file.text)

    /*  the current and saved text, the file name, and the line endings  */
    const valueRef     = React.useRef(props.file.text)
    const savedRef     = React.useRef(props.file.text)
    const nameRef      = React.useRef(props.name)
    const crlfRef      = React.useRef(props.file.crlf)
    const blankRef     = React.useRef(props.file.blank)

    /*  the values are read through references, as the commands of the mode run before a re-render  */
    const onChange = (v: string) => {
        valueRef.current = v
        setValue(v)
    }
    const modified = () => valueRef.current !== savedRef.current

    /*  write the text to a file  */
    const write = (file: string, force: boolean, rename = false): EditorResult => {
        const target = file || nameRef.current
        if (target === "")
            return { error: "noname", detail: "" }
        const isNew = !fs.existsSync(target)
        if (target !== nameRef.current && !isNew && !force)
            return { error: "exists", detail: target }
        const text  = valueRef.current
        let data    = text === "" && !blankRef.current ? "" : text + "\n"
        if (crlfRef.current)
            data = data.replaceAll("\n", "\r\n")
        try {
            fs.writeFileSync(target, data, "utf8")
        }
        catch (err) {
            return { error: "write", detail: err instanceof Error ? err.message : String(err) }
        }
        if (nameRef.current === "" || rename)
            nameRef.current = target
        if (target === nameRef.current)
            savedRef.current = text
        return { name: target, isNew, crlf: crlfRef.current, ...stats(data) }
    }

    /*  reload the text of the edited file  */
    const reload = (): EditorResult => {
        const file = load(nameRef.current)
        if (file.result === null)
            return { error: "noname", detail: "" }
        if ("error" in file.result)
            return file.result
        valueRef.current = savedRef.current = file.text
        crlfRef.current  = file.crlf
        blankRef.current = file.blank
        setValue(file.text)
        return file.result
    }

    /*  the file operations and the quitting for the commands of the mode  */
    const host: EditorHost = {
        name:     () => nameRef.current,
        modified,
        write,
        reload,
        quit:     (failed = false) => {
            if (failed)
                process.exitCode = 1
            app.exit()
        }
    }

    /*  the text area takes all rows except the one of the status line  */
    const height = Math.max(1, rows - 1)
    return h(Editor, { value, onChange, height, mode: props.mode, host, file: props.file.result, syntax: props.syntax })
}

/*  parse the command line  */
let mode      = "vim"
let highlight = true
let name      = ""
for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--mode="))
        mode = arg.slice(7)
    else if (arg === "--no-syntax")
        highlight = false
    else if (arg === "--syntax")
        highlight = true
    else if (arg.startsWith("-") && arg !== "-") {
        process.stderr.write(`ink-editor: ERROR: unknown option "${arg}"\nUsage: ink-editor [--mode=vim|emacs|nano|vscode] [--no-syntax] [<file>]\n`)
        process.exit(1)
    }
    else if (name !== "") {
        process.stderr.write("ink-editor: ERROR: only a single file can be edited\n")
        process.exit(1)
    }
    else
        name = arg
}
if (!Object.hasOwn(modes, mode)) {
    process.stderr.write(`ink-editor: ERROR: unknown mode "${mode}" (known: ${Object.keys(modes).join(", ")})\n`)
    process.exit(1)
}

/*  main entry point  */
if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("ink-editor: ERROR: standard input and output have to be a terminal\n")
    process.exit(1)
}
const file = load(name)

/*  load the syntax highlighting of the file's language, and tokenize the text once
    before the first rendering, so editing afterwards re-tokenizes only changed lines  */
const syntax = highlight && name !== "" ? await syntaxLoad(syntaxLanguage(name)) : null
syntax?.(file.text)

const instance = render(h(App, { name, file, mode: modes[mode], syntax }), {
    exitOnCtrlC:     false,
    alternateScreen: true
})
await instance.waitUntilExit()
process.exit()


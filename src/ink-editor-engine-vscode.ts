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

/*  VS Code-style editing engine, operating on a plain string value and key tokens
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { lineStart, lineEnd, lineNo, lineAt, toOffset, isIdent, isSpace, wordEnd, wordBegin,
    escapeRegExp, literalRegExp, findNext, findPrevious, goalColumn, rowMove } from "./ink-editor-text.js"
import type { TextOps }                                                        from "./ink-editor-text.js"

/*  the outcome of a file operation: a message, whether it is an error,
    and whether forcing it would overwrite an existing other file  */
export type CodeOutcome = { message: string, error: boolean, exists?: boolean }

/*  the file operations of the outside, used by the file commands  */
export interface CodeFiles {
    /*  the name of the edited file ("" for none), and whether the text is modified  */
    name     (): string
    modified (): boolean

    /*  write the text to a file ("" for the edited one), overwriting another existing file
        only with "force", and with "rename" making the written file the edited one  */
    write    (file: string, force: boolean, rename: boolean): CodeOutcome

    /*  quit the editor  */
    quit     (failed?: boolean): void
}

/*  an undo snapshot, a text input (with optional own keys and live changes), a question, and a replacing  */
type Snap     = { value: string, off: number, anchor: number | null }
type Input    = { prompt: () => string, text: string, done: (text: string) => void,
    change?: (text: string) => void, key?: (token: string) => boolean, close?: () => void }
type Question = { prompt: string, take: (token: string) => void }
type Replace  = { from: string, to: string, pos: number, stop: number, wrapped: boolean, match: [ number, number ], count: number }

/*  the key bindings, from keys to command names (the "shift+" variants of the cursor commands select)  */
const BINDINGS = new Map(Object.entries({
    "ctrl+s":           "save",
    "ctrl+q":           "quit",
    "ctrl+w":           "quit",
    "ctrl+z":           "undo",
    "ctrl+y":           "redo",
    "ctrl+shift+z":     "redo",
    "ctrl+x":           "cut",
    "ctrl+c":           "copy",
    "ctrl+v":           "paste",
    "ctrl+a":           "selectAll",
    "ctrl+f":           "find",
    "ctrl+h":           "replace",
    "ctrl+r":           "replace",
    "ctrl+g":           "gotoLine",
    "ctrl+d":           "selectNextMatch",
    "ctrl+l":           "selectLine",
    "ctrl+shift+k":     "deleteLines",
    "ctrl+enter":       "insertLineAfter",
    "ctrl+shift+enter": "insertLineBefore",
    "alt+up":           "moveLinesUp",
    "alt+down":         "moveLinesDown",
    "shift+alt+up":     "copyLinesUp",
    "shift+alt+down":   "copyLinesDown",
    "ctrl+/":           "commentLine",
    "ctrl+_":           "commentLine",
    "ctrl+]":           "indentLines",
    "tab":              "tab",
    "shift+tab":        "outdentLines",
    "escape":           "cancelSelection",
    "enter":            "newline",
    "backspace":        "deleteLeft",
    "delete":           "deleteRight",
    "ctrl+backspace":   "deleteWordLeft",
    "alt+backspace":    "deleteWordLeft",
    "ctrl+delete":      "deleteWordRight",
    "alt+delete":       "deleteWordRight",
    "left":             "cursorLeft",
    "right":            "cursorRight",
    "up":               "cursorUp",
    "down":             "cursorDown",
    "home":             "cursorHome",
    "end":              "cursorEnd",
    "pageup":           "cursorPageUp",
    "pagedown":         "cursorPageDown",
    "ctrl+home":        "cursorTop",
    "ctrl+end":         "cursorBottom",
    "ctrl+left":        "cursorWordLeft",
    "alt+left":         "cursorWordLeft",
    "ctrl+right":       "cursorWordRight",
    "alt+right":        "cursorWordRight"
} as const))
type Command = NonNullable<ReturnType<typeof BINDINGS.get>> | "type"

/*  the line comment prefixes, by file extension (default: "#")  */
const COMMENTS: Record<string, string> = Object.fromEntries([
    ...[ "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "c", "h", "cc", "cpp", "hpp", "cxx", "java",
        "cs", "go", "rs", "swift", "kt", "kts", "scala", "php", "dart", "json5", "jsonc", "groovy", "vue" ]
        .map((ext) => [ ext, "//" ]),
    ...[ "sql", "lua", "hs", "elm", "ada" ].map((ext) => [ ext, "--" ]),
    ...[ "tex", "sty", "erl", "m" ].map((ext) => [ ext, "%" ]),
    ...[ "ini", "lisp", "el", "clj", "scm", "asm" ].map((ext) => [ ext, ";" ]),
    ...[ "vim" ].map((ext) => [ ext, "\"" ])
])

/*  whether a key token is a printable character, and the plural of a count  */
const isChar = (t: string) => [ ...t ].length === 1 && t >= " "
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/*  the VS Code-style editing engine, operating on a plain string value, a cursor offset,
    and the anchor of the selection  */
export class Code {
    /*  bindings to the outside  */
    emit:   (value: string) => void = () => {}
    clip:   (text: string) => void  = () => {}
    files:  CodeFiles | null        = null
    ops:    TextOps
    height  = 24

    /*  editing state  */
    value:      string
    off         = 0
    anchor:     number | null = null
    message     = ""
    error       = false

    /*  internal state  */
    private seen:        string
    private cmd          = ""
    private lastCmd      = ""
    private recorded     = false
    private undos:       Snap[] = []
    private redos:       Snap[] = []
    private clipboard    = ""
    private clipLine     = false
    private goal:        number | null = null
    private input:       Input | null = null
    private question:    Question | null = null
    private rep:         Replace | null = null
    private searching    = ""
    private lastSearch   = ""

    constructor (value: string, ops: TextOps) {
        this.value = value
        this.seen  = value
        this.ops   = ops
    }

    /*  ==== EXTERNAL INTERFACE ====  */

    /*  take over an externally changed value  */
    sync (value: string) {
        if (value === this.seen)
            return
        this.seen   = value
        if (value === this.value)
            return
        this.value  = value
        this.off    = Math.min(this.off, value.length)
        this.anchor = null
    }

    /*  handle the key tokens of a key press (like [ "x" ], [ "ctrl+s" ], or [ "shift+left" ])  */
    keys (tokens: string[]): boolean {
        for (const t of tokens)
            this.dispatch(t)
        return true
    }

    /*  handle a bracketed paste  */
    paste (text: string) {
        if (this.input !== null) {
            this.input.text += text.replace(/\r?\n/g, " ")
            this.input.change?.(this.input.text)
        }
        else if (this.question === null && this.rep === null) {
            this.recorded = false
            this.type(text)
            this.lastCmd  = "paste"
        }
    }

    /*  take over a text change of the front end  */
    onText (value: string) {
        this.recorded = false
        this.record()
        this.value  = value
        this.off    = Math.min(this.off, value.length)
        this.anchor = null
        this.emit(value)
    }

    /*  take over a cursor change of the front end (a mouse click)  */
    onCursor (cursor: [ number, number ]) {
        if (this.prompt() === null) {
            this.off     = toOffset(this.value, cursor)
            this.lastCmd = ""
        }
    }

    /*  take over a mouse selection  */
    onSelect (sel: [ number, number ] | null): boolean {
        if (this.prompt() !== null)
            return false
        this.lastCmd = ""
        if (!sel || sel[0] === sel[1]) {
            if (this.anchor === null)
                return false
            this.anchor = null
            return true
        }
        this.anchor = sel[0]
        this.off    = sel[1]
        return true
    }

    /*  the selection to be drawn  */
    selection (): [ number, number ] | null {
        if (this.rep !== null)
            return this.rep.match
        return this.range()
    }

    /*  the prompt of the status line (with its input), or null without one  */
    prompt (): string | null {
        if (this.question !== null)
            return this.question.prompt
        if (this.input !== null)
            return this.input.prompt() + this.input.text
        if (this.rep !== null)
            return "Replace? (y)es (n)o (a)ll (esc) "
        return null
    }

    /*  the text being searched resp. replaced, to be highlighted  */
    searched (): string | null {
        if (this.rep !== null)
            return this.rep.from
        return this.searching !== "" ? this.searching : null
    }

    /*  ==== KEY DISPATCHING ====  */

    /*  dispatch a key token by the current input state  */
    private dispatch (t: string) {
        this.recorded = false
        if (this.question !== null) {
            const q = this.question
            this.question = null
            q.take(t)
        }
        else if (this.input !== null)
            this.inputKey(t)
        else if (this.rep !== null)
            this.replaceKey(t)
        else
            this.bufferKey(t)
    }

    /*  handle a key of the buffer  */
    private bufferKey (t: string) {
        this.message = ""
        this.error   = false
        let cmd: Command | undefined = BINDINGS.get(t)
        let select = false
        if (cmd === undefined && t.includes("shift+")) {
            const base = BINDINGS.get(t.replace("shift+", ""))
            if (base !== undefined && base.startsWith("cursor")) {
                cmd    = base
                select = true
            }
        }
        if (cmd === undefined && isChar(t))
            cmd = "type"
        if (cmd === undefined) {
            this.lastCmd = ""
            return
        }
        this.cmd = cmd
        this.exec(cmd, t, select)
        this.cmd     = ""
        this.lastCmd = cmd
    }

    /*  ==== COMMANDS ====  */

    /*  execute a command with its key and whether it extends the selection  */
    private exec (cmd: Command, t: string, select: boolean) {
        const v = this.value
        const o = this.off
        const r = this.range()
        switch (cmd) {
            /*  ---- typing and deleting ----  */
            case "type":
                this.type(t)
                break
            case "newline": {
                const s = r ? r[0] : o
                const indent = /^[ \t]*/.exec(v.slice(lineStart(v, s), s))?.[0] ?? ""
                this.type("\n" + indent)
                break
            }
            case "tab":
                if (r !== null && lineNo(v, r[0]) !== lineNo(v, r[1]))
                    this.indent(true)
                else {
                    const unit = this.indentUnit()
                    const col  = (r ? r[0] : o) - lineStart(v, r ? r[0] : o)
                    this.type(unit === "\t" ? "\t" : " ".repeat(unit.length - col % unit.length))
                }
                break
            case "indentLines": case "outdentLines":
                this.indent(cmd === "indentLines")
                break
            case "deleteLeft": case "deleteRight": case "deleteWordLeft": case "deleteWordRight": {
                if (r !== null) {
                    this.cut(r[0], r[1])
                    break
                }
                const p = cmd === "deleteLeft" ? this.ops.previous(v, o)
                    : cmd === "deleteRight" ? this.ops.next(v, o)
                    : cmd === "deleteWordLeft" ? wordBegin(v, o, isIdent)
                    : wordEnd(v, o, isIdent)
                this.cut(Math.min(o, p), Math.max(o, p))
                break
            }

            /*  ---- the clipboard ----  */
            case "cut": case "copy": {
                const [ s, e ] = r ?? this.lineRange(o)
                const text = r ? v.slice(s, e) : this.lineText(o)
                this.clipboard = text
                this.clipLine  = r === null
                this.clip(text)

                /*  a line cut of the last line removes its preceding newline (like deleteLines)  */
                if (cmd === "cut")
                    this.cut(r === null && e === v.length && s > 0 ? s - 1 : s, e)
                break
            }
            case "paste":
                if (this.clipboard === "")
                    break
                if (this.clipLine && r === null) {
                    const s = lineStart(v, o)
                    this.replace(s, s, this.clipboard)
                    this.off = o + this.clipboard.length
                }
                else
                    this.type(this.clipboard)
                break

            /*  ---- undoing ----  */
            case "undo": case "redo":
                this.undo(cmd === "undo")
                break

            /*  ---- selecting ----  */
            case "selectAll":
                this.anchor = 0
                this.off    = v.length
                break
            case "cancelSelection":
                this.anchor = null
                break
            case "selectLine": {
                if (r === null)
                    this.anchor = lineStart(v, o)
                const e = lineEnd(v, o)
                this.off = e < v.length ? e + 1 : e
                break
            }
            case "selectNextMatch": {
                if (r === null) {
                    let s = o
                    let e = o
                    while (s > 0 && isIdent(v[s - 1]))
                        s--
                    while (e < v.length && isIdent(v[e]))
                        e++
                    if (e > s) {
                        this.anchor = s
                        this.off    = e
                    }
                    break
                }
                const m = findNext(v, v.slice(r[0], r[1]), r[1], false)
                if (m !== null) {
                    this.anchor = m.match[0]
                    this.off    = m.match[1]
                }
                break
            }

            /*  ---- lines ----  */
            case "deleteLines": {
                const [ first, last ] = this.lines()
                const s = lineAt(v, first)
                const e = lineEnd(v, lineAt(v, last))
                if (e < v.length)
                    this.cut(s, e + 1)
                else
                    this.cut(s > 0 ? s - 1 : s, e)
                this.off = lineStart(this.value, Math.min(s, this.value.length))
                break
            }
            case "insertLineAfter": case "insertLineBefore": {
                const s = lineStart(v, o)
                const indent = /^[ \t]*/.exec(v.slice(s, lineEnd(v, o)))?.[0] ?? ""
                this.anchor = null
                if (cmd === "insertLineAfter") {
                    const e = lineEnd(v, o)
                    this.replace(e, e, "\n" + indent)
                    this.off = e + 1 + indent.length
                }
                else {
                    this.replace(s, s, indent + "\n")
                    this.off = s + indent.length
                }
                break
            }
            case "moveLinesUp": case "moveLinesDown": case "copyLinesUp": case "copyLinesDown":
                this.moveLines(cmd)
                break
            case "commentLine":
                this.comment()
                break

            /*  ---- moving ----  */
            case "cursorLeft": case "cursorRight":
                if (r !== null && !select)
                    this.moveTo(cmd === "cursorLeft" ? r[0] : r[1], false)
                else
                    this.moveTo(cmd === "cursorLeft" ? this.ops.previous(v, o) : this.ops.next(v, o), select)
                break
            case "cursorUp": case "cursorDown": case "cursorPageUp": case "cursorPageDown": {
                if (![ "cursorUp", "cursorDown", "cursorPageUp", "cursorPageDown" ].includes(this.lastCmd))
                    this.goal = goalColumn(this.ops, v, o)
                const dir  = cmd === "cursorUp" || cmd === "cursorPageUp" ? -1 : 1
                const rows = cmd.includes("Page") ? Math.max(1, this.height - 2) : 1
                let p = o
                for (let i = 0; i < rows; i++)
                    p = rowMove(this.ops, v, p, dir, this.goal)
                this.moveTo(p, select)
                break
            }
            case "cursorHome": {
                const s = lineStart(v, o)
                let p = s
                while (p < lineEnd(v, o) && isSpace(v[p]))
                    p++
                this.moveTo(o === p ? s : p, select)
                break
            }
            case "cursorEnd":
                this.moveTo(lineEnd(v, o), select)
                break
            case "cursorTop":
                this.moveTo(0, select)
                break
            case "cursorBottom":
                this.moveTo(v.length, select)
                break
            case "cursorWordLeft":
                this.moveTo(wordBegin(v, o, isIdent), select)
                break
            case "cursorWordRight":
                this.moveTo(wordEnd(v, o, isIdent), select)
                break

            /*  ---- finding and replacing ----  */
            case "find":
                this.find()
                break
            case "replace":
                this.replaceStart()
                break
            case "gotoLine":
                this.read(() => "Go to line: ", "", (text) => {
                    const m = /^\s*(\d+)\s*(?::\s*(\d+))?\s*$/.exec(text)
                    if (!m)
                        return
                    const s = lineAt(this.value, Math.max(0, parseInt(m[1], 10) - 1))
                    const c = m[2] !== undefined ? parseInt(m[2], 10) - 1 : 0
                    this.moveTo(s + Math.max(0, Math.min(c, lineEnd(this.value, s) - s)), false)
                })
                break

            /*  ---- files and quitting ----  */
            case "save":
                this.save(() => {})
                break
            case "quit": {
                const f = this.need()
                if (f === null)
                    break
                if (!f.modified()) {
                    f.quit()
                    break
                }
                this.ask("Save changes before closing? (y)es (n)o (esc) ",
                    () => this.save(() => f.quit()), () => f.quit())
                break
            }
        }
    }

    /*  ==== HELPERS ====  */

    /*  the ordered selection, or null without one  */
    private range (): [ number, number ] | null {
        if (this.anchor === null || this.anchor === this.off)
            return null
        return this.anchor < this.off ? [ this.anchor, this.off ] : [ this.off, this.anchor ]
    }

    /*  move the cursor, extending resp. dropping the selection  */
    private moveTo (p: number, select: boolean) {
        if (select && this.anchor === null)
            this.anchor = this.off
        else if (!select)
            this.anchor = null
        this.off = p
    }

    /*  the range of the line of an offset with its newline, and its text with a newline  */
    private lineRange (o: number): [ number, number ] {
        const e = lineEnd(this.value, o)
        return [ lineStart(this.value, o), e < this.value.length ? e + 1 : e ]
    }
    private lineText (o: number) {
        return this.value.slice(lineStart(this.value, o), lineEnd(this.value, o)) + "\n"
    }

    /*  the first and last line of the selection resp. of the cursor
        (a selection ending at a line start excludes that line)  */
    private lines (): [ number, number ] {
        const v = this.value
        const [ s, e ] = this.range() ?? [ this.off, this.off ]
        const last = e > s && e === lineStart(v, e) ? lineNo(v, e) - 1 : lineNo(v, e)
        return [ lineNo(v, s), last ]
    }

    /*  the unit of indentation: a tab if more lines are indented by tabs than by spaces, else 4 spaces  */
    private indentUnit () {
        const tabs   = (this.value.match(/^\t/gm) ?? []).length
        const spaces = (this.value.match(/^ {2}/gm) ?? []).length
        return tabs > spaces ? "\t" : "    "
    }

    /*  type a text, replacing the selection  */
    private type (text: string) {
        const r = this.range()
        const [ s, e ] = r ?? [ this.off, this.off ]
        this.replace(s, e, text)
        this.off    = s + text.length
        this.anchor = null
    }

    /*  delete a range of the text  */
    private cut (s: number, e: number) {
        this.replace(s, e, "")
        this.off    = s
        this.anchor = null
    }

    /*  replace a range of the text, keeping the selection on the surrounding text  */
    private replace (s: number, e: number, text: string) {
        if (s === e && text === "")
            return
        this.record()
        const d = text.length - (e - s)
        const adjust = (p: number) => p > e || (p === e && e > s) ? p + d : p > s ? s : p
        this.value = this.value.slice(0, s) + text + this.value.slice(e)
        if (this.anchor !== null)
            this.anchor = adjust(this.anchor)
        this.emit(this.value)
    }

    /*  replace lines from bottom to top, keeping the cursor and the selection on their characters  */
    private eachLine (first: number, last: number, change: (line: string) => string) {
        for (let l = last; l >= first; l--) {
            const s    = lineAt(this.value, l)
            const e    = lineEnd(this.value, s)
            const line = this.value.slice(s, e)
            const text = change(line)
            if (text === line)
                continue
            const d = text.length - line.length
            const adjust = (p: number) => p <= s ? p : p >= e ? p + d : Math.max(s, p + d)
            const off    = adjust(this.off)
            const anchor = this.anchor !== null ? adjust(this.anchor) : null
            this.replace(s, e, text)
            this.off    = off
            this.anchor = anchor
        }
    }

    /*  indent resp. outdent the lines of the selection resp. of the cursor  */
    private indent (indent: boolean) {
        const [ first, last ] = this.lines()
        const unit = this.indentUnit()
        const lead = new RegExp(`^(\\t| {1,${unit.length === 1 ? 4 : unit.length}})`)
        this.eachLine(first, last, (line) =>
            indent ? (line === "" ? line : unit + line) : line.replace(lead, ""))
    }

    /*  toggle the line comments of the lines of the selection resp. of the cursor  */
    private comment () {
        const name   = this.files?.name() ?? ""
        const prefix = COMMENTS[/\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? ""] ?? "#"
        const [ first, last ] = this.lines()
        const lines: string[] = []
        for (let l = first; l <= last; l++)
            lines.push(this.value.slice(lineAt(this.value, l), lineEnd(this.value, lineAt(this.value, l))))
        const used = lines.filter((line) => !/^\s*$/.test(line))
        if (used.length === 0)
            return
        const commented = used.every((line) => line.trimStart().startsWith(prefix))
        const column    = Math.min(...used.map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0))
        const re        = new RegExp(`^([ \\t]*)${escapeRegExp(prefix)} ?`)
        this.eachLine(first, last, (line) => /^\s*$/.test(line) ? line
            : commented ? line.replace(re, "$1")
            : line.slice(0, column) + prefix + " " + line.slice(column))
    }

    /*  move resp. copy the lines of the selection resp. of the cursor up or down  */
    private moveLines (cmd: Command) {
        const v = this.value
        const [ first, last ] = this.lines()
        const bs    = lineAt(v, first)
        const be    = lineEnd(v, lineAt(v, last))
        const block = v.slice(bs, be)
        const shift = (d: number) => {
            this.off += d
            if (this.anchor !== null)
                this.anchor += d
        }
        const anchor = this.anchor
        if (cmd === "moveLinesUp" && first > 0) {
            const as    = lineAt(v, first - 1)
            const above = v.slice(as, bs - 1)
            this.replace(as, be, block + "\n" + above)
            this.anchor = anchor
            shift(-(above.length + 1))
        }
        else if (cmd === "moveLinesDown" && be < v.length) {
            const ne    = lineEnd(v, be + 1)
            const below = v.slice(be + 1, ne)
            this.replace(bs, ne, below + "\n" + block)
            this.anchor = anchor
            shift(below.length + 1)
        }
        else if (cmd === "copyLinesUp") {
            this.replace(bs, bs, block + "\n")
            this.anchor = anchor
        }
        else if (cmd === "copyLinesDown") {
            this.replace(be, be, "\n" + block)
            this.anchor = anchor
            shift(block.length + 1)
        }
    }

    /*  record the text for undoing, once per key and amalgamating typed characters  */
    private record () {
        if (this.recorded)
            return
        this.recorded = true
        this.redos    = []
        if (this.cmd === "type" && this.lastCmd === "type")
            return
        this.undos.push({ value: this.value, off: this.off, anchor: this.anchor })
        if (this.undos.length > 2000)
            this.undos.shift()
    }

    /*  undo resp. redo a change  */
    private undo (undo: boolean) {
        const from = undo ? this.undos : this.redos
        const to   = undo ? this.redos : this.undos
        const snap = from.pop()
        if (snap === undefined)
            return
        to.push({ value: this.value, off: this.off, anchor: this.anchor })
        this.value  = snap.value
        this.off    = Math.min(snap.off, snap.value.length)
        this.anchor = snap.anchor !== null ? Math.min(snap.anchor, snap.value.length) : null
        this.emit(this.value)
    }

    /*  ==== FINDING AND REPLACING ====  */

    /*  the initial text of finding: the single-line selection, else the last searched text  */
    private findInit () {
        const r = this.range()
        const sel = r ? this.value.slice(r[0], r[1]) : ""
        return sel !== "" && !sel.includes("\n") ? sel : this.lastSearch
    }

    /*  the number of the current match and the number of all matches  */
    private findCount (text: string) {
        const all = [ ...this.value.matchAll(literalRegExp(text, true)) ]
        if (all.length === 0)
            return "No results"
        const r = this.range()
        const i = r ? all.findIndex((m) => m.index === r[0]) : -1
        return `${i >= 0 ? i + 1 : "?"} of ${all.length}`
    }

    /*  find a text incrementally, with Enter resp. Down for the next match, Up for the previous one,
        and Escape closing the find  */
    private find () {
        const origin = this.range()?.[0] ?? this.off
        const select = (m: { match: [ number, number ] } | null) => {
            if (m !== null) {
                this.anchor = m.match[0]
                this.off    = m.match[1]
            }
        }
        const init = this.findInit()
        this.searching = init
        this.read(() => this.searching !== "" ? `Find (${this.findCount(this.searching)}): ` : "Find: ", init,
            () => {}, {
                change: (text) => {
                    this.searching = text
                    if (text !== "")
                        select(findNext(this.value, text, origin, true))
                },
                key: (t) => {
                    if (this.searching === "" || ![ "enter", "down", "up", "shift+enter" ].includes(t))
                        return false
                    const r = this.range() ?? [ this.off, this.off ]
                    select(t === "up" || t === "shift+enter"
                        ? findPrevious(this.value, this.searching, r[0], true)
                        : findNext(this.value, this.searching, r[1], true))
                    return true
                },
                close: () => {
                    if (this.searching !== "")
                        this.lastSearch = this.searching
                    this.searching = ""
                }
            })
        if (init !== "")
            select(findNext(this.value, init, origin, true))
    }

    /*  replace a text, read with its replacement, match by match from the cursor, wrapping around up to it  */
    private replaceStart () {
        this.read(() => "Find: ", this.findInit(), (from) => {
            if (from === "")
                return
            this.lastSearch = from
            this.read(() => `Replace ${from} with: `, "", (to) => {
                const start = this.range()?.[0] ?? this.off
                this.anchor = null
                this.rep = { from, to, pos: start, stop: start, wrapped: false, match: [ start, start ], count: 0 }
                this.replaceNext()
            })
        })
    }

    /*  find the next match to replace, or end the replacing  */
    private replaceNext () {
        const q = this.rep
        if (q === null)
            return
        const find = (from: number) => {
            const re = literalRegExp(q.from, true)
            re.lastIndex = from
            const m = re.exec(this.value)
            return m === null || (q.wrapped && m.index + m[0].length > q.stop) ? null : m
        }
        let m = find(q.pos)
        if (m === null && !q.wrapped) {
            q.wrapped = true
            m = find(0)
        }
        if (m === null) {
            this.rep = null
            this.say(`Replaced ${plural(q.count, "occurrence")}`)
            return
        }
        q.match  = [ m.index, m.index + m[0].length ]
        this.off = q.match[1]
    }

    /*  handle a key of the replace question  */
    private replaceKey (t: string) {
        const q = this.rep
        if (q === null)
            return
        const one = () => {
            const [ s, e ] = q.match
            this.replace(s, e, q.to)
            q.pos = s + q.to.length
            if (q.wrapped)
                q.stop += q.to.length - (e - s)
            q.count++
            this.off = q.pos
        }
        if (t === "y" || t === "enter") {
            one()
            this.replaceNext()
        }
        else if (t === "n") {
            q.pos = q.match[1]
            this.replaceNext()
        }
        else if (t === "a") {
            while (this.rep !== null) {
                one()
                this.replaceNext()
            }
        }
        else if (t === "escape") {
            this.rep = null
            this.say(`Replaced ${plural(q.count, "occurrence")}`)
        }
    }

    /*  ==== PROMPTS ====  */

    /*  read a text on the status line  */
    private read (prompt: () => string, init: string, done: (text: string) => void,
        hooks: Pick<Input, "change" | "key" | "close"> = {}) {
        this.input = { prompt, text: init, done, ...hooks }
    }

    /*  ask a yes/no question (Escape cancels)  */
    private ask (question: string, yes: () => void, no: () => void) {
        this.question = { prompt: question, take: (t) => {
            if (t === "y" || t === "Y")
                yes()
            else if (t === "n" || t === "N")
                no()
            else if (t !== "escape" && t !== "ctrl+c")
                this.ask(question, yes, no)
        } }
    }

    /*  handle a key of the text input  */
    private inputKey (t: string) {
        const p = this.input
        if (p === null)
            return
        if (p.key?.(t))
            return
        if (isChar(t)) {
            p.text += t
            p.change?.(p.text)
        }
        else if (t === "backspace") {
            p.text = p.text.slice(0, this.ops.previous(p.text, p.text.length))
            p.change?.(p.text)
        }
        else if (t === "escape" || t === "ctrl+c") {
            this.input = null
            p.close?.()
        }
        else if (t === "enter") {
            this.input = null
            p.close?.()
            p.done(p.text)
        }
    }

    /*  ==== FILES ====  */

    /*  the file operations, or an error without them  */
    private need (): CodeFiles | null {
        if (this.files === null)
            this.fail("No file operations available")
        return this.files
    }

    /*  save the text (asking for a file name without one), and continue after a successful save  */
    private save (then: () => void) {
        const f = this.need()
        if (f === null)
            return
        const done = (res: CodeOutcome) => {
            if (res.error)
                this.fail(res.message)
            else {
                this.say(res.message)
                then()
            }
        }
        if (f.name() !== "") {
            done(f.write("", false, false))
            return
        }
        this.read(() => "Save as: ", "", (file) => {
            if (file === "")
                return
            const res = f.write(file, false, true)
            if (res.exists)
                this.ask(`File ${file} exists. Overwrite? (y)es (n)o `, () => done(f.write(file, true, true)), () => {})
            else
                done(res)
        })
    }

    /*  ==== MESSAGES ====  */

    /*  show an informational message  */
    protected say (text: string) {
        this.message = text
        this.error   = false
    }

    /*  show an error message  */
    protected fail (text: string) {
        this.message = text
        this.error   = true
    }
}


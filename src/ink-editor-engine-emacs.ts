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

/*  Emacs editing engine, operating on a plain string value and key tokens
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { lineStart, lineEnd, lineNo, lineAt, toCursor, toOffset,
    isSpace, isBlank, wordEnd, wordBegin, paragraphEnd, paragraphBegin,
    literalRegExp, goalColumn, rowMove, fillParagraph } from "./ink-editor-text.js"
import type { TextOps }                                  from "./ink-editor-text.js"

/*  the outcome of a file operation: a message, whether it is an error,
    and whether forcing it would overwrite an existing other file  */
export type EmacsOutcome = { message: string, error: boolean, exists?: boolean }

/*  the file operations of the outside, used by the file commands  */
export interface EmacsFiles {
    /*  the name of the visited file ("" for none), and whether the text is modified  */
    name     (): string
    modified (): boolean

    /*  write the text to a file ("" for the visited one), overwriting another existing file
        only with "force", and with "rename" making the written file the visited one  */
    write    (file: string, force: boolean, rename: boolean): EmacsOutcome

    /*  reload the text of the visited file, and quit the editor  */
    reload   (): EmacsOutcome
    quit     (failed?: boolean): void
}

/*  an undo snapshot, a pending prefix argument, a minibuffer input, and a single key input  */
type Snap   = { value: string, off: number }
type Prefix = { n: number, digits: string, neg: boolean, closed: boolean }
type Mini   = { kind: string, prompt: string, text: string, done: (text: string) => void, names?: string[], hist: number }
type Reader = { prompt: string, take: (token: string) => void }

/*  an incremental search, with the steps taken back by DEL  */
type Step    = { forward: boolean, text: string, failing: boolean, wrapped: boolean, match: [ number, number ] | null, off: number }
type Isearch = Step & { origin: number, stack: Step[] }

/*  a query replace  */
type Query = { from: string, to: string, pos: number, limit: number, match: [ number, number ], count: number }

/*  the key bindings, from key sequences to command names  */
const BINDINGS = new Map<string, string>(Object.entries({
    /*  motion  */
    "C-f":          "forward-char",
    "<right>":      "forward-char",
    "C-b":          "backward-char",
    "<left>":       "backward-char",
    "C-n":          "next-line",
    "<down>":       "next-line",
    "C-p":          "previous-line",
    "<up>":         "previous-line",
    "C-a":          "move-beginning-of-line",
    "<home>":       "move-beginning-of-line",
    "C-e":          "move-end-of-line",
    "<end>":        "move-end-of-line",
    "M-f":          "forward-word",
    "C-<right>":    "forward-word",
    "M-<right>":    "forward-word",
    "M-b":          "backward-word",
    "C-<left>":     "backward-word",
    "M-<left>":     "backward-word",
    "M-}":          "forward-paragraph",
    "C-<down>":     "forward-paragraph",
    "M-{":          "backward-paragraph",
    "C-<up>":       "backward-paragraph",
    "M-m":          "back-to-indentation",
    "M-<":          "beginning-of-buffer",
    "C-<home>":     "beginning-of-buffer",
    "M->":          "end-of-buffer",
    "C-<end>":      "end-of-buffer",
    "C-v":          "scroll-up-command",
    "<next>":       "scroll-up-command",
    "M-v":          "scroll-down-command",
    "<prior>":      "scroll-down-command",
    "C-l":          "recenter-top-bottom",
    "M-g g":        "goto-line",
    "M-g M-g":      "goto-line",
    "M-g c":        "goto-char",

    /*  inserting, deleting, and changing  */
    "RET":          "newline",
    "C-j":          "newline",
    "C-o":          "open-line",
    "TAB":          "indent-for-tab-command",
    "M-i":          "tab-to-tab-stop",
    "C-q":          "quoted-insert",
    "C-d":          "delete-char",
    "<deletechar>": "delete-forward-char",
    "DEL":          "delete-backward-char",
    "M-\\":         "delete-horizontal-space",
    "M-SPC":        "just-one-space",
    "M-^":          "delete-indentation",
    "C-x C-o":      "delete-blank-lines",
    "C-t":          "transpose-chars",
    "M-t":          "transpose-words",
    "C-x C-t":      "transpose-lines",
    "M-u":          "upcase-word",
    "M-l":          "downcase-word",
    "M-c":          "capitalize-word",
    "C-x C-u":      "upcase-region",
    "C-x C-l":      "downcase-region",
    "M-q":          "fill-paragraph",

    /*  killing and yanking  */
    "C-k":          "kill-line",
    "M-d":          "kill-word",
    "M-DEL":        "backward-kill-word",
    "C-DEL":        "backward-kill-word",
    "C-w":          "kill-region",
    "M-w":          "kill-ring-save",
    "C-y":          "yank",
    "M-y":          "yank-pop",
    "M-z":          "zap-to-char",

    /*  the mark and the region  */
    "C-SPC":        "set-mark-command",
    "C-@":          "set-mark-command",
    "C-x C-x":      "exchange-point-and-mark",
    "C-x h":        "mark-whole-buffer",
    "M-h":          "mark-paragraph",
    "M-@":          "mark-word",

    /*  undoing, quitting, searching, replacing, and commands  */
    "C-/":          "undo",
    "C-_":          "undo",
    "C-x u":        "undo",
    "C-g":          "keyboard-quit",
    "C-s":          "isearch-forward",
    "C-r":          "isearch-backward",
    "M-%":          "query-replace",
    "M-x":          "execute-extended-command",

    /*  files and quitting  */
    "C-x C-s":      "save-buffer",
    "C-x C-w":      "write-file",
    "C-x s":        "save-some-buffers",
    "C-x C-f":      "find-file",
    "C-x C-c":      "save-buffers-kill-terminal",
    "C-z":          "suspend-frame",
    "C-x C-z":      "suspend-frame",

    /*  information  */
    "C-x =":        "what-cursor-position",
    "M-=":          "count-words-region",

    /*  keyboard macros  */
    "C-x (":        "kmacro-start-macro",
    "C-x )":        "kmacro-end-macro",
    "C-x e":        "kmacro-end-and-call-macro"
}))

/*  the prefix keys of the key bindings  */
const PREFIXES = new Set([ ...BINDINGS.keys() ].flatMap((seq) => {
    const keys = seq.split(" ")
    return keys.slice(0, -1).map((_, i) => keys.slice(0, i + 1).join(" "))
}))

/*  the commands of "M-x"  */
const COMMANDS = [ ...new Set([ ...BINDINGS.values(),
    "replace-string", "replace-regexp", "revert-buffer", "kill-emacs", "count-words",
    "what-line", "delete-trailing-whitespace", "keyboard-escape-quit"
]) ].sort()

/*  the commands whose kills are appended to by a directly following kill  */
const KILLS = new Set([ "kill-line", "kill-word", "backward-kill-word", "kill-region", "zap-to-char" ])

/*  the column of filling paragraphs  */
const FILL_COLUMN = 70

/*  the limit of numeric arguments, against runaway repetitions  */
const MAX_ARG = 1000000

/*  whether a key token is a printable character  */
const isChar = (t: string) => [ ...t ].length === 1 && t >= " "

/*  the longest common prefix of strings  */
const commonPrefix = (list: string[]) =>
    list.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i) })

/*  a count with its word, in plural form unless the count is one  */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/*  the Emacs editing engine, operating on a plain string value and a point offset  */
export class Emacs {
    /*  bindings to the outside  */
    emit:   (value: string) => void = () => {}
    clip:   (text: string) => void  = () => {}
    files:  EmacsFiles | null       = null
    ops:    TextOps
    height  = 24

    /*  editing state  */
    value:      string
    off         = 0
    mark:       number | null = null
    active      = false
    message     = ""
    error       = false

    /*  internal state  */
    private seen:        string
    private pend:        string[] = []
    private prefix:      Prefix | null = null
    private bare         = false
    private esc          = false
    private cmd          = ""
    private lastCmd      = ""
    private recorded     = false
    private amalgam      = 0
    private undos:       Snap[] = []
    private undoPtr      = 0
    private kills:       string[] = []
    private yankRange:   [ number, number ] = [ 0, 0 ]
    private yankIdx      = 0
    private markRing:    number[] = []
    private goal:        number | null = null
    private mini:        Mini | null = null
    private reader:      Reader | null = null
    private is:          Isearch | null = null
    private qr:          Query | null = null
    private lastSearch   = ""
    private lastReplace: [ string, string ] | null = null
    private history      = new Map<string, string[]>()
    private macroRec:    string[] | null = null
    private macroStart   = 0
    private macro:       string[] = []
    private depth        = 0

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
        this.seen = value
        if (value === this.value)
            return
        this.value = value
        this.off   = Math.min(this.off, value.length)
        if (this.mark !== null)
            this.mark = Math.min(this.mark, value.length)
    }

    /*  handle the key tokens of a key press (like [ "x" ], [ "C-x" ], [ "M-f" ], or [ "<up>" ])  */
    keys (tokens: string[]): boolean {
        for (const t of tokens) {
            if (this.macroRec !== null)
                this.macroRec.push(t)
            this.dispatch(t)
        }
        return true
    }

    /*  handle a bracketed paste  */
    paste (text: string) {
        if (this.mini !== null)
            this.mini.text += text.replace(/\r?\n/g, " ")
        else if (this.is !== null)
            for (const c of text.replace(/\r?\n/g, " "))
                this.isearchKey(c)
        else if (this.reader === null && this.qr === null) {
            this.recorded = false
            this.insert(text)
            this.active  = false
            this.lastCmd = ""
        }
    }

    /*  take over a text change of the front end  */
    onText (value: string) {
        this.recorded = false
        this.record()
        this.value = value
        this.off   = Math.min(this.off, value.length)
        if (this.mark !== null)
            this.mark = Math.min(this.mark, value.length)
        this.emit(value)
    }

    /*  take over a cursor change of the front end (a mouse click)  */
    onCursor (cursor: [ number, number ]) {
        if (this.prompt() === null) {
            this.off     = toOffset(this.value, cursor)
            this.lastCmd = ""
        }
    }

    /*  take over a mouse selection as the active region  */
    onSelect (sel: [ number, number ] | null): boolean {
        if (this.prompt() !== null)
            return false
        if (!sel || sel[0] === sel[1]) {
            if (!this.active)
                return false
            this.active = false
            return true
        }
        this.mark    = sel[0]
        this.off     = sel[1]
        this.active  = true
        this.lastCmd = ""
        return true
    }

    /*  the region to be drawn: the current search or replace match, or the active region  */
    selection (): [ number, number ] | null {
        if (this.is !== null)
            return this.is.match
        if (this.qr !== null)
            return this.qr.match
        if (this.active && this.mark !== null && this.mark !== this.off)
            return this.mark < this.off ? [ this.mark, this.off ] : [ this.off, this.mark ]
        return null
    }

    /*  the prompt of the minibuffer (with its input), or null without one  */
    prompt (): string | null {
        if (this.reader !== null)
            return this.reader.prompt
        if (this.mini !== null)
            return this.mini.prompt + this.mini.text
        if (this.is !== null) {
            const s = this.is
            const what = [ s.failing ? "failing" : "", s.wrapped ? "wrapped" : "", "I-search" ]
                .filter((w) => w !== "").join(" ")
            return `${what[0].toUpperCase()}${what.slice(1)}${s.forward ? "" : " backward"}: ${s.text}`
        }
        if (this.qr !== null)
            return `Query replacing ${this.qr.from} with ${this.qr.to}: (y, n, !, ., q) `
        return null
    }

    /*  the echo of the pending keys (like "C-x-"), or ""  */
    echo (): string {
        const keys: string[] = []
        if (this.prefix !== null)
            keys.push([ "C-u", this.prefix.neg ? "-" : "", this.prefix.digits ].filter((k) => k !== "").join(" "))
        if (this.esc)
            keys.push("ESC")
        keys.push(...this.pend)
        return keys.length > 0 ? keys.join(" ") + "-" : ""
    }

    /*  the text being searched resp. replaced, to be highlighted  */
    searched (): string | null {
        if (this.is !== null && this.is.text !== "")
            return this.is.text
        if (this.qr !== null)
            return this.qr.from
        return null
    }

    /*  whether a keyboard macro is being defined  */
    defining () {
        return this.macroRec !== null
    }

    /*  ==== KEY DISPATCHING ====  */

    /*  dispatch a key token by the current input state  */
    private dispatch (token: string) {
        /*  an ESC turns the next key into a Meta key, and a second one quits  */
        let t = token
        if (this.esc) {
            this.esc = false
            if (t === "ESC")
                t = "C-g"
            else if (t.startsWith("C-"))
                t = "C-M-" + t.slice(2)
            else
                t = "M-" + (t === " " ? "SPC" : t)
        }
        else if (t === "ESC") {
            this.esc = true
            return
        }
        this.recorded = false
        if (this.reader !== null) {
            const r = this.reader
            this.reader = null
            r.take(t)
        }
        else if (this.mini !== null)
            this.miniKey(t)
        else if (this.is !== null)
            this.isearchKey(t)
        else if (this.qr !== null)
            this.queryKey(t)
        else
            this.bufferKey(t)
    }

    /*  handle a key of the buffer: prefix arguments, prefix keys, and commands  */
    private bufferKey (t: string) {
        this.message = ""
        this.error   = false
        if (this.pend.length === 0 && this.prefix === null && this.macroRec !== null)
            this.macroStart = this.macroRec.length - 1
        if (this.pend.length === 0 && this.argument(t))
            return
        const seq = [ ...this.pend, t ].join(" ")
        if (PREFIXES.has(seq)) {
            this.pend.push(t)
            return
        }
        this.pend = []
        let cmd = BINDINGS.get(seq)
        if (seq === "e" && this.lastCmd === "kmacro-end-and-call-macro" && this.macro.length > 0)
            cmd = "kmacro-end-and-call-macro"
        else if (cmd === undefined && isChar(seq))
            cmd = "self-insert-command"
        const p = this.prefix
        this.prefix = null
        if (cmd === undefined) {
            this.fail(`${seq} is undefined`)
            this.lastCmd = ""
            return
        }
        const arg = p === null ? 1 : p.digits !== "" ? parseInt(p.digits, 10) * (p.neg ? -1 : 1) : p.neg ? -1 : p.n
        const n   = Math.max(-MAX_ARG, Math.min(MAX_ARG, arg))
        this.bare = p !== null && p.digits === "" && !p.neg
        this.run(cmd, n, p !== null, t)
    }

    /*  handle the keys of the prefix argument ("C-u", "C-u 5", "M-5", "M--")  */
    private argument (t: string): boolean {
        const p = this.prefix
        if (t === "C-u") {
            if (p === null)
                this.prefix = { n: 4, digits: "", neg: false, closed: false }
            else if (p.digits === "" && !p.neg && !p.closed)
                p.n *= 4
            else
                p.closed = true
            return true
        }
        const m = /^M-([0-9-])$/.exec(t)
        if (m) {
            const q = this.prefix ?? (this.prefix = { n: 1, digits: "", neg: false, closed: false })
            if (m[1] === "-")
                q.neg = !q.neg
            else
                q.digits += m[1]
            return true
        }
        if (p !== null && !p.closed && /^[0-9]$/.test(t)) {
            p.digits += t
            return true
        }
        if (p !== null && !p.closed && t === "-" && p.digits === "" && !p.neg) {
            p.neg = true
            return true
        }
        return false
    }

    /*  run a command (deactivating the mark on a text change, like in transient mark mode)  */
    private run (cmd: string, n: number, raw: boolean, t: string) {
        const value = this.value
        this.cmd = cmd
        this.exec(cmd, n, raw, t)
        this.cmd = ""
        if (this.value !== value)
            this.active = false
        this.lastCmd = cmd
    }

    /*  ==== COMMANDS ====  */

    /*  execute a command with its numeric argument, whether the argument was given, and its key  */
    private exec (cmd: string, n: number, raw: boolean, t: string) {
        const v = this.value
        const o = this.off
        switch (cmd) {
            /*  ---- motion ----  */
            case "forward-char": case "backward-char": {
                const k = cmd === "forward-char" ? n : -n
                const p = this.chars(o, k)
                if (p === o && k !== 0)
                    this.fail(k > 0 ? "End of buffer" : "Beginning of buffer")
                this.off = p
                break
            }
            case "next-line":
                this.vertical(n)
                break
            case "previous-line":
                this.vertical(-n)
                break
            case "move-beginning-of-line": case "move-end-of-line": {
                const p = n === 1 ? o : lineAt(v, Math.max(0, lineNo(v, o) + n - 1))
                this.off = cmd === "move-beginning-of-line" ? lineStart(v, p) : lineEnd(v, p)
                break
            }
            case "forward-word": case "backward-word":
                this.off = this.words(o, cmd === "forward-word" ? n : -n)
                break
            case "forward-paragraph": case "backward-paragraph": {
                let p = o
                for (let i = 0; i < Math.abs(n); i++)
                    p = (cmd === "forward-paragraph") === (n > 0) ? paragraphEnd(v, p) : paragraphBegin(v, p)
                this.off = p
                break
            }
            case "back-to-indentation": {
                let p = lineStart(v, o)
                while (p < lineEnd(v, o) && isSpace(v[p]))
                    p++
                this.off = p
                break
            }
            case "beginning-of-buffer": case "end-of-buffer":
                if (!this.active) {
                    this.pushMark(o, false)
                    this.say("Mark set")
                }
                this.off = cmd === "beginning-of-buffer" ? 0 : v.length
                break
            case "scroll-up-command": case "scroll-down-command": {
                const rows = raw ? n : Math.max(1, this.height - 2)
                this.vertical(cmd === "scroll-up-command" ? rows : -rows)
                break
            }
            case "recenter-top-bottom":
                break
            case "goto-line":
                if (raw)
                    this.gotoLine(n)
                else
                    this.ask("goto-line", "Goto line: ", "", (text) => {
                        const l = parseInt(text, 10)
                        if (!Number.isNaN(l))
                            this.gotoLine(l)
                    })
                break
            case "goto-char":
                this.ask("goto-char", "Goto char: ", "", (text) => {
                    const c = parseInt(text, 10)
                    if (!Number.isNaN(c)) {
                        this.pushMark(this.off, false)
                        this.off = Math.max(0, Math.min(c - 1, this.value.length))
                    }
                })
                break

            /*  ---- inserting ----  */
            case "self-insert-command":
                this.insert(t.repeat(Math.max(0, n)))
                break
            case "newline":
                this.insert("\n".repeat(Math.max(0, n)))
                break
            case "open-line":
                this.insert("\n".repeat(Math.max(0, n)))
                this.off = o
                break
            case "indent-for-tab-command": case "tab-to-tab-stop":
                this.insert("\t".repeat(Math.max(0, n)))
                break
            case "quoted-insert":
                this.reader = { prompt: "C-q-", take: (k) => {
                    const text = isChar(k) ? k : k === "TAB" ? "\t" : k === "C-j" || k === "RET" ? "\n" : ""
                    this.insert(text.repeat(Math.max(0, n)))
                } }
                break

            /*  ---- deleting ----  */
            case "delete-char": case "delete-forward-char": {
                if (cmd === "delete-forward-char" && this.deleteRegion())
                    break
                const p = this.chars(o, n)
                if (p === o) {
                    this.fail(n >= 0 ? "End of buffer" : "Beginning of buffer")
                    break
                }
                if (raw)
                    this.kill(Math.min(o, p), Math.max(o, p), p < o)
                else {
                    this.replace(Math.min(o, p), Math.max(o, p), "")
                    this.off = Math.min(o, p)
                }
                break
            }
            case "delete-backward-char": {
                if (this.deleteRegion())
                    break
                const p = this.chars(o, -n)
                if (p === o) {
                    this.fail(n < 0 ? "End of buffer" : "Beginning of buffer")
                    break
                }
                if (raw)
                    this.kill(Math.min(o, p), Math.max(o, p), p < o)
                else {
                    this.replace(Math.min(o, p), Math.max(o, p), "")
                    this.off = Math.min(o, p)
                }
                break
            }
            case "delete-horizontal-space": case "just-one-space": {
                let s = o
                let e = o
                while (s > lineStart(v, o) && isSpace(v[s - 1]))
                    s--
                while (!(raw && cmd === "delete-horizontal-space") && e < lineEnd(v, o) && isSpace(v[e]))
                    e++
                const text = cmd === "just-one-space" ? " ".repeat(Math.max(0, n)) : ""
                this.replace(s, e, text)
                this.off = s + text.length
                break
            }
            case "delete-indentation": {
                const cs = raw ? (lineEnd(v, o) < v.length ? lineEnd(v, o) + 1 : -1) : lineStart(v, o)
                if (cs <= 0)
                    break
                let s = cs - 1
                while (s > lineStart(v, cs - 1) && isSpace(v[s - 1]))
                    s--
                let e = cs
                while (e < lineEnd(v, cs) && isSpace(v[e]))
                    e++
                const join = s === lineStart(v, cs - 1) || e === lineEnd(v, cs) || v[e] === ")" || v[s - 1] === "(" ? "" : " "
                this.replace(s, e, join)
                this.off = s
                break
            }
            case "delete-blank-lines": {
                const l    = lineNo(v, o)
                const last = lineNo(v, v.length)
                const blank = (i: number) => isBlank(v, lineAt(v, i))
                if (blank(l)) {
                    let a = l
                    let b = l
                    while (a > 0 && blank(a - 1))
                        a--
                    while (b < last && blank(b + 1))
                        b++
                    if (a === b) {
                        let s = lineAt(v, a)
                        const e = b < last ? lineAt(v, b + 1) : v.length
                        if (e === v.length && s > 0)
                            s--
                        this.replace(s, e, "")
                        this.off = Math.min(s, this.value.length)
                    }
                    else {
                        this.replace(lineAt(v, a), lineEnd(v, lineAt(v, b)), "")
                        this.off = lineAt(this.value, a)
                    }
                }
                else {
                    let b = l + 1
                    while (b <= last && blank(b))
                        b++
                    if (b > l + 1)
                        this.replace(lineEnd(v, o), lineEnd(v, lineAt(v, b - 1)), "")
                }
                break
            }

            /*  ---- changing ----  */
            case "transpose-chars": {
                let p = o
                for (let i = 0; i < Math.max(1, n); i++) {
                    const w = this.value
                    if (p === lineEnd(w, p) && p > lineStart(w, p))
                        p = this.ops.previous(w, p)
                    const a = this.ops.previous(w, p)
                    const b = this.ops.next(w, p)
                    if (a === p || b === p) {
                        this.fail(a === p ? "Beginning of buffer" : "End of buffer")
                        break
                    }
                    this.replace(a, b, w.slice(p, b) + w.slice(a, p))
                    p = b
                }
                this.off = p
                break
            }
            case "transpose-words": {
                const s1 = wordBegin(v, o)
                const e1 = wordEnd(v, s1)
                const e2 = wordEnd(v, e1)
                const s2 = wordBegin(v, e2)
                if (s1 >= s2 || e1 > s2 || s2 >= e2) {
                    this.fail("Don't have two things to transpose")
                    break
                }
                this.replace(s1, e2, v.slice(s2, e2) + v.slice(e1, s2) + v.slice(s1, e1))
                this.off = e2
                break
            }
            case "transpose-lines": {
                const cs = lineStart(v, o)
                if (cs === 0) {
                    this.fail("Don't have two things to transpose")
                    break
                }
                const ps = lineStart(v, cs - 1)
                const ce = lineEnd(v, cs)
                this.replace(ps, ce, v.slice(cs, ce) + "\n" + v.slice(ps, cs - 1))
                this.off = ce < v.length ? ce + 1 : ce
                break
            }
            case "upcase-word": case "downcase-word": case "capitalize-word": {
                const s = n >= 0 ? o : this.words(o, n)
                const e = n >= 0 ? this.words(o, n) : o
                const text = this.convert(cmd, v.slice(s, e))
                this.replace(s, e, text)
                if (n >= 0)
                    this.off = s + text.length
                break
            }
            case "upcase-region": case "downcase-region": {
                const r = this.region()
                if (r === null)
                    break
                this.replace(r[0], r[1], this.convert(cmd, v.slice(r[0], r[1])))
                break
            }
            case "fill-paragraph":
                this.fill()
                break

            /*  ---- killing and yanking ----  */
            case "kill-line": {
                if (raw && n <= 0) {
                    let p = lineStart(v, o)
                    for (let i = 0; i < -n; i++)
                        p = p > 0 ? lineStart(v, p - 1) : 0
                    this.kill(p, o, true)
                    break
                }
                let e = lineEnd(v, o)
                if (raw) {
                    e = o
                    for (let i = 0; i < n; i++)
                        e = lineEnd(v, e) < v.length ? lineEnd(v, e) + 1 : v.length
                }
                else if (/^[ \t]*$/.test(v.slice(o, e)) && e < v.length)
                    e++
                if (e === o) {
                    this.fail("End of buffer")
                    break
                }
                this.kill(o, e, false)
                break
            }
            case "kill-word":
                if (n >= 0)
                    this.kill(o, this.words(o, n), false)
                else
                    this.kill(this.words(o, n), o, true)
                break
            case "backward-kill-word":
                if (n >= 0)
                    this.kill(this.words(o, -n), o, true)
                else
                    this.kill(o, this.words(o, -n), false)
                break
            case "kill-region": {
                const r = this.region()
                if (r !== null)
                    this.kill(r[0], r[1], this.off < (this.mark ?? 0))
                break
            }
            case "kill-ring-save": {
                const r = this.region()
                if (r !== null)
                    this.pushKill(v.slice(r[0], r[1]), this.off < (this.mark ?? 0), KILLS.has(this.lastCmd))
                this.active = false
                break
            }
            case "yank": {
                if (this.kills.length === 0) {
                    this.fail("Kill ring is empty")
                    break
                }
                const len = this.kills.length
                this.yankIdx = raw && !this.bare ? ((n - 1) % len + len) % len : 0
                this.insert(this.kills[this.yankIdx])
                this.yankRange = [ o, this.off ]

                /*  a bare "C-u" puts the point at the beginning and the mark at the end  */
                if (raw && this.bare) {
                    this.pushMark(this.off, false)
                    this.off = o
                }
                else
                    this.pushMark(o, false)
                break
            }
            case "yank-pop": {
                if (this.kills.length === 0) {
                    this.fail("Kill ring is empty")
                    break
                }
                if (this.lastCmd !== "yank" && this.lastCmd !== "yank-pop") {
                    this.fail("Previous command was not a yank")
                    break
                }
                const len  = this.kills.length
                this.yankIdx = ((this.yankIdx + n) % len + len) % len
                const text = this.kills[this.yankIdx]
                const [ s, e ] = this.yankRange
                this.replace(s, e, text)
                this.off       = s + text.length
                this.yankRange = [ s, this.off ]
                break
            }
            case "zap-to-char": {
                const append = KILLS.has(this.lastCmd)
                this.reader = { prompt: "Zap to char: ", take: (k) => {
                    if (!isChar(k)) {
                        if (k === "C-g")
                            this.say("Quit")
                        return
                    }
                    let e = this.off
                    for (let i = 0; i < Math.max(1, n); i++) {
                        const p = this.value.indexOf(k, e)
                        if (p < 0) {
                            this.fail(`Search failed: "${k}"`)
                            return
                        }
                        e = p + k.length
                    }
                    this.kill(this.off, e, false, append)
                    this.lastCmd = "zap-to-char"
                } }
                break
            }

            /*  ---- the mark and the region ----  */
            case "set-mark-command":
                if (raw) {
                    if (this.mark === null) {
                        this.fail("No mark set in this buffer")
                        break
                    }
                    this.off    = this.mark
                    this.active = false

                    /*  rotate the mark ring, so repeated pops cycle through it  */
                    const m = this.markRing.pop()
                    if (m !== undefined) {
                        this.markRing.unshift(this.mark)
                        this.mark = m
                    }
                }
                else if (this.lastCmd === "set-mark-command" && this.active) {
                    this.active = false
                    this.say("Mark deactivated")
                }
                else {
                    this.pushMark(o, true)
                    this.say("Mark set")
                }
                break
            case "exchange-point-and-mark":
                if (this.mark === null) {
                    this.fail("No mark set in this buffer")
                    break
                }
                this.off    = this.mark
                this.mark   = o
                this.active = !raw
                break
            case "mark-whole-buffer":
                this.pushMark(v.length, true)
                this.off = 0
                this.say("Mark set")
                break
            case "mark-paragraph": {
                const e = paragraphEnd(v, o)
                this.pushMark(e, true)
                this.off = paragraphBegin(v, e)
                break
            }
            case "mark-word": {
                const from = this.active && this.mark !== null ? this.mark : o
                if (!this.active)
                    this.pushMark(o, true)
                this.mark   = this.words(from, n)
                this.active = true
                break
            }

            /*  ---- undoing and quitting ----  */
            case "undo":
                this.undo(Math.max(1, n))
                break
            case "keyboard-quit": case "keyboard-escape-quit":
                this.active = false
                if (this.macroRec !== null && cmd === "keyboard-quit") {
                    this.macroRec = null
                    this.say("Keyboard macro definition cancelled")
                }
                else if (cmd === "keyboard-quit")
                    this.say("Quit")
                break

            /*  ---- searching and replacing ----  */
            case "isearch-forward": case "isearch-backward":
                this.is = { forward: cmd === "isearch-forward", text: "", origin: o, failing: false,
                    wrapped: false, match: null, off: o, stack: [] }
                break
            case "query-replace": {
                const last   = this.lastReplace
                const prompt = last ? `Query replace (default ${last[0]} → ${last[1]}): ` : "Query replace: "
                this.ask("replace", prompt, "", (from) => {
                    if (from === "") {
                        if (last)
                            this.queryStart(last[0], last[1])
                        return
                    }
                    this.ask("replace", `Query replace ${from} with: `, "", (to) => this.queryStart(from, to))
                })
                break
            }
            case "replace-string": case "replace-regexp": {
                const what = cmd === "replace-string" ? "Replace string" : "Replace regexp"
                this.ask("replace", `${what}: `, "", (from) => {
                    if (from !== "")
                        this.ask("replace", `${what} ${from} with: `, "", (to) =>
                            this.replaceAll(from, to, cmd === "replace-regexp"))
                })
                break
            }

            /*  ---- commands ----  */
            case "execute-extended-command":
                this.ask("command", raw ? "C-u M-x " : "M-x ", "", (name) => {
                    if (!COMMANDS.includes(name))
                        this.fail("[No match]")
                    else
                        this.run(name, n, raw, "")
                }, COMMANDS)
                break

            /*  ---- files and quitting ----  */
            case "save-buffer": {
                const f = this.need()
                if (f === null)
                    break
                if (f.name() === "")
                    this.ask("file", "File to save in: ", "", (file) => this.writeFile(file))
                else if (!f.modified())
                    this.say("(No changes need to be saved)")
                else
                    this.outcome(f.write("", false, false))
                break
            }
            case "write-file":
                if (this.need() !== null)
                    this.ask("file", "Write file: ", "", (file) => this.writeFile(file))
                break
            case "save-some-buffers": {
                const f = this.need()
                if (f === null)
                    break
                if (!f.modified())
                    this.say("(No files need saving)")
                else
                    this.askYN(`Save file ${f.name() || "*scratch*"}? `, () => this.exec("save-buffer", 1, false, ""))
                break
            }
            case "save-buffers-kill-terminal": {
                const f = this.need()
                if (f === null)
                    break
                if (!f.modified()) {
                    f.quit()
                    break
                }
                this.askYN(`Save file ${f.name() || "*scratch*"}? `, () => {
                    if (f.name() === "")
                        this.ask("file", "File to save in: ", "", (file) => this.writeFile(file, () => f.quit()))
                    else {
                        const res = f.write("", false, false)
                        if (res.error)
                            this.outcome(res)
                        else
                            f.quit()
                    }
                }, () => this.askYesNo("Modified buffers exist; exit anyway? ", () => f.quit()))
                break
            }
            case "kill-emacs":
                this.need()?.quit()
                break
            case "find-file": {
                const f = this.need()
                if (f !== null)
                    this.ask("file", "Find file: ", f.name(), (file) => {
                        if (file !== "" && file !== f.name())
                            this.fail("Visiting another file is not supported")
                    })
                break
            }
            case "revert-buffer": {
                const f = this.need()
                if (f === null)
                    break
                if (f.name() === "") {
                    this.fail("Buffer does not seem to be associated with any file")
                    break
                }
                this.askYesNo(`Revert buffer from file ${f.name()}? `, () => this.outcome(f.reload()))
                break
            }
            case "suspend-frame":
                this.fail("Suspending is not supported")
                break

            /*  ---- information ----  */
            case "what-cursor-position": {
                const col = o - lineStart(v, o)
                const pct = Math.round(100 * o / Math.max(1, v.length))
                if (o >= v.length)
                    this.say(`point=${o + 1} of ${v.length + 1} (${pct}%) column=${col}`)
                else {
                    const cp = v.codePointAt(o) ?? 0
                    const ch = cp === 10 ? "C-j" : String.fromCodePoint(cp)
                    this.say(`Char: ${ch} (${cp}, #o${cp.toString(8)}, #x${cp.toString(16)}) ` +
                        `point=${o + 1} of ${v.length + 1} (${pct}%) column=${col}`)
                }
                break
            }
            case "count-words-region": case "count-words": {
                const mark  = cmd === "count-words-region" ? this.mark : null
                const text  = mark === null ? v : v.slice(Math.min(mark, o), Math.max(mark, o))
                const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
                const words = (text.match(/[\p{L}\p{N}]+/gu) ?? []).length
                const what  = mark === null ? "Buffer" : "Region"
                this.say(`${what} has ${plural(lines, "line")}, ${plural(words, "word")}, ` +
                    `and ${plural([ ...text ].length, "character")}.`)
                break
            }
            case "what-line":
                this.say(`Line ${lineNo(v, o) + 1}`)
                break
            case "delete-trailing-whitespace": {
                const text = v.replace(/[ \t]+$/gm, "")
                if (text !== v) {
                    const cur = toCursor(v, o)
                    this.replace(0, v.length, text)
                    this.off = toOffset(text, cur)
                }
                break
            }

            /*  ---- keyboard macros ----  */
            case "kmacro-start-macro":
                if (this.macroRec !== null) {
                    this.fail("Already defining keyboard macro")
                    break
                }
                this.macroRec = []
                this.say("Defining kbd macro...")
                break
            case "kmacro-end-macro":
                if (this.macroRec === null) {
                    this.fail("Not defining kbd macro")
                    break
                }
                this.macro    = this.macroRec.slice(0, this.macroStart)
                this.macroRec = null
                this.say("Keyboard macro defined")
                break
            case "kmacro-end-and-call-macro": {
                if (this.macroRec !== null) {
                    this.macro    = this.macroRec.slice(0, this.macroStart)
                    this.macroRec = null
                }
                if (this.macro.length === 0) {
                    this.fail("No kbd macro has been defined")
                    break
                }
                if (this.depth > 0)
                    break
                this.depth++
                for (let i = 0; i < Math.max(1, n) && !this.error; i++)
                    for (const k of this.macro)
                        if (!this.error)
                            this.dispatch(k)
                this.depth--
                this.lastCmd = cmd
                if (!this.error)
                    this.say("(Type e to repeat macro)")
                break
            }
        }
    }

    /*  ==== MOTION HELPERS ====  */

    /*  step over graphemes  */
    private chars (o: number, n: number): number {
        let p = o
        for (let i = 0; i < Math.abs(n); i++) {
            const q = n > 0 ? this.ops.next(this.value, p) : this.ops.previous(this.value, p)
            if (q === p)
                break
            p = q
        }
        return p
    }

    /*  step over words  */
    private words (o: number, n: number): number {
        let p = o
        for (let i = 0; i < Math.abs(n); i++)
            p = n > 0 ? wordEnd(this.value, p) : wordBegin(this.value, p)
        return p
    }

    /*  move by rows, keeping the goal column of the first move of a sequence  */
    private vertical (n: number) {
        if (this.lastCmd !== "next-line" && this.lastCmd !== "previous-line")
            this.goal = goalColumn(this.ops, this.value, this.off)
        const dir = n < 0 ? -1 : 1
        for (let i = 0; i < Math.abs(n); i++) {
            const t = rowMove(this.ops, this.value, this.off, dir, this.goal)
            if (t === this.off) {
                this.fail(dir < 0 ? "Beginning of buffer" : "End of buffer")
                break
            }
            this.off = t
        }
    }

    /*  go to a line, saving the mark  */
    private gotoLine (l: number) {
        this.pushMark(this.off, false)
        this.off = lineAt(this.value, Math.max(0, l - 1))
    }

    /*  ==== EDITING HELPERS ====  */

    /*  record the text for undoing, once per key and amalgamating up to 20 inserted characters  */
    private record () {
        if (this.recorded)
            return
        this.recorded = true
        if (this.cmd === "self-insert-command" && this.lastCmd === "self-insert-command" && this.amalgam < 20) {
            this.amalgam++
            return
        }
        this.amalgam = this.cmd === "self-insert-command" ? 1 : 0
        this.undos.push({ value: this.value, off: this.off })
        if (this.undos.length > 2000)
            this.undos.splice(0, this.undos.length - 2000)
    }

    /*  replace a range of the text, keeping the mark and the mark ring on the surrounding text  */
    private replace (s: number, e: number, text: string) {
        this.record()
        const d = text.length - (e - s)
        const adjust = (p: number) => p > e || (p === e && e > s) ? p + d : p > s ? s : p
        this.value = this.value.slice(0, s) + text + this.value.slice(e)
        if (this.mark !== null)
            this.mark = adjust(this.mark)
        this.markRing = this.markRing.map(adjust)
        this.emit(this.value)
    }

    /*  insert a text at the point  */
    private insert (text: string) {
        if (text === "")
            return
        this.replace(this.off, this.off, text)
        this.off += text.length
    }

    /*  convert the case of a text  */
    private convert (cmd: string, text: string) {
        if (cmd.startsWith("upcase"))
            return text.toUpperCase()
        if (cmd.startsWith("downcase"))
            return text.toLowerCase()
        return text.replace(/[\p{L}\p{N}]+/gu, (w) => {
            const [ c, ...rest ] = [ ...w ]
            return c.toUpperCase() + rest.join("").toLowerCase()
        })
    }

    /*  fill the paragraph of the point  */
    private fill () {
        const f = fillParagraph(this.value, this.off, FILL_COLUMN)
        if (f === null)
            return
        if (f.text !== this.value.slice(f.start, f.end))
            this.replace(f.start, f.end, f.text)
        this.off = f.off
    }

    /*  ==== MARK AND KILL HELPERS ====  */

    /*  set the mark, saving the previous one on the mark ring  */
    private pushMark (o: number, activate: boolean) {
        if (this.mark !== null) {
            this.markRing.push(this.mark)
            if (this.markRing.length > 16)
                this.markRing.shift()
        }
        this.mark   = o
        this.active = activate
    }

    /*  the region between the point and the mark  */
    private region (): [ number, number ] | null {
        if (this.mark === null) {
            this.fail("The mark is not set now, so there is no region")
            return null
        }
        return this.mark < this.off ? [ this.mark, this.off ] : [ this.off, this.mark ]
    }

    /*  delete the active region (of DEL and <deletechar>)  */
    private deleteRegion (): boolean {
        if (!this.active || this.mark === null || this.mark === this.off)
            return false
        const s = Math.min(this.mark, this.off)
        this.replace(s, Math.max(this.mark, this.off), "")
        this.off = s
        return true
    }

    /*  kill a range of the text into the kill ring  */
    private kill (s: number, e: number, prepend: boolean, append = KILLS.has(this.lastCmd)) {
        this.pushKill(this.value.slice(s, e), prepend, append)
        this.replace(s, e, "")
        this.off = s
    }

    /*  put a text onto the kill ring (and the clipboard), appending it to the last kill
        resp. prepending it for a backward kill  */
    private pushKill (text: string, prepend: boolean, append: boolean) {
        if (append && this.kills.length > 0)
            this.kills[0] = prepend ? text + this.kills[0] : this.kills[0] + text
        else {
            this.kills.unshift(text)
            if (this.kills.length > 120)
                this.kills.pop()
        }
        this.clip(this.kills[0])
    }

    /*  undo changes, where an interrupted sequence of undos starts over and hence redoes  */
    private undo (n: number) {
        if (this.lastCmd !== "undo")
            this.undoPtr = this.undos.length
        for (let i = 0; i < n; i++) {
            if (this.undoPtr === 0) {
                this.fail("No further undo information")
                return
            }
            const snap = this.undos[--this.undoPtr]
            this.undos.push({ value: this.value, off: this.off })
            this.value = snap.value
            this.off   = Math.min(snap.off, snap.value.length)
            if (this.mark !== null)
                this.mark = Math.min(this.mark, this.value.length)
            this.emit(this.value)
        }
        this.say("Undo")
    }

    /*  ==== MINIBUFFER ====  */

    /*  read a text in the minibuffer  */
    private ask (kind: string, prompt: string, init: string, done: (text: string) => void, names?: string[]) {
        this.mini = { kind, prompt, text: init, done, names, hist: -1 }
    }

    /*  read a "y" or "n" answer  */
    private askYN (question: string, yes: () => void, no: () => void = () => {}) {
        this.reader = { prompt: `${question}(y or n) `, take: (t) => {
            if (t === "y" || t === "Y" || t === " ")
                yes()
            else if (t === "n" || t === "N" || t === "DEL")
                no()
            else if (t === "C-g")
                this.say("Quit")
            else
                this.askYN(question.startsWith("Please answer") ? question : `Please answer y or n.  ${question}`, yes, no)
        } }
    }

    /*  read a "yes" or "no" answer  */
    private askYesNo (question: string, yes: () => void) {
        this.ask("yes-or-no", `${question}(yes or no) `, "", (answer) => {
            if (answer === "yes")
                yes()
            else if (answer !== "no")
                this.askYesNo(question.startsWith("Please answer") ? question : `Please answer yes or no.  ${question}`, yes)
        })
    }

    /*  handle a key of the minibuffer  */
    private miniKey (t: string) {
        const m = this.mini
        if (m === null)
            return
        const hist = this.history.get(m.kind) ?? []
        if (isChar(t))
            m.text += t
        else if (t === "DEL")
            m.text = m.text.slice(0, this.ops.previous(m.text, m.text.length))
        else if (t === "M-DEL" || t === "C-DEL")
            m.text = m.text.slice(0, wordBegin(m.text, m.text.length))
        else if (t === "C-y")
            m.text += this.kills[0] ?? ""
        else if (t === "TAB" && m.names) {
            const hits = m.names.filter((name) => name.startsWith(m.text))
            if (hits.length > 0)
                m.text = commonPrefix(hits)
        }
        else if ((t === "M-p" || t === "<up>") && m.hist + 1 < hist.length)
            m.text = hist[++m.hist]
        else if ((t === "M-n" || t === "<down>") && m.hist >= 0) {
            m.hist--
            m.text = m.hist >= 0 ? hist[m.hist] : ""
        }
        else if (t === "C-g") {
            this.mini = null
            this.say("Quit")
        }
        else if (t === "RET") {
            this.mini = null
            if (m.text !== "")
                this.history.set(m.kind, [ m.text, ...hist.filter((h) => h !== m.text) ].slice(0, 50))
            m.done(m.text)
        }
    }

    /*  ==== FILE HELPERS ====  */

    /*  the file operations, or an error without them  */
    private need (): EmacsFiles | null {
        if (this.files === null)
            this.fail("No file operations available")
        return this.files
    }

    /*  show the outcome of a file operation  */
    private outcome (res: EmacsOutcome) {
        if (res.error)
            this.fail(res.message)
        else
            this.say(res.message)
    }

    /*  write the text to a file, which becomes the visited one, asking before overwriting,
        and continue after a successful write  */
    private writeFile (file: string, then: () => void = () => {}) {
        const f = this.files
        if (f === null)
            return
        if (file === "") {
            this.fail("No file name")
            return
        }
        const done = (r: EmacsOutcome) => {
            this.outcome(r)
            if (!r.error)
                then()
        }
        const res = f.write(file, false, true)
        if (res.exists)
            this.askYN(`File ${file} exists; overwrite? `, () => done(f.write(file, true, true)))
        else
            done(res)
    }

    /*  ==== INCREMENTAL SEARCH ====  */

    /*  find a text forward from an offset, resp. backward with the match starting at most there  */
    private find (text: string, from: number, forward: boolean): [ number, number ] | null {
        if (text === "")
            return null
        const re = literalRegExp(text)
        if (forward) {
            re.lastIndex = Math.max(0, from)
            const m = re.exec(this.value)
            return m ? [ m.index, m.index + m[0].length ] : null
        }
        let found: [ number, number ] | null = null
        for (const m of this.value.matchAll(re)) {
            if (m.index > from)
                break
            found = [ m.index, m.index + m[0].length ]
        }
        return found
    }

    /*  handle a key of the incremental search  */
    private isearchKey (t: string) {
        const s = this.is
        if (s === null)
            return
        const save = () => s.stack.push({ forward: s.forward, text: s.text, failing: s.failing,
            wrapped: s.wrapped, match: s.match, off: this.off })
        const restore = (p: Step) => {
            Object.assign(s, { forward: p.forward, text: p.text, failing: p.failing, wrapped: p.wrapped, match: p.match })
            this.off = p.off
        }
        const apply = (m: [ number, number ] | null) => {
            if (m === null)
                s.failing = true
            else {
                s.failing = false
                s.match   = m
                this.off  = s.forward ? m[1] : m[0]
            }
        }
        if (t === "C-s" || t === "C-r") {
            const forward = t === "C-s"
            save()
            if (s.text === "") {
                s.forward = forward
                if (this.lastSearch !== "") {
                    s.text = this.lastSearch
                    apply(this.find(s.text, forward ? this.off : this.off - s.text.length, forward))
                }
            }
            else if (forward !== s.forward) {
                s.forward = forward
                if (s.match !== null)
                    this.off = forward ? s.match[1] : s.match[0]
            }
            else if (s.failing) {
                s.wrapped = true
                apply(this.find(s.text, forward ? 0 : this.value.length, forward))
            }
            else
                apply(this.find(s.text, forward ? (s.match?.[1] ?? this.off) : (s.match?.[0] ?? this.off) - 1, forward))
        }
        else if (isChar(t) || t === "C-w" || t === "C-y") {
            save()
            if (t === "C-w")
                s.text += this.value.slice(this.off, wordEnd(this.value, this.off))
            else if (t === "C-y")
                s.text += this.kills[0] ?? ""
            else
                s.text += t
            const base = s.match !== null ? s.match[0] : s.forward ? s.origin : s.origin - s.text.length
            apply(this.find(s.text, base, s.forward))
        }
        else if (t === "DEL") {
            const p = s.stack.pop()
            if (p !== undefined)
                restore(p)
        }
        else if (t === "C-g") {
            if (s.failing) {
                while (s.failing && s.stack.length > 0)
                    restore(s.stack.pop() as Step)
                s.failing = false
            }
            else {
                this.off = s.origin
                this.is  = null
                this.say("Quit")
            }
        }
        else if (t === "RET")
            this.isearchEnd()
        else {
            this.isearchEnd()
            this.dispatch(t)
        }
    }

    /*  end the incremental search, saving the mark where it started  */
    private isearchEnd () {
        const s = this.is
        if (s === null)
            return
        this.is = null
        if (s.text !== "")
            this.lastSearch = s.text
        if (this.off !== s.origin) {
            this.pushMark(s.origin, false)
            this.say("Mark saved where search started")
        }
    }

    /*  ==== REPLACING ====  */

    /*  start a query replace from the point resp. in the active region  */
    private queryStart (from: string, to: string) {
        this.lastReplace = [ from, to ]
        const mark   = this.mark
        const region = this.active && mark !== null
        const s = region ? Math.min(mark, this.off) : this.off
        const e = region ? Math.max(mark, this.off) : this.value.length
        this.active = false
        this.qr = { from, to, pos: s, limit: e, match: [ s, s ], count: 0 }
        this.queryNext()
    }

    /*  find the next match of the query replace, or end it  */
    private queryNext () {
        const q = this.qr
        if (q === null)
            return
        const m = this.find(q.from, q.pos, true)
        if (m === null || m[1] > q.limit) {
            this.queryEnd()
            return
        }
        q.match  = m
        this.off = m[1]
    }

    /*  replace the current match of the query replace  */
    private queryReplace () {
        const q = this.qr
        if (q === null)
            return
        const [ s, e ] = q.match
        this.replace(s, e, q.to)
        q.pos    = s + q.to.length
        q.limit += q.to.length - (e - s)
        q.count++
        this.off = q.pos
    }

    /*  end the query replace  */
    private queryEnd () {
        const q = this.qr
        if (q === null)
            return
        this.qr = null
        this.say(`Replaced ${plural(q.count, "occurrence")}`)
    }

    /*  handle a key of the query replace  */
    private queryKey (t: string) {
        const q = this.qr
        if (q === null)
            return
        switch (t) {
            case "y": case " ":
                this.queryReplace()
                this.queryNext()
                break
            case "n": case "DEL":
                q.pos = q.match[1]
                this.queryNext()
                break
            case "!":
                while (this.qr !== null) {
                    this.queryReplace()
                    this.queryNext()
                }
                break
            case ".":
                this.queryReplace()
                this.queryEnd()
                break
            case "q": case "RET":
                this.queryEnd()
                break
            case "C-g":
                this.qr = null
                this.say("Quit")
                break
            default:
                this.queryEnd()
                this.dispatch(t)
        }
    }

    /*  replace all matches from the point resp. in the active region  */
    private replaceAll (from: string, to: string, regexp: boolean) {
        let re: RegExp
        try {
            re = regexp ? new RegExp(from, from === from.toLowerCase() ? "gim" : "gm") : literalRegExp(from)
        }
        catch (err) {
            this.fail(`Invalid regexp: ${err instanceof Error ? err.message : String(err)}`)
            return
        }
        const mark   = this.mark
        const region = this.active && mark !== null
        const s = region ? Math.min(mark, this.off) : this.off
        const e = region ? Math.max(mark, this.off) : this.value.length
        const segment = this.value.slice(s, e)
        const count   = [ ...segment.matchAll(re) ].length
        const result  = regexp
            ? segment.replace(re, to.replace(/\$/g, "$$$$").replace(/\\(\d|&)/g, (_, d: string) => d === "&" ? "$&" : "$" + d))
            : segment.replace(re, () => to)
        if (result !== segment)
            this.replace(s, e, result)
        this.off    = s + result.length
        this.active = false
        this.say(`Replaced ${plural(count, "occurrence")}`)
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


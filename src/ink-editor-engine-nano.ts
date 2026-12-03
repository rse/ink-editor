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

/*  Nano editing engine, operating on a plain string value and key tokens
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { lineStart, lineEnd, lineNo, lineAt, toOffset, isWord, wordBegin, paragraphEnd, paragraphBegin, isBlank,
    literalRegExp, findNext, findPrevious, goalColumn, rowMove, fillParagraph } from "./ink-editor-text.js"
import type { TextOps }                                                       from "./ink-editor-text.js"

/*  the outcome of a file operation: a message, whether it is an error,
    and whether forcing it would overwrite an existing other file  */
export type NanoOutcome = { message: string, error: boolean, exists?: boolean }

/*  the file operations of the outside, used by the file commands  */
export interface NanoFiles {
    /*  the name of the edited file ("" for none), and whether the text is modified  */
    name     (): string
    modified (): boolean

    /*  write the text to a file ("" for the edited one), overwriting another existing file
        only with "force", and with "rename" making the written file the edited one  */
    write    (file: string, force: boolean, rename: boolean): NanoOutcome

    /*  quit the editor  */
    quit     (failed?: boolean): void
}

/*  an undo snapshot (with the kind of change), a prompt, a question, and a replacing  */
type Snap     = { value: string, off: number, what: string }
type Prompt   = { prompt: string, text: string, done: (text: string) => void }
type Question = { prompt: string, take: (token: string) => void }
type Replace  = { from: string, to: string, pos: number, stop: number, wrapped: boolean, match: [ number, number ], count: number }

/*  the key bindings, from keys to the function names of Nano  */
const BINDINGS = new Map<string, string>(Object.entries({
    "^G":      "help",
    "^X":      "exit",
    "^O":      "writeout",
    "^S":      "savefile",
    "^R":      "insert",
    "^W":      "whereis",
    "^Q":      "wherewas",
    "M-W":     "findnext",
    "M-Q":     "findprevious",
    "^\\":     "replace",
    "M-R":     "replace",
    "^K":      "cut",
    "^U":      "paste",
    "M-6":     "copy",
    "M-^":     "copy",
    "M-T":     "cutrestoffile",
    "^J":      "justify",
    "^C":      "location",
    "^_":      "gotoline",
    "M-G":     "gotoline",
    "M-U":     "undo",
    "M-E":     "redo",
    "M-A":     "mark",
    "^^":      "mark",
    "M-}":     "indent",
    "M-{":     "unindent",
    "M-3":     "comment",
    "Tab":     "tab",
    "Enter":   "enter",
    "^A":      "home",
    "Home":    "home",
    "^E":      "end",
    "End":     "end",
    "^F":      "forward",
    "Right":   "forward",
    "^B":      "back",
    "Left":    "back",
    "^P":      "prevline",
    "Up":      "prevline",
    "^N":      "nextline",
    "Down":    "nextline",
    "^Y":      "prevpage",
    "PgUp":    "prevpage",
    "^V":      "nextpage",
    "PgDn":    "nextpage",
    "M-\\":    "firstline",
    "^Home":   "firstline",
    "M-/":     "lastline",
    "^End":    "lastline",
    "^Space":  "nextword",
    "^Right":  "nextword",
    "M-Space": "prevword",
    "^Left":   "prevword",
    "M-(":     "beginpara",
    "^Up":     "beginpara",
    "M-)":     "endpara",
    "^Down":   "endpara",
    "M-]":     "findbracket",
    "^D":      "delete",
    "Del":     "delete",
    "Bsp":     "backspace",
    "M-Bsp":   "chopwordleft",
    "^Del":    "chopwordright",
    "M-D":     "wordcount",
    "^L":      "refresh",
    "^Z":      "suspend",
    "M-V":     "verbatim",
    "^T":      "execute"
}))

/*  the kinds of changes, as named by undoing and redoing  */
const CHANGES: Record<string, string> = {
    insertchar: "addition", tab: "addition", enter: "line break", paste: "paste",
    cut: "cut", cutrestoffile: "cut", backspace: "deletion", delete: "deletion",
    chopwordleft: "deletion", chopwordright: "deletion", justify: "justification",
    indent: "indent", unindent: "unindent", comment: "comment", replace: "replacement"
}

/*  the short help of the key bindings  */
const HELP = "^G Help  ^X Exit  ^O Write Out  ^S Save  ^W Where Is  ^Q Where Was  ^\\ Replace  " +
    "^K Cut  ^U Paste  M-6 Copy  M-A Mark  M-U Undo  M-E Redo  ^_ Go To Line  ^C Location  ^J Justify"

/*  the brackets matched by "findbracket"  */
const BRACKETS: Record<string, [ string, string, 1 | -1 ]> = {
    "(": [ "(", ")", 1 ], ")": [ "(", ")", -1 ], "[": [ "[", "]", 1 ], "]": [ "[", "]", -1 ],
    "{": [ "{", "}", 1 ], "}": [ "{", "}", -1 ], "<": [ "<", ">", 1 ], ">": [ "<", ">", -1 ]
}

/*  the column of justifying paragraphs  */
const FILL_COLUMN = 72

/*  whether a key token is a printable character, and the plural of a count  */
const isChar = (t: string) => [ ...t ].length === 1 && t >= " "
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/*  the Nano editing engine, operating on a plain string value and a cursor offset  */
export class Nano {
    /*  bindings to the outside  */
    emit:   (value: string) => void = () => {}
    clip:   (text: string) => void  = () => {}
    files:  NanoFiles | null        = null
    ops:    TextOps
    height  = 24

    /*  editing state  */
    value:      string
    off         = 0
    mark:       number | null = null
    message     = ""
    error       = false

    /*  internal state  */
    private seen:        string
    private esc          = false
    private cmd          = ""
    private lastCmd      = ""
    private recorded     = false
    private typing       = false
    private undos:       Snap[] = []
    private redos:       Snap[] = []
    private cutbuf       = ""
    private goal:        number | null = null
    private found:       [ number, number ] | null = null
    private input:       Prompt | null = null
    private question:    Question | null = null
    private rep:         Replace | null = null
    private verbatim     = false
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
        this.seen = value
        if (value === this.value)
            return
        this.value = value
        this.off   = Math.min(this.off, value.length)
        if (this.mark !== null)
            this.mark = Math.min(this.mark, value.length)
    }

    /*  handle the key tokens of a key press (like [ "x" ], [ "^X" ], [ "M-U" ], or [ "Up" ])  */
    keys (tokens: string[]): boolean {
        for (const t of tokens)
            this.dispatch(t)
        return true
    }

    /*  handle a bracketed paste  */
    paste (text: string) {
        if (this.input !== null)
            this.input.text += text.replace(/\r?\n/g, " ")
        else if (this.question === null && this.rep === null) {
            this.recorded = false
            this.found    = null
            this.cmd      = "paste"
            this.insert(text)
            this.cmd      = ""
            this.lastCmd  = "paste"
        }
    }

    /*  take over a text change of the front end  */
    onText (value: string) {
        this.recorded = false
        this.record()
        this.value   = value
        this.off     = Math.min(this.off, value.length)
        this.lastCmd = ""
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

    /*  take over a mouse selection as the marked region  */
    onSelect (sel: [ number, number ] | null): boolean {
        if (this.prompt() !== null || !sel || sel[0] === sel[1])
            return false
        this.mark    = sel[0]
        this.off     = sel[1]
        this.lastCmd = ""
        return true
    }

    /*  the region to be drawn: the current replace match, the found match, or the marked region  */
    selection (): [ number, number ] | null {
        if (this.rep !== null)
            return this.rep.match
        if (this.found !== null)
            return this.found
        if (this.mark !== null && this.mark !== this.off)
            return this.mark < this.off ? [ this.mark, this.off ] : [ this.off, this.mark ]
        return null
    }

    /*  the prompt of the status bar (with its input), or null without one  */
    prompt (): string | null {
        if (this.question !== null)
            return this.question.prompt
        if (this.input !== null)
            return this.input.prompt + this.input.text
        if (this.rep !== null)
            return "Replace this instance? (Y/N/A/^C) "
        if (this.verbatim)
            return "Verbatim Input: "
        return null
    }

    /*  the text being replaced, to be highlighted  */
    searched (): string | null {
        return this.rep !== null ? this.rep.from : null
    }

    /*  ==== KEY DISPATCHING ====  */

    /*  dispatch a key token by the current input state  */
    private dispatch (token: string) {
        /*  an Esc turns the next key into a Meta key, and a second one cancels  */
        let t = token
        if (this.esc) {
            this.esc = false
            t = t === "Esc" ? "Cancel" : t === " " ? "M-Space" : isChar(t) ? `M-${t.toUpperCase()}` : `M-${t}`
        }
        else if (t === "Esc") {
            this.esc = true
            return
        }
        this.recorded = false
        this.found    = null
        if (this.verbatim) {
            this.verbatim = false
            this.cmd      = "insertchar"
            this.insert(isChar(t) ? t : t === "Tab" ? "\t" : t === "Enter" ? "\n" : "")
            this.cmd      = ""
            this.lastCmd  = "insertchar"
        }
        else if (this.question !== null) {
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
        const cmd = BINDINGS.get(t) ?? (isChar(t) ? "insertchar" : undefined)
        if (cmd === undefined) {
            if (t !== "Cancel")
                this.fail(`Unbound key: ${t}`)
            this.lastCmd = ""
            return
        }
        this.cmd = cmd
        this.exec(cmd, t)
        this.cmd     = ""
        this.lastCmd = cmd
    }

    /*  ==== FUNCTIONS ====  */

    /*  execute a function with its key  */
    private exec (cmd: string, t: string) {
        const v = this.value
        const o = this.off
        switch (cmd) {
            /*  ---- files and quitting ----  */
            case "help":
                this.say(HELP)
                break
            case "exit": {
                const f = this.need()
                if (f === null)
                    break
                if (!f.modified()) {
                    f.quit()
                    break
                }
                this.ask("Save modified buffer?  (Answering \"No\" will DISCARD changes.)",
                    () => this.writeOut(true), () => f.quit())
                break
            }
            case "writeout":
                this.writeOut(false)
                break
            case "savefile": {
                const f = this.need()
                if (f === null)
                    break
                if (f.name() === "")
                    this.writeOut(false)
                else
                    this.outcome(f.write("", false, false))
                break
            }
            case "insert":
                this.fail("Inserting files is not supported")
                break
            case "suspend":
                this.fail("Suspension is not enabled")
                break
            case "execute":
                this.fail("Executing commands is not supported")
                break
            case "refresh":
                break

            /*  ---- searching and replacing ----  */
            case "whereis": case "wherewas": {
                const forward = cmd === "whereis"
                const last    = this.lastSearch !== "" ? ` [${this.lastSearch}]` : ""
                this.read(`Search${forward ? "" : " Backward"}${last}: `, "", (text) => {
                    const s = text !== "" ? text : this.lastSearch
                    if (s === "") {
                        this.fail("Cancelled")
                        return
                    }
                    this.lastSearch = s
                    this.search(forward)
                })
                break
            }
            case "findnext": case "findprevious":
                if (this.lastSearch === "")
                    this.fail("No current search pattern")
                else
                    this.search(cmd === "findnext")
                break
            case "replace": {
                const last = this.lastSearch !== "" ? ` [${this.lastSearch}]` : ""
                this.read(`Search (to replace)${last}: `, "", (text) => {
                    const from = text !== "" ? text : this.lastSearch
                    if (from === "") {
                        this.fail("Cancelled")
                        return
                    }
                    this.lastSearch = from
                    this.read("Replace with: ", "", (to) => this.replaceStart(from, to))
                })
                break
            }

            /*  ---- cutting and pasting ----  */
            case "cut": {
                if (this.mark !== null) {
                    this.cutbuf = this.cutRegion()
                    this.clip(this.cutbuf)
                    break
                }
                const ls = lineStart(v, o)
                const le = lineEnd(v, o)

                /*  like the "magic line" of nano, the empty last line has nothing to cut  */
                if (ls === le && le === v.length)
                    break
                const e    = le < v.length ? le + 1 : le
                const text = le < v.length ? v.slice(ls, e) : v.slice(ls, le) + "\n"
                this.cutbuf = this.lastCmd === "cut" ? this.cutbuf + text : text
                this.replace(ls, e, "")
                this.off = ls
                this.clip(this.cutbuf)
                break
            }
            case "copy": {
                if (this.mark !== null) {
                    const [ s, e ] = this.region()
                    this.cutbuf = v.slice(s, e)
                    this.mark   = null
                }
                else {
                    const le = lineEnd(v, o)
                    const text = v.slice(lineStart(v, o), le) + "\n"
                    this.cutbuf = this.lastCmd === "copy" ? this.cutbuf + text : text
                    this.off    = le < v.length ? le + 1 : le
                }
                this.clip(this.cutbuf)
                break
            }
            case "cutrestoffile":
                this.cutbuf = v.slice(o)
                this.replace(o, v.length, "")
                this.mark = null
                this.clip(this.cutbuf)
                break
            case "paste":
                this.insert(this.cutbuf)
                break

            /*  ---- the mark ----  */
            case "mark":
                if (this.mark !== null) {
                    this.mark = null
                    this.say("Mark Unset")
                }
                else {
                    this.mark = o
                    this.say("Mark Set")
                }
                break

            /*  ---- inserting and deleting ----  */
            case "insertchar":
                this.insert(t)
                break
            case "enter":
                this.insert("\n")
                break
            case "tab":
                if (this.mark !== null)
                    this.indent(true)
                else
                    this.insert("\t")
                break
            case "delete":
                if (o < v.length)
                    this.replace(o, this.ops.next(v, o), "")
                break
            case "backspace":
                if (o > 0) {
                    const p = this.ops.previous(v, o)
                    this.replace(p, o, "")
                    this.off = p
                }
                break
            case "chopwordleft": {
                const s = wordBegin(v, o)
                this.replace(s, o, "")
                this.off = s
                break
            }
            case "chopwordright":
                this.replace(o, this.nextWord(o), "")
                break

            /*  ---- changing ----  */
            case "indent": case "unindent":
                this.indent(cmd === "indent")
                break
            case "comment":
                this.comment()
                break
            case "justify": {
                const f = fillParagraph(v, o, FILL_COLUMN)
                if (f === null)
                    break
                if (f.text !== v.slice(f.start, f.end))
                    this.replace(f.start, f.end, f.text)
                this.off = f.start + f.text.length
                this.say("Justified paragraph")
                break
            }
            case "undo": case "redo":
                this.undo(cmd === "undo")
                break

            /*  ---- moving ----  */
            case "home":
                this.off = lineStart(v, o)
                break
            case "end":
                this.off = lineEnd(v, o)
                break
            case "forward":
                this.off = this.ops.next(v, o)
                break
            case "back":
                this.off = this.ops.previous(v, o)
                break
            case "prevline": case "nextline":
                this.rows(cmd === "nextline" ? 1 : -1)
                break
            case "prevpage": case "nextpage":
                this.rows((cmd === "nextpage" ? 1 : -1) * Math.max(1, this.height - 2))
                break
            case "firstline":
                this.off = 0
                break
            case "lastline":
                this.off = v.length
                break
            case "nextword":
                this.off = this.nextWord(o)
                break
            case "prevword":
                this.off = wordBegin(v, o)
                break
            case "beginpara": {
                let p = paragraphBegin(v, o)
                if (isBlank(v, p) && p < v.length && lineEnd(v, p) < v.length)
                    p = lineEnd(v, p) + 1
                this.off = p
                break
            }
            case "endpara":
                this.off = paragraphEnd(v, o)
                break
            case "findbracket":
                this.findBracket()
                break
            case "gotoline":
                this.read("Enter line number, column number: ", "", (text) => {
                    const m = /^\s*(-?\d+)\s*(?:[,\s]\s*(\d+))?\s*$/.exec(text)
                    if (!m) {
                        this.fail("Invalid line or column number")
                        return
                    }
                    const total = lineNo(this.value, this.value.length) + 1
                    let l = parseInt(m[1], 10)
                    if (l < 0)
                        l = total + l + 1
                    const s = lineAt(this.value, Math.max(0, Math.min(l, total) - 1))
                    const c = m[2] !== undefined ? parseInt(m[2], 10) : 1
                    this.off = s + Math.max(0, Math.min(c - 1, lineEnd(this.value, s) - s))
                })
                break

            /*  ---- information ----  */
            case "location": {
                const l     = lineNo(v, o)
                const total = lineNo(v, v.length) + 1
                const s     = lineStart(v, o)
                const chars = (a: number, b: number) => [ ...v.slice(a, b) ].length
                const col   = chars(s, o)
                const len   = chars(s, lineEnd(v, o))
                const ch    = chars(0, o)
                const all   = chars(0, v.length)
                const pct   = (a: number, b: number) => Math.round(100 * a / Math.max(1, b))
                this.say(`line ${l + 1}/${total} (${pct(l + 1, total)}%), col ${col + 1}/${len + 1} (${pct(col + 1, len + 1)}%), ` +
                    `char ${ch + 1}/${all + 1} (${pct(ch + 1, all + 1)}%)`)
                break
            }
            case "wordcount": {
                const [ s, e ] = this.mark !== null ? this.region() : [ 0, v.length ]
                const text  = v.slice(s, e)
                const words = (text.match(/\S+/g) ?? []).length
                const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
                this.say(`${this.mark !== null ? "In Selection:  " : ""}Words: ${words}  Lines: ${lines}  Chars: ${[ ...text ].length}`)
                break
            }
            case "verbatim":
                this.verbatim = true
                break
        }
    }

    /*  ==== HELPERS ====  */

    /*  the start of the next word  */
    private nextWord (o: number) {
        const v = this.value
        let i = o
        while (i < v.length && isWord(v[i]))
            i++
        while (i < v.length && !isWord(v[i]))
            i++
        return i
    }

    /*  move by rows, keeping the goal column of the first move of a sequence  */
    private rows (n: number) {
        if (![ "prevline", "nextline", "prevpage", "nextpage" ].includes(this.lastCmd))
            this.goal = goalColumn(this.ops, this.value, this.off)
        for (let i = 0; i < Math.abs(n); i++) {
            const t = rowMove(this.ops, this.value, this.off, n < 0 ? -1 : 1, this.goal)
            if (t === this.off)
                break
            this.off = t
        }
    }

    /*  find the bracket matching the one at the cursor  */
    private findBracket () {
        const v = this.value
        const b = BRACKETS[v[this.off] ?? ""]
        if (b === undefined) {
            this.fail("Not a bracket")
            return
        }
        const [ open, close, dir ] = b
        let depth = 0
        for (let i = this.off; i >= 0 && i < v.length; i += dir) {
            if (v[i] === open)
                depth += dir
            else if (v[i] === close)
                depth -= dir
            if (depth === 0) {
                this.off = i
                return
            }
        }
        this.fail("No matching bracket")
    }

    /*  the marked region  */
    private region (): [ number, number ] {
        const m = this.mark ?? this.off
        return m < this.off ? [ m, this.off ] : [ this.off, m ]
    }

    /*  cut the marked region  */
    private cutRegion (): string {
        const [ s, e ] = this.region()
        const text = this.value.slice(s, e)
        this.replace(s, e, "")
        this.off  = s
        this.mark = null
        return text
    }

    /*  the lines of the marked region resp. of the cursor  */
    private lines (): number[] {
        const v = this.value
        const [ s, e ] = this.mark !== null ? this.region() : [ this.off, this.off ]
        const last = e > s && e === lineStart(v, e) ? lineNo(v, e) - 1 : lineNo(v, e)
        const ls: number[] = []
        for (let l = lineNo(v, s); l <= last; l++)
            ls.push(l)
        return ls
    }

    /*  indent resp. unindent lines by a tab (unindenting also by up to 8 spaces)  */
    private indent (indent: boolean) {
        for (const l of this.lines().reverse()) {
            const s = lineAt(this.value, l)
            if (indent) {
                if (lineEnd(this.value, s) > s)
                    this.replace(s, s, "\t", true)
            }
            else {
                const m = /^(\t| {1,8})/.exec(this.value.slice(s, lineEnd(this.value, s)))
                if (m)
                    this.replace(s, s + m[0].length, "", true)
            }
        }
    }

    /*  comment resp. uncomment lines with "#"  */
    private comment () {
        const marked = this.lines()

        /*  blank lines are left alone, unless only blank lines are given  */
        const filled = marked.filter((l) => !isBlank(this.value, lineAt(this.value, l)))
        const lines  = filled.length > 0 ? filled : marked
        const all    = lines.every((l) => this.value[lineAt(this.value, l)] === "#")
        for (const l of lines.reverse()) {
            const s = lineAt(this.value, l)
            if (all)
                this.replace(s, s + 1, "", true)
            else
                this.replace(s, s, "#", true)
        }
    }

    /*  record the text for undoing, once per key and amalgamating typed characters  */
    private record () {
        if (this.recorded)
            return
        this.recorded = true
        this.redos    = []
        if (this.cmd === "insertchar" && this.lastCmd === "insertchar" && this.typing)
            return
        this.typing = this.cmd === "insertchar"
        this.undos.push({ value: this.value, off: this.off, what: CHANGES[this.cmd] ?? "change" })
        if (this.undos.length > 2000)
            this.undos.shift()
    }

    /*  undo resp. redo a change  */
    private undo (undo: boolean) {
        const from = undo ? this.undos : this.redos
        const to   = undo ? this.redos : this.undos
        const snap = from.pop()
        if (snap === undefined) {
            this.fail(undo ? "Nothing to undo" : "Nothing to redo")
            return
        }
        to.push({ value: this.value, off: this.off, what: snap.what })
        this.value  = snap.value
        this.off    = Math.min(snap.off, snap.value.length)
        this.mark   = null
        this.typing = false
        this.emit(this.value)
        this.say(`${undo ? "Undid" : "Redid"} ${snap.what}`)
    }

    /*  replace a range of the text, keeping the mark (and optionally the cursor) on the surrounding text  */
    private replace (s: number, e: number, text: string, moveCursor = false) {
        if (s === e && text === "")
            return
        this.record()
        const d = text.length - (e - s)
        const adjust = (p: number) => p > e || (p === e && e > s) ? p + d : p > s ? s : p
        this.value = this.value.slice(0, s) + text + this.value.slice(e)
        if (this.mark !== null)
            this.mark = adjust(this.mark)
        if (moveCursor)
            this.off = s === e && this.off === s ? this.off + d : adjust(this.off)
        this.emit(this.value)
    }

    /*  insert a text at the cursor  */
    private insert (text: string) {
        if (text === "")
            return
        this.replace(this.off, this.off, text)
        this.off += text.length
    }

    /*  ==== SEARCHING AND REPLACING ====  */

    /*  search for the last search text, forward from after the cursor resp. backward from before it  */
    private search (forward: boolean) {
        const v    = this.value
        const text = this.lastSearch
        const r    = forward ? findNext(v, text, this.ops.next(v, this.off), true) : findPrevious(v, text, this.off, true)
        if (r === null) {
            this.fail(`"${text}" not found`)
            return
        }
        if (r.match[0] === this.off)
            this.say("This is the only occurrence")
        else if (r.wrapped)
            this.say("Search Wrapped")
        this.off   = r.match[0]
        this.found = r.match
    }

    /*  start replacing from the cursor, wrapping around up to it  */
    private replaceStart (from: string, to: string) {
        this.rep = { from, to, pos: this.off, stop: this.off, wrapped: false, match: [ this.off, this.off ], count: 0 }
        this.replaceNext()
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
        this.off = m.index
    }

    /*  replace the current match  */
    private replaceOne () {
        const q = this.rep
        if (q === null)
            return
        const [ s, e ] = q.match
        this.cmd = "replace"
        this.replace(s, e, q.to)
        this.cmd = ""
        q.pos = s + q.to.length
        if (q.wrapped)
            q.stop += q.to.length - (e - s)
        q.count++
        this.off = q.pos
    }

    /*  handle a key of the replace question  */
    private replaceKey (t: string) {
        const q = this.rep
        if (q === null)
            return
        if (t === "y" || t === "Y") {
            this.replaceOne()
            this.replaceNext()
        }
        else if (t === "n" || t === "N") {
            q.pos = q.match[1]
            this.replaceNext()
        }
        else if (t === "a" || t === "A") {
            while (this.rep !== null) {
                this.replaceOne()
                this.replaceNext()
            }
        }
        else if (t === "^C" || t === "Cancel") {
            this.rep = null
            this.say(`Replaced ${plural(q.count, "occurrence")}`)
        }
    }

    /*  ==== PROMPTS ====  */

    /*  read a text on the status bar  */
    private read (prompt: string, init: string, done: (text: string) => void) {
        this.input = { prompt, text: init, done }
    }

    /*  ask a yes/no question  */
    private ask (question: string, yes: () => void, no: () => void) {
        this.question = { prompt: `${question} (Y/N/^C) `, take: (t) => {
            if (t === "y" || t === "Y")
                yes()
            else if (t === "n" || t === "N")
                no()
            else if (t === "^C" || t === "Cancel")
                this.fail("Cancelled")
            else
                this.ask(question, yes, no)
        } }
    }

    /*  handle a key of the text prompt  */
    private inputKey (t: string) {
        const p = this.input
        if (p === null)
            return
        if (isChar(t))
            p.text += t
        else if (t === "Bsp")
            p.text = p.text.slice(0, this.ops.previous(p.text, p.text.length))
        else if (t === "^C" || t === "Cancel") {
            this.input = null
            this.fail("Cancelled")
        }
        else if (t === "Enter") {
            this.input = null
            p.done(p.text)
        }
    }

    /*  ==== FILES ====  */

    /*  the file operations, or an error without them  */
    private need (): NanoFiles | null {
        if (this.files === null)
            this.fail("No file operations available")
        return this.files
    }

    /*  show the outcome of a file operation  */
    private outcome (res: NanoOutcome) {
        if (res.error)
            this.fail(res.message)
        else
            this.say(res.message)
    }

    /*  write the text to a file read on the status bar, asking before overwriting another one,
        and optionally quit afterwards  */
    private writeOut (quit: boolean) {
        const f = this.need()
        if (f === null)
            return
        this.read("File Name to Write: ", f.name(), (file) => {
            if (file === "") {
                this.fail("Cancelled")
                return
            }
            const done = (res: NanoOutcome) => {
                this.outcome(res)
                if (!res.error && quit)
                    f.quit()
            }
            const res = f.write(file, false, file !== f.name())
            if (res.exists)
                this.ask(`File "${file}" exists; OVERWRITE?`,
                    () => done(f.write(file, true, true)), () => this.fail("Cancelled"))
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


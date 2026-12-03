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

/*  Vim editing engine, operating on a plain string value and key tokens
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { lineStart, lineEnd, lineNo, lineAt, toCursor, toOffset, isSpace, isIdent } from "./ink-editor-text.js"
import type { TextOps }                                                             from "./ink-editor-text.js"

/*  the editing modes  */
export type Mode = "normal" | "insert" | "replace" | "visual" | "vline" | "cmdline"

/*  a register, an undo snapshot, a text range, and the result of a motion  */
type Reg    = { text: string, linewise: boolean }
type Snap   = { value: string, off: number }
type Range  = { start: number, end: number, linewise: boolean }
type Motion = { to: number, linewise: boolean, inclusive: boolean, vertical?: boolean, want?: number }

/*  a parsed normal or visual mode command  */
type Cmd = {
    reg:    string
    count:  number
    count2: number
    op:     string
    arg:    string
    motion: string
    marg:   string
    tokens: string[]
}

/*  the command vocabulary  */
const MOTIONS = new Set([
    "h", "j", "k", "l", "w", "b", "e", "W", "B", "E", "ge", "gE", "0", "^", "$", "g_", "|",
    "G", "gg", "{", "}", "%", "f", "F", "t", "T", ";", ",", "n", "N", "*", "#", "+", "-", "_",
    "`", "'", "<Left>", "<Right>", "<Up>", "<Down>", "<Home>", "<End>", "<BS>", "<C-h>", " ",
    "<CR>", "<C-n>", "<C-p>", "<C-j>"
])
const NORMAL = new Set([
    "x", "X", "D", "C", "s", "S", "Y", "p", "P", "J", "gJ", "u", "<C-r>", ".", "i", "a", "I", "A",
    "gI", "gi", "o", "O", "R", "v", "V", "gv", "<C-v>", ":", "/", "?", "~", "&", "r", "m", "q",
    "@", "ZZ", "ZQ", "zz", "zt", "zb", "z.", "z<CR>", "z-", "<C-d>", "<C-u>", "<C-f>", "<C-b>",
    "<PageDown>", "<PageUp>", "<C-e>", "<C-y>", "<C-g>", "<C-a>", "<C-x>", "<C-c>", "<C-l>", "<Del>"
])
const VISUAL = new Set([
    "d", "x", "X", "D", "<Del>", "y", "Y", "c", "s", "C", "S", "R", "r", "~", "u", "U", ">", "<",
    "J", "gJ", "p", "P", "o", "O", "I", "A", ":", "v", "V", "<C-v>", "<Esc>", "<C-c>", "/", "?"
])
const OPERATORS = new Set([ "d", "c", "y", "<", ">", "gu", "gU", "g~" ])
const ARGS      = new Set([ "f", "F", "t", "T", "`", "'", "r", "m", "q", "@" ])
const PREFIXES  = new Set([ "g", "Z", "z" ])
const JUMPS     = new Set([ "G", "gg", "{", "}", "%", "n", "N", "*", "#", "`", "'" ])
const OBJECT    = /^[ia][wWp"'`()bB{}[\]<>]$/
const PASSABLE  = new Set([ "<CR>", "<BS>", "<Del>", "<C-w>", "<Left>", "<Right>", "<Up>", "<Down>", "<Home>", "<End>" ])
const PAIRS: Record<string, [ string, string ]> = {
    "(": [ "(", ")" ], ")": [ "(", ")" ], "b": [ "(", ")" ],
    "{": [ "{", "}" ], "}": [ "{", "}" ], "B": [ "{", "}" ],
    "[": [ "[", "]" ], "]": [ "[", "]" ],
    "<": [ "<", ">" ], ">": [ "<", ">" ]
}

/*  line geometry of a text  */
const lineEndNl  = (v: string, o: number) => { const e = lineEnd(v, o); return e < v.length ? e + 1 : e }
const lastLine   = (v: string) => lineNo(v, v.length)
const isEmpty    = (v: string, l: number) => { const s = lineAt(v, l); return lineEnd(v, s) === s }

/*  grapheme stepping (a newline is always a grapheme of its own, so segment within lines only)  */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const prevGrapheme = (v: string, o: number) => {
    if (o <= 0)
        return 0
    const s = lineStart(v, o)
    if (s === o)
        return o - 1
    let last = s
    for (const { index } of segmenter.segment(v.slice(s, o)))
        last = s + index
    return last
}
const nextGrapheme = (v: string, o: number) => {
    if (o >= v.length)
        return v.length
    const e = lineEnd(v, o)
    if (e === o)
        return o + 1
    const first = segmenter.segment(v.slice(o, e))[Symbol.iterator]().next().value
    return o + (first ? first.segment.length : 1)
}
const firstNonBlank = (v: string, o: number) => {
    let i = lineStart(v, o)
    const e = lineEnd(v, i)
    while (i < e && isSpace(v[i]))
        i++
    return i
}

/*  character classes of word motions: 0 = blank, 1 = punctuation, 2 = keyword  */
const cls = (c: string | undefined, big = false) =>
    c === undefined || /\s/.test(c) ? 0 : big ? 1 : isIdent(c) ? 2 : 1
const emptyAt = (v: string, i: number) =>
    (i === v.length || v[i] === "\n") && (i === 0 || v[i - 1] === "\n")

/*  word motions "w", "e", "b", and "ge"  */
const wordFwd = (v: string, o: number, big: boolean) => {
    let i = o
    const c = cls(v[i], big)
    if (c !== 0)
        while (i < v.length && cls(v[i], big) === c)
            i++
    while (i < v.length && cls(v[i], big) === 0) {
        if (i > o && emptyAt(v, i))
            break
        i++
    }
    return i
}
const wordEnd = (v: string, o: number, big: boolean) => {
    let i = o + 1
    while (i < v.length && cls(v[i], big) === 0)
        i++
    if (i >= v.length)
        return Math.max(0, v.length - 1)
    const c = cls(v[i], big)
    while (i + 1 < v.length && cls(v[i + 1], big) === c)
        i++
    return i
}
const wordBack = (v: string, o: number, big: boolean) => {
    let i = o - 1
    while (i > 0 && cls(v[i], big) === 0 && !emptyAt(v, i))
        i--
    if (i <= 0 || emptyAt(v, i))
        return Math.max(0, i)
    const c = cls(v[i], big)
    while (i > 0 && cls(v[i - 1], big) === c)
        i--
    return i
}
const wordEndBack = (v: string, o: number, big: boolean) => {
    let i = o
    const c = cls(v[i], big)
    if (c !== 0)
        while (i >= 0 && cls(v[i], big) === c)
            i--
    while (i >= 0 && cls(v[i], big) === 0) {
        if (i < o && emptyAt(v, i))
            return i
        i--
    }
    return Math.max(0, i)
}

/*  the bracket matching of "%"  */
const matchPair = (v: string, i: number) => {
    const [ open, close ] = PAIRS[v[i]]
    const fwd = v[i] === open
    let depth = 0
    for (let j = i; fwd ? j < v.length : j >= 0; j += fwd ? 1 : -1) {
        if (v[j] === v[i])
            depth++
        else if (v[j] === (fwd ? close : open) && --depth === 0)
            return j
    }
    return -1
}

/*  case conversion of "~" and "g~"  */
const swapCase = (s: string) =>
    s.replace(/\p{L}/gu, (c) => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())

/*  conversion of a Vim "magic" pattern into a JavaScript regular expression  */
export const toRegExp = (pattern: string, icase = false): RegExp | null => {
    let flags = icase ? "gmi" : "gm"
    let src   = ""
    let brace = false
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i]
        if (c === "\\" && i + 1 < pattern.length) {
            const d = pattern[++i]
            if (d === "<" || d === ">") {

                /*  Unicode-aware word boundaries, consistent with "isIdent"  */
                const w = "[\\p{L}\\p{N}_]"
                src  += d === "<" ? `(?<!${w})(?=${w})` : `(?<=${w})(?!${w})`
                flags = flags.includes("u") ? flags : flags + "u"
            }
            else if (d === "=")
                src += "?"
            else if ("(|)+?{}".includes(d)) {
                src  += d
                brace = d === "{"
            }
            else if (d === "c")
                flags = flags.includes("i") ? flags : flags + "i"
            else if (d === "C")
                flags = flags.replace("i", "")
            else
                src += "\\" + d
        }
        else if (c === "}" && brace) {
            src  += c
            brace = false
        }
        else if ("(|)+?{}".includes(c))
            src += "\\" + c
        else
            src += c
    }
    try {
        return new RegExp(src, flags)
    }
    catch {
        return null
    }
}

/*  escaping of a literal text for a Vim pattern  */
const escapeVim = (s: string) => s.replace(/[\\/.*$^~[\]]/g, (c) => "\\" + c)

/*  expansion of a ":s" replacement (with "&", "\0"-"\9", "\n", and "\t")  */
const expandRep = (rep: string, args: unknown[]) => {
    const idx    = args.findIndex((a, i) => i > 0 && typeof a === "number")
    const groups = (idx > 0 ? args.slice(0, idx) : [ args[0] ]) as (string | undefined)[]
    let out = ""
    for (let i = 0; i < rep.length; i++) {
        const c = rep[i]
        if (c === "\\" && i + 1 < rep.length) {
            const d = rep[++i]
            if (/[0-9]/.test(d))
                out += groups[parseInt(d, 10)] ?? ""
            else if (d === "n" || d === "r")
                out += "\n"
            else if (d === "t")
                out += "\t"
            else
                out += d
        }
        else if (c === "&")
            out += groups[0] ?? ""
        else
            out += c
    }
    return out
}

/*  splitting of a ":s" body at its unescaped delimiters  */
const splitDelim = (body: string, delim: string) => {
    const parts = [ "" ]
    for (let i = 0; i < body.length; i++) {
        if (body[i] === "\\" && body[i + 1] === delim)
            parts[parts.length - 1] += body[++i]
        else if (body[i] === "\\" && i + 1 < body.length)
            parts[parts.length - 1] += body[i] + body[++i]
        else if (body[i] === delim)
            parts.push("")
        else
            parts[parts.length - 1] += body[i]
    }
    return parts
}

/*  the start of the word before an offset, past any blanks in between (insert mode "<C-w>")  */
const wordStartBack = (v: string, o: number) => {
    let i = o
    while (i > 0 && cls(v[i - 1]) === 0)
        i--
    const c = cls(v[i - 1])
    while (i > 0 && c !== 0 && cls(v[i - 1]) === c)
        i--
    return i
}

/*  whether a token is a printable text (a character or a bracketed paste)  */
const isText = (t: string) => [ ...t ].length === 1 || t.startsWith("\u0000")

/*  the default text operations, for a front end without its own  */
export const defaultOps: TextOps = {
    previous:  prevGrapheme,
    next:      nextGrapheme,
    wordStart: wordStartBack,
    vertical:  (v, o, direction) => {
        const [ l, c ] = toCursor(v, o)
        const t = l + direction
        return t < 0 ? 0 : t > lastLine(v) ? v.length : toOffset(v, [ t, c ])
    }
}

/*  the Vim editing engine, operating on a plain string value and a cursor offset  */
export class Vim {
    /*  bindings to the outside  */
    emit:   (value: string) => void                         = () => {}
    host:   (command: string) => string | null | undefined  = () => undefined
    clip:   (text: string) => void                          = () => {}
    ops:    TextOps
    height  = 24

    /*  editing state  */
    mode:       Mode     = "normal"
    value:      string
    off         = 0
    want        = 0
    anchor      = 0
    pend:       string[] = []
    message     = ""
    error       = false
    cmdKind     = ":"
    cmdText     = ""
    cmdFrom:    Mode     = "normal"
    cmdHist:    string[] = []
    cmdIdx      = -1
    search:     { pattern: string, forward: boolean } | null = null
    hlsearch    = true
    ignorecase  = false
    smartcase   = false
    recording   = ""

    /*  internal state  */
    private seen:       string
    private cur:        [ number, number ] = [ 0, 0 ]
    private regs        = new Map<string, Reg>()
    private marks       = new Map<string, number>()
    private macros      = new Map<string, string[]>()
    private macro:      string[] = []
    private lastMacro   = ""
    private lastEx      = ""
    private lastFind:   { cmd: string, ch: string } | null = null
    private lastSub:    { pat: string, rep: string, flags: string } | null = null
    private lastVisual: { mode: Mode, anchor: number, off: number } | null = null
    private lastInsert  = 0
    private undos:      Snap[] = []
    private redos:      Snap[] = []
    private redoSave:   Snap[] = []
    private change:     string[] = []
    private recChange   = false
    private lastChange: string[] = []
    private insCount    = 1
    private insOpen     = false
    private insTokens:  string[] = []
    private replaced:   { off: number, orig: string, len: number }[] = []
    private depth       = 0
    private failed      = false

    constructor (value: string, message = "", ops: TextOps = defaultOps) {
        this.value   = value
        this.seen    = value
        this.message = message
        this.ops     = ops
    }

    /*  the offset of the last character of a line, and an offset clamped onto a character  */
    private lastChar (v: string, o: number) {
        const s = lineStart(v, o)
        const e = lineEnd(v, o)
        return e > s ? this.ops.previous(v, e) : s
    }
    private clampLine (v: string, o: number) {
        return Math.max(lineStart(v, o), Math.min(o, this.lastChar(v, o)))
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
        this.off   = this.clampLine(value, Math.min(this.off, value.length))
        this.pend  = []
    }

    /*  handle the key tokens of a key press (like [ "x" ] or [ "<C-r>" ]); with "delegate",
        plain insert mode keys are left to the front end, signaled by returning false  */
    keys (tokens: string[], delegate = false): boolean {
        if (this.recording)
            this.macro.push(...tokens)
        if (tokens.length === 1)
            return this.feed(tokens[0], delegate)
        for (const t of tokens)
            this.feed(t, false)
        return true
    }

    /*  handle a bracketed paste  */
    paste (text: string) {
        const t = "\u0000" + text
        if (this.recording)
            this.macro.push(t)
        this.feed(t, false)
    }

    /*  take over a text change of the front end (typing in insert mode)  */
    onText (value: string) {
        this.value = value
        this.off   = toOffset(value, this.cur)
        this.emit(value)
    }

    /*  take over a cursor change of the front end (typing or mouse click)  */
    onCursor (cursor: [ number, number ]) {
        this.cur = cursor
        this.off = toOffset(this.value, cursor)
        if (this.mode === "normal" || this.mode === "visual" || this.mode === "vline") {
            this.off  = this.clampLine(this.value, this.off)
            this.want = this.off - lineStart(this.value, this.off)
        }
    }

    /*  take over a mouse selection as a visual selection  */
    onSelect (sel: [ number, number ] | null): boolean {
        if (!sel || sel[0] === sel[1] || !(this.mode === "normal" || this.mode === "visual"))
            return false
        this.mode   = "visual"
        this.anchor = sel[0]
        this.off    = this.clampLine(this.value, sel[1] > sel[0] ? this.ops.previous(this.value, sel[1]) : sel[1])
        return true
    }

    /*  the visual selection to be drawn  */
    selection (): [ number, number ] | null {
        if (this.mode !== "visual" && this.mode !== "vline")
            return null
        const r = this.selRange()
        return [ r.start, r.end ]
    }

    /*  whether a pattern has to be matched ignoring case  */
    icase (pattern: string) {
        return this.ignorecase && !(this.smartcase && /[A-Z]/.test(pattern))
    }

    /*  ==== KEY DISPATCHING ====  */

    /*  dispatch a key token by the mode (false for a key left to the front end)  */
    private feed (t: string, live = false): boolean {
        if (this.mode === "insert" || this.mode === "replace")
            return this.feedInsert(t, live)
        if (this.mode === "cmdline")
            this.feedCmdline(t)
        else
            this.feedNormal(t)
        return true
    }

    /*  handle a key token in insert and replace mode  */
    private feedInsert (t: string, live: boolean): boolean {
        if (this.recChange)
            this.change.push(t)
        this.insTokens.push(t)

        /*  a pending "<C-r>" inserts a register (recorded as its text), a pending "<C-o>" is refused  */
        if (this.pend.length > 0) {
            const p = this.pend[0]
            this.pend = []
            this.insTokens.splice(-2)
            if (this.recChange)
                this.change.splice(-2)
            const reg = p === "<C-r>" ? this.getReg(t) : undefined
            if (p === "<C-o>")
                this.fail("<C-o> is not supported")
            else if (reg) {
                const tok = "\u0000" + reg.text
                this.insTokens.push(tok)
                if (this.recChange)
                    this.change.push(tok)
                this.insertKey(tok)
            }
            return true
        }
        if (t === "<Esc>" || t === "<C-c>" || t === "<C-[>") {
            this.leaveInsert()
            return true
        }
        if (t === "<C-o>" || t === "<C-r>") {
            this.pend = [ t ]
            return true
        }
        if (t === "<C-z>" || t === "<C-y>")
            return true

        /*  leave plain typing to the front end, unless replaying  */
        if (live && this.mode === "insert" && (t.length === 1 || PASSABLE.has(t)))
            return false
        this.insertKey(t)
        return true
    }

    /*  handle a key token on the command line  */
    private feedCmdline (t: string) {
        const text = this.cmdText
        switch (t) {
            case "<Esc>": case "<C-c>":
                this.mode = this.cmdFrom
                break
            case "<CR>": case "<C-j>": case "<C-m>":
                this.mode = this.cmdFrom
                if (text !== "" && this.cmdHist[this.cmdHist.length - 1] !== text)
                    this.cmdHist.push(text)
                if (this.cmdKind === ":") {
                    const [ v, o ] = [ this.value, this.off ]
                    this.ex(text)
                    if (this.off !== o || this.value !== v)
                        this.want = this.off - lineStart(this.value, this.off)
                }
                else
                    this.searchCmd(text)
                break
            case "<BS>": case "<C-h>":
                if (text === "")
                    this.mode = this.cmdFrom
                else
                    this.cmdText = text.slice(0, this.ops.previous(text, text.length))
                break
            case "<C-u>":
                this.cmdText = ""
                break
            case "<C-w>":
                this.cmdText = text.replace(/([\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)\s*$/u, "")
                break
            case "<Up>": case "<Down>": {
                const n = this.cmdHist.length
                if (n === 0)
                    break
                const i = this.cmdIdx < 0 ? n : this.cmdIdx
                this.cmdIdx  = Math.max(0, Math.min(n, i + (t === "<Up>" ? -1 : 1)))
                this.cmdText = this.cmdHist[this.cmdIdx] ?? ""
                break
            }
            default:
                if (t.startsWith("\u0000"))
                    this.cmdText += t.slice(1).split("\n")[0]
                else if (t === "<Tab>")
                    this.cmdText += "\t"
                else if (isText(t))
                    this.cmdText += t
        }
    }

    /*  collect the key tokens of a normal or visual mode command and execute it once complete  */
    private feedNormal (t: string) {

        /*  a bracketed paste is inserted before the cursor at once  */
        if (t.startsWith("\u0000")) {
            if (this.mode !== "normal")
                this.leaveVisual()
            this.pend = []
            this.begin()
            this.insertText(t.slice(1))
            this.off = this.clampLine(this.value, this.ops.previous(this.value, this.off))
            this.end()
            return
        }
        if (t === "<Esc>" && this.pend.length > 0) {
            this.pend = []
            return
        }
        if (t === "<Esc>" && this.mode === "normal")
            return
        this.pend.push(t)
        const c = this.parse(this.pend)
        if (c === "more")
            return
        this.pend = []
        if (c === "bad")
            return
        const v = this.value
        const o = this.off
        this.exec(c)

        /*  a moving non-motion command sets the wanted column (motions do it themselves)  */
        if ((this.off !== o || this.value !== v) && !MOTIONS.has(c.op)
            && !(c.op === "@" && c.arg !== ":") && c.op !== "<C-e>" && c.op !== "<C-y>"
            && (this.mode === "normal" || this.mode === "visual" || this.mode === "vline"))
            this.want = this.off - lineStart(this.value, this.off)
    }

    /*  parse "[\"x][count]cmd[arg]" resp. "[\"x][count]op[count]motion[arg]"  */
    private parse (t: string[]): Cmd | "more" | "bad" {
        const visual = this.mode === "visual" || this.mode === "vline"
        const digits = (i: number): [ string, number ] => {
            let s = ""
            while (i < t.length && /^[0-9]$/.test(t[i]) && (t[i] !== "0" || s !== ""))
                s += t[i++]
            return [ s, i ]
        }

        /*  a count may stand before and after the register (and both multiply)  */
        const [ c0, i0 ] = digits(0)
        let i   = i0
        let reg = ""
        if (t[i] === "\"") {
            if (i + 1 >= t.length)
                return "more"
            reg = t[i + 1]
            i += 2
        }
        const [ c1, i1 ] = digits(i)
        i = i1
        if (i >= t.length)
            return "more"
        let k = t[i++]
        if (PREFIXES.has(k) || (visual && (k === "i" || k === "a"))) {
            if (i >= t.length)
                return "more"
            k += t[i++]
        }
        let arg = ""
        if (ARGS.has(k) && !(k === "q" && this.recording !== "")) {
            if (i >= t.length)
                return "more"
            arg = t[i++]
        }
        const cmd: Cmd = {
            reg, count: c0 || c1 ? Math.max(1, +c0) * Math.max(1, +c1) : 0, count2: 0,
            op: k, arg, motion: "", marg: "", tokens: t.slice()
        }
        if (visual)
            return MOTIONS.has(k) || OBJECT.test(k) || VISUAL.has(k) || k === "gv" ? cmd : "bad"
        if (OPERATORS.has(k)) {
            const [ c2, i2 ] = digits(i)
            i = i2
            if (i >= t.length)
                return "more"
            let m = t[i++]
            if (m === "g" || m === "i" || m === "a") {
                if (i >= t.length)
                    return "more"
                m += t[i++]
            }
            if (m === k || m === k.slice(-1))
                m = "line"
            else if (!MOTIONS.has(m) && !OBJECT.test(m))
                return "bad"
            else if (ARGS.has(m)) {
                if (i >= t.length)
                    return "more"
                cmd.marg = t[i]
            }
            cmd.motion = m
            cmd.count2 = c2 ? parseInt(c2, 10) : 0
            return cmd
        }
        return MOTIONS.has(k) || NORMAL.has(k) ? cmd : "bad"
    }

    /*  ==== COMMAND EXECUTION ====  */

    /*  execute a parsed normal mode command  */
    private exec (c: Cmd) {
        const n     = Math.max(1, c.count) * Math.max(1, c.count2)
        const given = c.count > 0 || c.count2 > 0
        if (this.mode === "visual" || this.mode === "vline") {
            this.execVisual(c, n, given)
            return
        }
        const v = this.value
        const o = this.off

        /*  a change is recorded for "." until it is finished  */
        const chg = (fn: () => void) => {
            this.change    = c.tokens.slice()
            this.recChange = true
            fn()
            if (this.mode !== "insert" && this.mode !== "replace") {
                this.lastChange = this.change
                this.recChange  = false
            }
        }
        if (OPERATORS.has(c.op)) {
            if (c.op === "y")
                this.operate(c.op, c.motion, c.marg, n, given, c.reg)
            else
                chg(() => this.operate(c.op, c.motion, c.marg, n, given, c.reg))
            return
        }
        switch (c.op) {
            case "x": case "<Del>": chg(() => this.operate("d", "l", "", n, given, c.reg)); return
            case "X":               chg(() => this.operate("d", "h", "", n, given, c.reg)); return
            case "D":               chg(() => this.operate("d", "$", "", n, given, c.reg)); return
            case "C":               chg(() => this.operate("c", "$", "", n, given, c.reg)); return
            case "s":               chg(() => this.operate("c", "l", "", n, given, c.reg)); return
            case "S":               chg(() => this.operate("c", "line", "", n, given, c.reg)); return
            case "Y":               this.operate("y", "line", "", n, given, c.reg); return
            case "p": case "P":     chg(() => this.put(c.reg, n, c.op === "P")); return
            case "r":               chg(() => this.replaceChars(c.arg, n)); return
            case "~":               chg(() => this.toggleCase(n)); return
            case "<C-a>":           chg(() => this.increment(n)); return
            case "<C-x>":           chg(() => this.increment(-n)); return
            case "&":
                chg(() => {
                    if (this.lastSub)
                        this.substitute(lineNo(v, o), lineNo(v, o), "\u0001", `${this.lastSub.pat}\u0001${this.lastSub.rep}\u0001`)
                })
                return
            case "J": case "gJ":
                chg(() => {
                    this.begin()
                    this.join(lineNo(v, o), Math.max(2, n), c.op === "J")
                    this.end()
                })
                return
            case "i": case "a": case "I": case "A": case "gI": case "gi": case "o": case "O":
                chg(() => {
                    if (c.op === "a")
                        this.off = o < lineEnd(v, o) ? this.ops.next(v, o) : o
                    else if (c.op === "I")
                        this.off = firstNonBlank(v, o)
                    else if (c.op === "gI")
                        this.off = lineStart(v, o)
                    else if (c.op === "A")
                        this.off = lineEnd(v, o)
                    else if (c.op === "gi")
                        this.off = Math.min(this.lastInsert, v.length)
                    this.begin()
                    if (c.op === "o") {
                        const e = lineEnd(v, o)
                        this.replace(e, e, "\n")
                        this.off = e + 1
                    }
                    else if (c.op === "O") {
                        const s = lineStart(v, o)
                        this.replace(s, s, "\n")
                        this.off = s
                    }
                    this.enterInsert(n, c.op === "o" || c.op === "O")
                })
                return
            case "R":
                chg(() => {
                    this.begin()
                    this.enterInsert(n, false)
                    this.mode = "replace"
                })
                return
            case "u":     this.undo(n); return
            case "<C-r>": this.redo(n); return
            case ".":     this.dot(c); return
            case "v": case "V":
                this.mode    = c.op === "v" ? "visual" : "vline"
                this.anchor  = o
                this.message = ""
                return
            case "gv":
                if (this.lastVisual) {
                    this.mode   = this.lastVisual.mode
                    this.anchor = Math.min(this.lastVisual.anchor, v.length)
                    this.off    = this.clampLine(v, Math.min(this.lastVisual.off, v.length))
                }
                return
            case "<C-v>":
                this.fail("visual block mode is not supported")
                return
            case ":":
                this.openCmd(":", given ? (n > 1 ? `.,.+${n - 1}` : ".") : "")
                return
            case "/": case "?":
                this.openCmd(c.op, "")
                return
            case "m":
                if (/^[a-zA-Z]$/.test(c.arg))
                    this.marks.set(c.arg, o)
                return
            case "q":
                this.macroRecord(c.arg)
                return
            case "@":
                this.macroPlay(c.arg, n)
                return
            case "ZZ": this.runHost("x"); return
            case "ZQ": this.runHost("q!"); return
            case "<C-g>": this.runHost("file"); return
            case "<C-c>":
                this.say("Type  :qa!  and press <Enter> to abandon all changes and exit Vim")
                return
            case "<C-d>": case "<C-u>": case "<C-f>": case "<C-b>":
            case "<PageDown>": case "<PageUp>": case "<C-e>": case "<C-y>":
                this.scroll(c.op, n, given)
                return
            case "zz": case "zt": case "zb": case "z.": case "z<CR>": case "z-": case "<C-l>":
                return
        }
        const m = this.motion(c.op, c.arg, n, given, false)
        if (m)
            this.go(m, JUMPS.has(c.op))
        else
            this.failed = true
    }

    /*  execute a parsed visual mode command  */
    private execVisual (c: Cmd, n: number, given: boolean) {
        const k = c.op
        const v = this.value
        if (MOTIONS.has(k)) {
            const m = this.motion(k, c.arg, n, given, false)
            if (m)
                this.go(m, JUMPS.has(k))
            else
                this.failed = true
            return
        }
        if (OBJECT.test(k)) {
            const r = this.object(k, n)
            if (r) {
                this.anchor = r.start
                this.off    = r.end > r.start ? this.ops.previous(v, r.end) : r.start
                if (r.linewise)
                    this.mode = "vline"
            }
            return
        }
        switch (k) {
            case "<Esc>": case "<C-c>":
                this.leaveVisual()
                return
            case "v": case "V": {
                const mode = k === "v" ? "visual" : "vline"
                if (this.mode === mode)
                    this.leaveVisual()
                else
                    this.mode = mode
                return
            }
            case "<C-v>":
                this.fail("visual block mode is not supported")
                return
            case "o": case "O":
                [ this.anchor, this.off ] = [ this.off, this.anchor ]
                return
            case "gv":
                return
            case ":":
                this.leaveVisual()
                this.openCmd(":", "'<,'>")
                return
            case "/": case "?":
                this.openCmd(k, "")
                return
        }

        /*  operators act on the selection at once  */
        const r     = this.selRange()
        const lines = { start: lineStart(v, r.start), end: lineEndNl(v, Math.max(r.start, r.end - 1)), linewise: true }
        const vline = this.mode === "vline"
        this.leaveVisual()

        /*  a change is recorded for "." with a selection of the same extent from the cursor  */
        this.change    = [ ...this.selKeys(r, vline), ...c.tokens ]
        this.recChange = k !== "y" && k !== "Y"
        switch (k) {
            case "d": case "x": case "<Del>": this.apply("d", r, c.reg); break
            case "X": case "D":               this.apply("d", lines, c.reg); break
            case "y":                         this.apply("y", r, c.reg); break
            case "Y":                         this.apply("y", lines, c.reg); break
            case "c": case "s":               this.apply("c", r, c.reg); break
            case "C": case "S": case "R":     this.apply("c", lines, c.reg); break
            case ">": case "<":               this.apply(k, lines, c.reg, n); break
            case "~":                         this.apply("g~", r, c.reg); break
            case "u":                         this.apply("gu", r, c.reg); break
            case "U":                         this.apply("gU", r, c.reg); break
            case "J": case "gJ": {
                const l1 = lineNo(v, r.start), l2 = lineNo(v, Math.max(r.start, r.end - 1))
                this.begin()
                this.join(l1, Math.max(2, l2 - l1 + 1), k === "J")
                this.end()
                break
            }
            case "r": {
                const ch = c.arg === "<Tab>" ? "\t" : c.arg
                if (!isText(ch) || ch.startsWith("\u0000"))
                    break
                this.begin()
                let out = ""
                for (let i = r.start; i < r.end; i = this.ops.next(v, i))
                    out += v[i] === "\n" ? "\n" : ch
                this.replace(r.start, r.end, out)
                this.off = this.clampLine(this.value, r.start)
                this.end()
                break
            }
            case "p": case "P": {
                const reg = this.getReg(c.reg)
                if (!reg) {
                    this.fail(`E353: Nothing in register ${c.reg || "\""}`)
                    break
                }
                this.begin()

                /*  a linewise selection up to the text end lacks its final newline  */
                const old  = v.slice(r.start, r.end)
                const tail = r.linewise && !old.endsWith("\n")
                this.setReg("", tail ? old + "\n" : old, r.linewise, "delete")
                let text = r.linewise
                    ? (reg.linewise ? reg.text : reg.text + "\n")
                    : (reg.linewise ? "\n" + reg.text : reg.text)
                if (tail)
                    text = text.slice(0, -1)
                this.replace(r.start, r.end, text)
                this.off = this.clampLine(this.value, r.start + (r.linewise || !reg.linewise ? 0 : 1))
                this.end()
                break
            }
            case "I":
                this.begin()
                this.off = vline ? firstNonBlank(v, r.start) : r.start
                this.enterInsert(1, false)
                break
            case "A":
                this.begin()
                this.off = vline ? lineEnd(v, Math.max(r.start, r.end - 1)) : Math.min(r.end, lineEnd(v, Math.max(r.start, r.end - 1)))
                this.enterInsert(1, false)
                break
        }
        if (this.recChange && this.mode !== "insert") {
            this.lastChange = this.change
            this.recChange  = false
        }
    }

    /*  the keys re-creating a visual selection of the same extent from the cursor (for ".")  */
    private selKeys (r: Range, vline: boolean) {
        const v    = this.value
        const e    = Math.max(r.start, r.end - 1)
        const dl   = lineNo(v, e) - lineNo(v, r.start)
        const keys = [ vline ? "V" : "v" ]
        if (dl > 0)
            keys.push(...String(dl), "j")
        if (vline)
            return keys
        if (v[e] === "\n")
            keys.push("$")
        else {
            let n = 0
            for (let i = dl > 0 ? lineStart(v, e) : r.start; i < e; i = this.ops.next(v, i))
                n++
            if (dl > 0)
                keys.push("0")
            if (n > 0)
                keys.push(...String(n), "l")
        }
        return keys
    }

    /*  ==== MOTIONS AND TEXT OBJECTS ====  */

    /*  the target of a motion from the cursor (with "op" for an operator-pending motion)  */
    private motion (k: string, arg: string, n: number, given: boolean, op: boolean): Motion | null {
        const v     = this.value
        const o     = this.off
        const ls    = lineStart(v, o)
        const le    = lineEnd(v, o)
        const ex    = (to: number): Motion => ({ to, linewise: false, inclusive: false })
        const inc   = (to: number): Motion => ({ to, linewise: false, inclusive: true })
        const lines = (to: number): Motion => ({ to, linewise: true,  inclusive: false })
        switch (k) {
            case "h": case "<Left>": case "<BS>": case "<C-h>": {
                if (o <= ls)
                    return null
                let p = o
                for (let i = 0; i < n && p > ls; i++)
                    p = this.ops.previous(v, p)
                return ex(p)
            }
            case "l": case "<Right>": case " ": {
                let p = o
                for (let i = 0; i < n && p < le; i++)
                    p = this.ops.next(v, p)
                if (!op)
                    p = Math.min(p, this.lastChar(v, o))
                return p === o ? null : ex(p)
            }
            case "j": case "<Down>": case "<C-n>": case "<C-j>":
            case "k": case "<Up>":   case "<C-p>": {
                const down = k === "j" || k === "<Down>" || k === "<C-n>" || k === "<C-j>"
                const l    = lineNo(v, o)
                const t    = down ? Math.min(lastLine(v), l + n) : Math.max(0, l - n)
                if (t === l)
                    return null
                return { to: this.column(v, t, this.want), linewise: true, inclusive: false, vertical: true }
            }
            case "+": case "<CR>": case "-": case "_": {
                const t = lineNo(v, o) + (k === "_" ? n - 1 : k === "-" ? -n : n)
                if (t < 0 || t > lastLine(v))
                    return null
                return lines(firstNonBlank(v, lineAt(v, t)))
            }
            case "0": case "<Home>":
                return ex(ls)
            case "^":
                return ex(firstNonBlank(v, o))
            case "$": case "<End>": case "g_": {
                const s = lineAt(v, Math.min(lastLine(v), lineNo(v, o) + n - 1))
                let e = lineEnd(v, s)
                if (k === "g_") {
                    while (e > s && isSpace(v[e - 1]))
                        e--
                    return inc(e > s ? this.ops.previous(v, e) : s)
                }
                return { to: op ? e : (e > s ? this.ops.previous(v, e) : s), linewise: false, inclusive: false, want: Infinity }
            }
            case "|":
                return ex(Math.min(ls + n - 1, this.lastChar(v, o)))
            case "w": case "W": case "e": case "E": case "b": case "B": case "ge": case "gE":
                return this.wordMotion(k, n, op)
            case "G": case "gg": {
                const l = given ? Math.min(n - 1, lastLine(v)) : k === "G" ? lastLine(v) : 0
                return lines(firstNonBlank(v, lineAt(v, l)))
            }
            case "f": case "F": case "t": case "T": case ";": case ",":
                return this.findMotion(k, arg, n)
            case "%": {
                let i = o
                while (i < le && !"()[]{}".includes(v[i]))
                    i++
                if (i >= le)
                    return null
                const q = matchPair(v, i)
                return q < 0 ? null : inc(q)
            }
            case "}": case "{":
                return this.paragraphMotion(k === "}", n)
            case "n": case "N": case "*": case "#":
                return this.searchMotion(k, n)
            case "`": case "'": {
                const p = this.marks.get(arg === "`" ? "'" : arg)
                if (p === undefined) {
                    this.fail("E20: Mark not set")
                    return null
                }
                const q = Math.min(p, v.length)
                return k === "`" ? ex(q) : lines(firstNonBlank(v, q))
            }
        }
        return null
    }

    /*  the word motions "w", "W", "e", "E", "b", "B", "ge", and "gE"  */
    private wordMotion (k: string, n: number, op: boolean): Motion | null {
        const v   = this.value
        const o   = this.off
        const big = k === "W" || k === "E" || k === "B" || k === "gE"
        let p = o
        if (k === "w" || k === "W") {
            let q = o
            for (let i = 0; i < n && p < v.length; i++) {
                q = p
                p = wordFwd(v, p, big)
            }
            if (p === o)
                return null

            /*  "dw" on the last word of a line stops at its end  */
            if (op && lineNo(v, p) > lineNo(v, q) && !emptyAt(v, q))
                p = lineEnd(v, q)
            return { to: p, linewise: false, inclusive: false }
        }
        const step = k === "e" || k === "E" ? wordEnd : k === "b" || k === "B" ? wordBack : wordEndBack
        for (let i = 0; i < n; i++) {
            const q = step(v, p, big)
            if (q === p)
                break
            p = q
        }
        return p === o ? null : { to: p, linewise: false, inclusive: k !== "b" && k !== "B" }
    }

    /*  the character find motions "f", "F", "t", "T", ";", and ","  */
    private findMotion (k: string, arg: string, n: number): Motion | null {
        const v = this.value
        const o = this.off
        let cmd = k
        let ch  = arg === "<Tab>" ? "\t" : arg
        const repeat = k === ";" || k === ","
        if (repeat) {
            if (!this.lastFind)
                return null
            ch  = this.lastFind.ch
            cmd = this.lastFind.cmd
            if (k === ",")
                cmd = cmd === cmd.toLowerCase() ? cmd.toUpperCase() : cmd.toLowerCase()
        }
        else if (isText(ch) && !ch.startsWith("\u0000"))
            this.lastFind = { cmd: k, ch }
        else
            return null
        const fwd  = cmd === "f" || cmd === "t"
        const till = cmd === "t" || cmd === "T"
        const ls   = lineStart(v, o)
        const le   = lineEnd(v, o)
        let p = o
        for (let i = 0; i < n; i++) {
            const skip  = i === 0 && repeat && till ? 2 : 1
            const start = fwd ? p + skip : p - skip
            if (start < 0)
                return null
            const q = fwd ? v.indexOf(ch, start) : v.lastIndexOf(ch, start)
            if (q < 0 || (fwd ? q >= le : q < ls))
                return null
            p = q
        }
        if (till)
            p = fwd ? this.ops.previous(v, p) : p + ch.length
        return { to: p, linewise: false, inclusive: fwd }
    }

    /*  the paragraph motions "}" and "{"  */
    private paragraphMotion (fwd: boolean, n: number): Motion | null {
        const v    = this.value
        const last = lastLine(v)
        let l = lineNo(v, this.off)
        for (let i = 0; i < n && (fwd ? l < last : l > 0); i++) {
            while (fwd ? l < last : l > 0) {
                if (!isEmpty(v, l))
                    break
                l += fwd ? 1 : -1
            }
            while (fwd ? l < last : l > 0) {
                l += fwd ? 1 : -1
                if (isEmpty(v, l))
                    break
            }
        }
        const to = isEmpty(v, l) ? lineAt(v, l) : fwd ? v.length : 0
        return to === this.off ? null : { to, linewise: false, inclusive: false }
    }

    /*  the search motions "n", "N", "*", and "#"  */
    private searchMotion (k: string, n: number): Motion | null {
        let p = this.off
        if (k === "*" || k === "#") {
            const [ w, s ] = this.wordUnder()
            if (!w) {
                this.fail("E348: No string under cursor")
                return null
            }
            this.search   = { pattern: `\\<${escapeVim(w)}\\>`, forward: k === "*" }
            this.hlsearch = true
            p = s
        }
        if (!this.search) {
            this.fail("E35: No previous regular expression")
            return null
        }
        const fwd = k === "N" ? !this.search.forward : k === "n" ? this.search.forward : k === "*"
        this.say((fwd ? "/" : "?") + this.search.pattern)
        for (let i = 0; i < n; i++) {
            const q = this.find(this.search.pattern, p, fwd)
            if (q === null)
                return null
            p = q
        }
        return { to: p, linewise: false, inclusive: false }
    }

    /*  the offset on a line closest to a wanted column  */
    private column (v: string, line: number, want: number) {
        const s = lineAt(v, line)
        const e = lineEnd(v, s)
        if (e === s)
            return s
        const t = Math.min(s + want, this.ops.previous(v, e))
        return this.ops.next(v, this.ops.previous(v, t)) === t ? t : this.ops.previous(v, t)
    }

    /*  move the cursor by a motion  */
    private go (m: Motion, jump: boolean) {
        if (jump)
            this.marks.set("'", this.off)
        this.off = this.clampLine(this.value, Math.min(m.to, this.value.length))
        if (m.want !== undefined)
            this.want = m.want
        else if (!m.vertical)
            this.want = this.off - lineStart(this.value, this.off)
    }

    /*  the keyword under or after the cursor and its start (for "*" and "#")  */
    private wordUnder (): [ string, number ] {
        const v = this.value
        let s = this.off
        const e = lineEnd(v, s)
        while (s < e && cls(v[s]) !== 2)
            s++
        if (s >= e)
            return [ "", s ]
        while (s > 0 && cls(v[s - 1]) === 2)
            s--
        let t = s
        while (t < e && cls(v[t]) === 2)
            t++
        return [ v.slice(s, t), s ]
    }

    /*  the text objects "iw", "aw", "i\"", "a(", "ip", etc.  */
    private object (k: string, n: number): Range | null {
        const v     = this.value
        const o     = this.off
        const inner = k[0] === "i"
        const t     = k[1]
        const ls    = lineStart(v, o)
        const le    = lineEnd(v, o)
        const outer = (s: number, e: number): Range => {
            let e2 = e
            while (e2 < le && isSpace(v[e2]))
                e2++
            if (e2 > e)
                e = e2
            else
                while (s > ls && isSpace(v[s - 1]))
                    s--
            return { start: s, end: e, linewise: false }
        }
        if (t === "w" || t === "W") {
            if (le === ls)
                return null
            const big = t === "W"
            const c   = cls(v[o], big)
            let s = o, e = o
            while (s > ls && cls(v[s - 1], big) === c)
                s--
            while (e < le && cls(v[e], big) === c)
                e++
            for (let i = 1; i < n && e < le; i++) {
                const c2 = cls(v[e], big)
                while (e < le && cls(v[e], big) === c2)
                    e++
            }
            if (inner)
                return { start: s, end: e, linewise: false }
            if (c === 0) {
                const c2 = cls(v[e], big)
                while (e < le && c2 !== 0 && cls(v[e], big) === c2)
                    e++
                return { start: s, end: e, linewise: false }
            }
            return outer(s, e)
        }
        if (t === "\"" || t === "'" || t === "`") {
            const qs: number[] = []
            for (let i = ls; i < le; i++)
                if (v[i] === t && v[i - 1] !== "\\")
                    qs.push(i)
            let pair: [ number, number ] | null = null
            for (let i = 0; i + 1 < qs.length && !pair; i += 2)
                if (qs[i] <= o && o <= qs[i + 1])
                    pair = [ qs[i], qs[i + 1] ]
            for (let i = 0; i + 1 < qs.length && !pair; i += 2)
                if (qs[i] > o)
                    pair = [ qs[i], qs[i + 1] ]
            if (!pair)
                return null
            return inner ? { start: pair[0] + 1, end: pair[1], linewise: false } : outer(pair[0], pair[1] + 1)
        }
        if (t === "p") {
            const last  = lastLine(v)
            const empty = isEmpty(v, lineNo(v, o))
            let a = lineNo(v, o), b = a
            while (a > 0 && isEmpty(v, a - 1) === empty)
                a--
            while (b < last && isEmpty(v, b + 1) === empty)
                b++
            if (!inner)
                while (b < last && isEmpty(v, b + 1) !== empty)
                    b++
            return { start: lineAt(v, a), end: lineEndNl(v, lineAt(v, b)), linewise: true }
        }
        const pair = PAIRS[t]
        return pair ? this.pairObject(pair, n, inner) : null
    }

    /*  the bracket text objects "i(", "a)", "iB", "a<", etc.  */
    private pairObject ([ open, close ]: [ string, string ], n: number, inner: boolean): Range | null {
        const v = this.value
        const o = this.off
        let a = o
        for (let i = 0; i < n; i++) {
            let depth = 0
            let j = i === 0 ? a : a - 1
            for (; j >= 0; j--) {
                if (v[j] === close && !(i === 0 && j === o))
                    depth++
                else if (v[j] === open) {
                    if (depth === 0)
                        break
                    depth--
                }
            }
            if (j < 0)
                return null
            a = j
        }
        let b = -1
        let depth = 0
        for (let j = a; j < v.length && b < 0; j++) {
            if (v[j] === open)
                depth++
            else if (v[j] === close && --depth === 0)
                b = j
        }
        if (b < 0)
            return null
        if (!inner)
            return { start: a, end: b + 1, linewise: false }
        let s = a + 1, e = b
        if (v[s] === "\n")
            s++
        const lb = lineStart(v, b)
        if (lb > s && v.slice(lb, b).trim() === "")
            e = lb
        return { start: s, end: Math.max(s, e), linewise: false }
    }

    /*  the range of a motion, with the exclusive/linewise rules of Vim  */
    private rangeOf (m: Motion): Range {
        const v = this.value
        const s = Math.min(this.off, m.to)
        const e = Math.max(this.off, m.to)
        if (m.linewise)
            return { start: lineStart(v, s), end: lineEndNl(v, e), linewise: true }
        if (m.inclusive)
            return { start: s, end: Math.min(v.length, this.ops.next(v, e)), linewise: false }
        if (e > s && e === lineStart(v, e) && lineNo(v, e) > lineNo(v, s)) {
            if (s <= firstNonBlank(v, s))
                return { start: lineStart(v, s), end: e, linewise: true }
            return { start: s, end: e - 1, linewise: false }
        }
        return { start: s, end: e, linewise: false }
    }

    /*  the range of "n" whole lines from the cursor  */
    private lineRange (n: number): Range {
        const v = this.value
        const l = lineNo(v, this.off)
        const e = Math.min(lastLine(v), l + n - 1)
        return { start: lineAt(v, l), end: lineEndNl(v, lineAt(v, e)), linewise: true }
    }

    /*  the current visual selection range  */
    private selRange (): Range {
        const v = this.value
        const a = Math.min(this.anchor, this.off)
        const b = Math.max(this.anchor, this.off)
        if (this.mode === "vline")
            return { start: lineStart(v, a), end: lineEndNl(v, b), linewise: true }

        /*  after "$" the selection includes the line end (with its newline)  */
        const end = b < v.length ? this.ops.next(v, b) : b
        return { start: a, end: b === this.off && this.want === Infinity ? Math.max(end, lineEndNl(v, b)) : end, linewise: false }
    }

    /*  leave visual mode, remembering the selection for "'<", "'>", and "gv"  */
    private leaveVisual () {
        const r = this.selRange()
        this.marks.set("<", r.start)
        this.marks.set(">", Math.max(r.start, r.end - 1))
        this.lastVisual = { mode: this.mode, anchor: this.anchor, off: this.off }
        this.mode = "normal"
        this.off  = this.clampLine(this.value, this.off)
    }

    /*  ==== OPERATORS ====  */

    /*  apply an operator onto the range of a motion or text object  */
    private operate (op: string, key: string, marg: string, n: number, given: boolean, reg: string) {
        const v = this.value
        const o = this.off
        let r: Range | null = null
        if (key === "line")
            r = this.lineRange(n)
        else if (OBJECT.test(key))
            r = this.object(key, n)
        else if (op === "c" && (key === "w" || key === "W") && cls(v[o]) !== 0) {

            /*  "cw" on a word acts like "ce", but stays on the current word  */
            const big = key === "W"
            let p = o
            while (p + 1 < v.length && cls(v[p + 1], big) === cls(v[p], big))
                p++
            for (let i = 1; i < n; i++)
                p = wordEnd(v, p, big)
            r = { start: o, end: Math.min(v.length, this.ops.next(v, p)), linewise: false }
        }
        else {
            const m = this.motion(key, marg, n, given, true)
            if (m)
                r = this.rangeOf(m)
        }
        if (r)
            this.apply(op, r, reg)
        else if (op === "c" && key === "l" && lineEnd(v, o) === o) {

            /*  "cl" resp. "s" on an empty line just starts inserting  */
            this.begin()
            this.enterInsert(1, false)
        }
    }

    /*  apply an operator onto a range (with "n" as the shift count)  */
    private apply (op: string, r: Range, reg: string, n = 1) {
        const v       = this.value
        const text    = v.slice(r.start, r.end)
        const regText = r.linewise && !text.endsWith("\n") ? text + "\n" : text
        const nlines  = r.linewise ? regText.split("\n").length - 1 : 0
        if (op === "y") {
            this.setReg(reg, regText, r.linewise, "yank")
            if (nlines > 2)
                this.say(`${nlines} lines yanked`)
            if (!r.linewise || lineNo(v, r.start) !== lineNo(v, this.off))
                this.off = this.clampLine(v, r.start)
            return
        }
        this.begin()
        if (op === "d") {
            this.setReg(reg, regText, r.linewise, "delete")
            if (r.linewise && r.end === v.length && !text.endsWith("\n") && r.start > 0) {
                this.replace(r.start - 1, r.end, "")
                this.off = firstNonBlank(this.value, r.start - 1)
            }
            else {
                this.replace(r.start, r.end, "")
                this.off = r.linewise ? firstNonBlank(this.value, r.start) : r.start
            }
            this.off = this.clampLine(this.value, Math.min(this.off, this.value.length))
            if (nlines > 2)
                this.say(`${nlines} fewer lines`)
        }
        else if (op === "c") {
            this.setReg(reg, regText, r.linewise, "delete")
            this.replace(r.start, r.end, r.linewise && text.endsWith("\n") ? "\n" : "")
            this.off = r.start
            this.enterInsert(1, false)
            return
        }
        else if (op === ">" || op === "<") {
            const l1 = lineNo(v, r.start)
            const l2 = lineNo(v, Math.max(r.start, r.end - 1))
            const ls = v.split("\n")
            for (let l = l1; l <= l2; l++)
                for (let i = 0; i < n; i++)
                    ls[l] = op === ">" ? (ls[l] !== "" ? "\t" + ls[l] : ls[l]) : ls[l].replace(/^(\t| {1,8})/, "")
            this.setText(ls.join("\n"))
            this.off = firstNonBlank(this.value, lineAt(this.value, l1))
            if (l2 - l1 + 1 > 2)
                this.say(`${l2 - l1 + 1} lines ${op}ed ${n} time${n > 1 ? "s" : ""}`)
        }
        else {
            const t = op === "gu" ? text.toLowerCase() : op === "gU" ? text.toUpperCase() : swapCase(text)
            this.replace(r.start, r.end, t)
            this.off = this.clampLine(this.value, r.start)
        }
        this.want = this.off - lineStart(this.value, this.off)
        this.end()
    }

    /*  ==== SIMPLE CHANGES ====  */

    /*  put a register after or before the cursor ("p" and "P")  */
    private put (reg: string, n: number, before: boolean) {
        const r = this.getReg(reg)
        if (!r) {
            this.fail(`E353: Nothing in register ${reg || "\""}`)
            return
        }
        if (r.text.length * n > 100_000_000) {
            this.fail("E1240: Resulting text too long")
            return
        }
        const v    = this.value
        const o    = this.off
        const text = r.text.repeat(n)
        this.begin()
        if (r.linewise) {
            let at = lineStart(v, o)
            let ins = text
            if (!before) {
                const e = lineEnd(v, o)
                if (e === v.length) {
                    at  = e
                    ins = "\n" + text.slice(0, -1)
                }
                else
                    at = e + 1
            }
            this.replace(at, at, ins)
            this.off = firstNonBlank(this.value, ins.startsWith("\n") ? at + 1 : at)
        }
        else {
            const at = before || lineEnd(v, o) === o ? o : this.ops.next(v, o)
            this.replace(at, at, text)
            this.off = text.includes("\n") ? at : Math.max(at, this.ops.previous(this.value, at + text.length))
        }
        this.end()
    }

    /*  replace the characters under the cursor ("r")  */
    private replaceChars (arg: string, n: number) {
        const ch = arg === "<Tab>" ? "\t" : arg === "<CR>" ? "\n" : arg
        if (!isText(ch) || ch.startsWith("\u0000"))
            return
        const v  = this.value
        const o  = this.off
        const le = lineEnd(v, o)
        let e = o
        for (let i = 0; i < n; i++) {
            if (e >= le)
                return
            e = this.ops.next(v, e)
        }
        this.begin()
        if (ch === "\n") {
            this.replace(o, e, "\n")
            this.off = o + 1
        }
        else {
            this.replace(o, e, ch.repeat(n))
            this.off = o + ch.length * (n - 1)
        }
        this.end()
    }

    /*  toggle the case of the characters under the cursor ("~")  */
    private toggleCase (n: number) {
        const v  = this.value
        const o  = this.off
        const le = lineEnd(v, o)
        let e = o
        for (let i = 0; i < n && e < le; i++)
            e = this.ops.next(v, e)
        if (e === o)
            return
        this.begin()
        this.replace(o, e, swapCase(v.slice(o, e)))
        this.off = this.clampLine(this.value, e)
        this.end()
    }

    /*  add to the number under or after the cursor ("<C-a>" and "<C-x>")  */
    private increment (n: number) {
        const v    = this.value
        const ls   = lineStart(v, this.off)
        const line = v.slice(ls, lineEnd(v, this.off))
        const col  = this.off - ls
        for (const m of line.matchAll(/-?\d+/g)) {
            const s = m.index
            const e = s + m[0].length
            if (e <= col)
                continue
            const out = String(BigInt(m[0]) + BigInt(n))
            this.begin()
            this.replace(ls + s, ls + e, out)
            this.off = ls + s + out.length - 1
            this.end()
            return
        }
    }

    /*  join lines, with or without inserting spaces ("J" and "gJ")  */
    private join (l: number, count: number, spaces: boolean) {
        let v = this.value
        const s0 = lineAt(v, l)
        let pos = -1
        for (let i = 1; i < count; i++) {
            const le = lineEnd(v, s0)
            if (le >= v.length)
                break
            let k = le + 1
            if (spaces)
                while (k < v.length && isSpace(v[k]))
                    k++
            const sep = spaces && k < v.length && v[k] !== "\n" && v[k] !== ")" && le > s0 && !isSpace(v[le - 1]) ? " " : ""
            v   = v.slice(0, le) + sep + v.slice(k)
            pos = le
        }
        if (pos < 0)
            return
        this.setText(v)
        this.off = this.clampLine(v, pos)
    }

    /*  move the cursor by lines, half pages, or pages (the scroll commands)  */
    private scroll (k: string, n: number, given: boolean) {
        const v      = this.value
        const half   = Math.max(1, Math.floor(this.height / 2))
        const page   = Math.max(1, this.height - 2)
        const amount = k === "<C-d>" || k === "<C-u>" ? (given ? n : half)
            : k === "<C-e>" || k === "<C-y>" ? n : page * n
        const down   = k === "<C-d>" || k === "<C-f>" || k === "<PageDown>" || k === "<C-e>"
        const l      = lineNo(v, this.off)
        const t      = Math.max(0, Math.min(lastLine(v), l + (down ? amount : -amount)))
        if (t === l)
            return
        if (k === "<C-e>" || k === "<C-y>")
            this.off = this.column(v, t, this.want)
        else {
            this.off  = firstNonBlank(v, lineAt(v, t))
            this.want = this.off - lineAt(v, t)
        }
    }

    /*  ==== INSERT MODE ====  */

    /*  enter insert mode, with a count and whether the count repeats on new lines  */
    private enterInsert (count: number, open: boolean) {
        this.mode      = "insert"
        this.insCount  = count
        this.insOpen   = open
        this.insTokens = []
        this.replaced  = []
        this.message   = ""
    }

    /*  leave insert mode, repeating the inserted keys for a count  */
    private leaveInsert () {
        if (this.insCount > 1) {
            const tokens = this.insTokens.filter((t) => t !== "<Esc>" && t !== "<C-c>" && t !== "<C-[>")
            for (let i = 1; i < this.insCount; i++) {
                if (this.insOpen)
                    this.insertKey("<CR>")
                for (const t of tokens)
                    this.insertKey(t)
            }
        }
        const v = this.value
        this.mode       = "normal"
        this.lastInsert = this.off
        if (this.off > lineStart(v, this.off))
            this.off = this.ops.previous(v, this.off)
        this.off  = this.clampLine(v, this.off)
        this.want = this.off - lineStart(v, this.off)
        this.end()
        if (this.recChange) {
            this.lastChange = this.change
            this.recChange  = false
        }
    }

    /*  perform an insert mode key ourselves (when replaying or not handled by the front end)  */
    private insertKey (t: string) {
        const v = this.value
        const o = this.off
        if (t.startsWith("\u0000")) {
            this.insertText(t.slice(1))
            return
        }
        if (isText(t)) {
            if (this.mode === "replace")
                this.overwrite(t)
            else
                this.insertText(t)
            return
        }
        switch (t) {
            case "<CR>": case "<C-j>": case "<C-m>":
                this.insertText("\n")
                break
            case "<Tab>": case "<C-i>":
                if (this.mode === "replace")
                    this.overwrite("\t")
                else
                    this.insertText("\t")
                break
            case "<BS>": case "<C-h>": {
                const r = this.mode === "replace" ? this.replaced.pop() : undefined
                if (r) {
                    this.replace(r.off, r.off + r.len, r.orig)
                    this.off = r.off
                }
                else if (o > 0) {
                    const p = this.ops.previous(v, o)
                    if (this.mode !== "replace")
                        this.replace(p, o, "")
                    this.off = p
                }
                break
            }
            case "<Del>":
                if (o < v.length)
                    this.replace(o, this.ops.next(v, o), "")
                break
            case "<C-w>": {
                const p = this.ops.wordStart(v, o)
                this.replace(p, o, "")
                this.off = p
                break
            }
            case "<C-u>": {
                const f = firstNonBlank(v, o)
                const p = o > f ? f : lineStart(v, o)
                this.replace(p, o, "")
                this.off = p
                break
            }
            case "<Left>":  this.off = o > lineStart(v, o) ? this.ops.previous(v, o) : o; break
            case "<Right>": this.off = o < lineEnd(v, o) ? this.ops.next(v, o) : o; break
            case "<Home>":  this.off = lineStart(v, o); break
            case "<End>":   this.off = lineEnd(v, o); break
            case "<Up>": case "<Down>":
                this.off = this.ops.vertical(v, o, t === "<Up>" ? -1 : 1)
                break
        }
    }

    /*  insert a text at the cursor and move the cursor behind it  */
    private insertText (text: string) {
        const o = this.off
        this.replace(o, o, text)
        this.off = o + text.length
    }

    /*  overwrite the character under the cursor (replace mode)  */
    private overwrite (ch: string) {
        const v = this.value
        const o = this.off
        const e = o < lineEnd(v, o) ? this.ops.next(v, o) : o
        this.replaced.push({ off: o, orig: v.slice(o, e), len: ch.length })
        this.replace(o, e, ch)
        this.off = o + ch.length
    }

    /*  ==== COMMAND LINE ====  */

    /*  open the command line for an Ex command or a search  */
    private openCmd (kind: string, text: string) {
        this.cmdFrom = this.mode
        this.mode    = "cmdline"
        this.cmdKind = kind
        this.cmdText = text
        this.cmdIdx  = -1
        this.message = ""
        this.error   = false
    }

    /*  execute a search command line ("/" and "?")  */
    private searchCmd (text: string) {
        const pattern = text || this.search?.pattern
        if (!pattern) {
            this.fail("E35: No previous regular expression")
            return
        }
        const forward = this.cmdKind === "/"
        this.search   = { pattern, forward }
        this.hlsearch = true
        this.say(this.cmdKind + pattern)
        const q = this.find(pattern, this.off, forward)
        if (q !== null)
            this.go({ to: q, linewise: false, inclusive: false }, true)
    }

    /*  find the next match of a pattern, wrapping around the text end  */
    private find (pattern: string, from: number, fwd: boolean): number | null {
        const re = toRegExp(pattern, this.icase(pattern))
        if (!re) {
            this.fail(`E486: Pattern not found: ${pattern}`)
            return null
        }
        const all = [ ...this.value.matchAll(re) ].map((m) => m.index)
        if (all.length === 0) {
            this.fail(`E486: Pattern not found: ${pattern}`)
            return null
        }
        if (fwd) {
            const q = all.find((i) => i > from)
            if (q !== undefined)
                return q
            this.fail("search hit BOTTOM, continuing at TOP", false)
            return all[0]
        }
        const q = all.findLast((i) => i < from)
        if (q !== undefined)
            return q
        this.fail("search hit TOP, continuing at BOTTOM", false)
        return all[all.length - 1]
    }

    /*  parse a line address like "12", ".", "$", "'a", or ".+3"  */
    private addr (s: string, i: number): [ number, number ] | null {
        const v    = this.value
        const rest = s.slice(i)
        let line: number | null = null
        let m = /^(\d+|\.|\$|'[a-zA-Z<>'])/.exec(rest)
        if (m) {
            if (m[1] === ".")
                line = lineNo(v, this.off)
            else if (m[1] === "$")
                line = lastLine(v)
            else if (m[1].startsWith("'")) {
                const p = this.marks.get(m[1][1])
                if (p === undefined)
                    return null
                line = lineNo(v, Math.min(p, v.length))
            }
            else
                line = parseInt(m[1], 10) - 1
        }
        let len = m ? m[0].length : 0
        m = /^([+-])(\d*)/.exec(rest.slice(len))
        if (m) {
            line = (line ?? lineNo(v, this.off)) + (m[1] === "+" ? 1 : -1) * (m[2] ? parseInt(m[2], 10) : 1)
            len += m[0].length
        }
        return line === null ? null : [ line, i + len ]
    }

    /*  execute an Ex command line  */
    private ex (input: string) {
        this.lastEx = input
        const v    = this.value
        const last = lastLine(v)
        let s      = input.replace(/^[\s:]+/, "")
        let from   = lineNo(v, this.off)
        let to     = from
        let ranged = false
        if (s.startsWith("%")) {
            from   = 0
            to     = last
            ranged = true
            s      = s.slice(1)
        }
        else {
            const a = this.addr(s, 0)
            if (a) {
                from = to = a[0]
                ranged = true
                let i = a[1]
                if (s[i] === "," || s[i] === ";") {
                    const b = this.addr(s, i + 1)
                    if (b) {
                        to = b[0]
                        i  = b[1]
                    }
                }
                s = s.slice(i)
            }
        }
        s = s.trim()
        if (from > to)
            [ from, to ] = [ to, from ]
        if (from < 0 || to > last) {
            this.fail("E16: Invalid range")
            return
        }
        if (s === "") {
            if (ranged)
                this.go({ to: firstNonBlank(v, lineAt(v, to)), linewise: true, inclusive: false }, true)
            return
        }
        const sub = /^(?:s|substitute)([^\w\s"|])(.*)$/.exec(s)
        if (sub) {
            this.substitute(from, to, sub[1], sub[2])
            return
        }
        const m     = /^([a-zA-Z]+|[<>&]+)(!?)\s*(.*)$/.exec(s)
        const name  = m ? m[1] : s
        const arg   = m ? m[3] : ""
        const lines = { start: lineAt(v, from), end: lineEndNl(v, lineAt(v, to)), linewise: true }
        switch (name) {
            case "d": case "de": case "del": case "delete":
                this.apply("d", lines, arg)
                return
            case "y": case "ya": case "yank": {
                const o = this.off
                this.apply("y", lines, arg)
                this.off = o
                return
            }
            case "j": case "join":
                this.begin()
                this.join(from, Math.max(2, to - from + 1), m?.[2] !== "!")
                this.end()
                return
            case "u": case "undo":
                this.undo(1)
                return
            case "red": case "redo":
                this.redo(1)
                return
            case "noh": case "nohl": case "nohlsearch":
                this.hlsearch = false
                return
            case "&": case "&&":
                if (this.lastSub)
                    this.substitute(from, to, "\u0001",
                        `${this.lastSub.pat}\u0001${this.lastSub.rep}\u0001${name === "&&" ? this.lastSub.flags : ""}`)
                return
            case "set": case "se":
                this.setOption(arg)
                return
            case "reg": case "registers": case "di": case "display":
                this.say([ ...this.regs.entries() ]
                    .map(([ k, r ]) => `"${k} ${JSON.stringify(r.text).slice(1, -1).slice(0, 29)}`).join("  ") || "no registers")
                return
        }
        if (/^[<>]+$/.test(name)) {
            this.apply(name[0], lines, "", name.length)
            return
        }
        this.runHost(s)
    }

    /*  pass an Ex command to the host and show its result  */
    private runHost (command: string) {
        const res = this.host(command)
        if (res === undefined)
            this.fail(`E492: Not an editor command: ${command}`)
        else if (res !== null) {
            if (/^E\d+:/.test(res))
                this.fail(res)
            else
                this.say(res)
        }
    }

    /*  set the options of ":set"  */
    private setOption (arg: string) {
        for (const opt of arg.split(/\s+/).filter((o) => o !== "")) {
            const on   = !opt.startsWith("no")
            const name = on ? opt : opt.slice(2)
            if (name === "hlsearch" || name === "hls")
                this.hlsearch = on
            else if (name === "ignorecase" || name === "ic")
                this.ignorecase = on
            else if (name === "smartcase" || name === "scs")
                this.smartcase = on
            else {
                this.fail(`E518: Unknown option: ${opt}`)
                return
            }
        }
    }

    /*  substitute a pattern on a line range (":s")  */
    private substitute (from: number, to: number, delim: string, body: string) {
        const [ p = "", rep = "", flags = "" ] = splitDelim(body, delim)
        const pat = p || this.search?.pattern || ""
        if (!pat) {
            this.fail("E35: No previous regular expression")
            return
        }
        if (flags.includes("c")) {
            this.fail("confirm flag \"c\" is not supported")
            return
        }
        this.lastSub  = { pat, rep, flags }
        this.search   = { pattern: pat, forward: true }
        this.hlsearch = true
        const icase = flags.includes("I") ? false : flags.includes("i") || this.icase(pat)
        const re    = toRegExp(pat, icase)
        if (!re) {
            this.fail(`E486: Pattern not found: ${pat}`)
            return
        }
        const once  = new RegExp(re.source, re.flags.replace("g", ""))
        const lines = this.value.split("\n")
        let subs = 0, changed = 0, lastL = -1
        for (let l = from; l <= to; l++) {
            let hit = false
            const out = lines[l].replace(flags.includes("g") ? re : once, (...args: unknown[]) => {
                subs++
                hit = true
                return expandRep(rep, args)
            })
            if (hit) {
                lines[l] = out
                changed++
                lastL = l
            }
        }
        if (subs === 0) {
            this.fail(`E486: Pattern not found: ${pat}`)
            return
        }

        /*  the "n" flag just reports the number of matches  */
        if (flags.includes("n")) {
            this.say(`${subs} match${subs > 1 ? "es" : ""} on ${changed} line${changed > 1 ? "s" : ""}`)
            return
        }
        this.begin()
        this.setText(lines.join("\n"))
        this.off = firstNonBlank(this.value, lineAt(this.value, lastL))
        this.end()
        if (subs > 2)
            this.say(`${subs} substitutions on ${changed} line${changed > 1 ? "s" : ""}`)
    }

    /*  ==== REPEATING, MACROS, AND UNDO ====  */

    /*  repeat the last change, optionally with a new count (".")  */
    private dot (c: Cmd) {
        let tokens = this.lastChange
        if (tokens.length === 0)
            return
        if (c.count > 0) {

            /*  the new count replaces the counts before and after the register and the operator  */
            const old  = tokens
            const skip = (i: number) => {
                if (/^[1-9]$/.test(old[i] ?? ""))
                    while (/^[0-9]$/.test(old[i] ?? ""))
                        i++
                return i
            }
            let i = skip(0)
            const head: string[] = []
            if (old[i] === "\"") {
                head.push(...old.slice(i, i + 2))
                i = skip(i + 2)
            }
            const len  = PREFIXES.has(old[i] ?? "") ? 2 : 1
            const cmd  = old.slice(i, i + len)
            const rest = OPERATORS.has(cmd.join("")) ? old.slice(skip(i + len)) : old.slice(i + len)
            tokens = [ ...head, ...String(c.count).split(""), ...cmd, ...rest ]
        }
        this.replay(tokens)
    }

    /*  replay key tokens, guarded against endless recursion and optionally aborted
        by a failing command (returning whether no command failed)  */
    private replay (tokens: string[], abort = false) {
        if (this.depth > 100)
            return false
        this.depth++
        this.failed = false
        for (const t of tokens) {
            this.feed(t, false)
            if (abort && this.failed)
                break
        }
        this.depth--
        return !this.failed
    }

    /*  start or stop recording a macro into a register ("q")  */
    private macroRecord (reg: string) {
        if (this.recording) {
            if (this.macro[this.macro.length - 1] === "q")
                this.macro.pop()
            this.macros.set(this.recording, this.macro)
            const text = this.macro.filter((t) => isText(t)).map((t) => t.startsWith("\u0000") ? t.slice(1) : t).join("")
            this.regs.set(this.recording, { text, linewise: false })
            this.recording = ""
            return
        }
        if (!/^[a-zA-Z0-9]$/.test(reg))
            return
        const lower = reg.toLowerCase()
        this.macro     = reg !== lower ? [ ...(this.macros.get(lower) ?? []) ] : []
        this.recording = lower
        this.message   = ""
    }

    /*  play a macro or the last Ex command ("@")  */
    private macroPlay (reg: string, n: number) {
        if (reg === ":") {
            for (let i = 0; i < n && this.lastEx; i++)
                this.ex(this.lastEx)
            return
        }
        const r = (reg === "@" ? this.lastMacro : reg).toLowerCase()
        if (!r)
            return
        this.lastMacro = r
        const tokens = this.macros.get(r) ?? [ ...(this.regs.get(r)?.text ?? "") ].map((c) => c === "\n" ? "<CR>" : c)
        for (let i = 0; i < n; i++)
            if (!this.replay(tokens, true))
                break
    }

    /*  open an undo step  */
    private begin () {
        this.undos.push({ value: this.value, off: this.off })
        if (this.undos.length > 1000)
            this.undos.shift()
        this.redoSave = this.redos
        this.redos    = []
    }

    /*  close an undo step, dropping it where nothing changed  */
    private end () {
        const top = this.undos[this.undos.length - 1]
        if (top && top.value === this.value) {
            this.undos.pop()
            this.redos = this.redoSave
        }
    }

    /*  undo up to "n" changes  */
    private undo (n: number) {
        let done = 0
        for (let i = 0; i < n && this.undos.length > 0; i++, done++) {
            const s = this.undos.pop()!
            this.redos.push({ value: this.value, off: s.off })
            this.value = s.value
            this.off   = s.off
        }
        if (done === 0) {
            this.say("Already at oldest change")
            return
        }
        this.emit(this.value)
        this.off = this.clampLine(this.value, Math.min(this.off, this.value.length))
        this.say(`${done} change${done > 1 ? "s" : ""}; before #${this.undos.length + 1}`)
    }

    /*  redo up to "n" undone changes  */
    private redo (n: number) {
        let done = 0
        for (let i = 0; i < n && this.redos.length > 0; i++, done++) {
            const s = this.redos.pop()!
            this.undos.push({ value: this.value, off: s.off })
            this.value = s.value
            this.off   = s.off
        }
        if (done === 0) {
            this.say("Already at newest change")
            return
        }
        this.emit(this.value)
        this.off = this.clampLine(this.value, Math.min(this.off, this.value.length))
        this.say(`${done} change${done > 1 ? "s" : ""}; after #${this.undos.length}`)
    }

    /*  ==== REGISTERS AND HELPERS ====  */

    /*  store a yanked or deleted text into a register and the unnamed and numbered ones  */
    private setReg (reg: string, text: string, linewise: boolean, kind: "yank" | "delete") {
        if (reg === "_")
            return
        let r: Reg = { text, linewise }
        if (/^[A-Z]$/.test(reg)) {
            const old = this.regs.get(reg.toLowerCase())

            /*  mixing a linewise and a charwise text makes the latter whole lines  */
            if (old) {
                const mix = old.linewise !== linewise
                r = { text: old.text + (mix && linewise ? "\n" : "") + text + (mix && old.linewise ? "\n" : ""),
                    linewise: old.linewise || linewise }
            }
            this.regs.set(reg.toLowerCase(), r)
        }
        else if (reg !== "" && reg !== "\"")
            this.regs.set(reg, r)
        else if (kind === "yank")
            this.regs.set("0", r)
        else
            this.regs.set(linewise || text.includes("\n") ? "1" : "-", r)
        this.macros.delete(reg.toLowerCase())
        if (reg === "+" || reg === "*")
            this.clip(text)
        this.regs.set("\"", r)
    }

    /*  the register of a name (the unnamed one for an empty name)  */
    private getReg (reg: string): Reg | undefined {
        return this.regs.get(reg === "" ? "\"" : reg.toLowerCase())
    }

    /*  replace a range of the text  */
    private replace (s: number, e: number, text: string) {
        this.setText(this.value.slice(0, s) + text + this.value.slice(e))
    }

    /*  set the entire text and emit it to the front end  */
    private setText (value: string) {
        this.value = value
        this.emit(value)
    }

    /*  show an informational message  */
    protected say (text: string) {
        this.message = text
        this.error   = false
    }

    /*  show an error message (aborting a replay, unless just a warning)  */
    protected fail (text: string, abort = true) {
        this.message = text
        this.error   = true
        if (abort)
            this.failed = true
    }
}

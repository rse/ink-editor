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

/*  the line geometry of a text and the text operations of the front end
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  line geometry of a text  */
export const lineStart = (v: string, o: number) => o <= 0 ? 0 : v.lastIndexOf("\n", o - 1) + 1
export const lineEnd   = (v: string, o: number) => { const e = v.indexOf("\n", o); return e < 0 ? v.length : e }
export const lineNo    = (v: string, o: number) => {
    let n = 0
    const to = Math.min(o, v.length)
    for (let i = v.indexOf("\n"); i >= 0 && i < to; i = v.indexOf("\n", i + 1))
        n++
    return n
}
export const lineAt    = (v: string, l: number) => {
    let s = 0
    for (let i = 0; i < l; i++) {
        const e = v.indexOf("\n", s)
        if (e < 0)
            break
        s = e + 1
    }
    return s
}

/*  conversion between an offset and a [ line, column ] cursor (column clamped to the line)  */
export const toCursor = (v: string, o: number): [ number, number ] => {
    const p = Math.min(o, v.length)
    return [ lineNo(v, p), p - lineStart(v, p) ]
}
export const toOffset = (v: string, [ l, c ]: [ number, number ]) => {
    const s = lineAt(v, l)
    return s + Math.max(0, Math.min(c, lineEnd(v, s) - s))
}

/*  the text operations which have to agree with the front end drawing and editing the text  */
export interface TextOps {
    /*  where the grapheme before resp. after an offset starts resp. ends  */
    previous  (v: string, o: number): number
    next      (v: string, o: number): number

    /*  the start of the word before an offset  */
    wordStart (v: string, o: number): number

    /*  the offset one row above or below  */
    vertical  (v: string, o: number, direction: 1 | -1): number
}

/*  character classes (words of letters and digits, identifiers also of underscores),
    and whether the line of an offset is blank  */
export const isWord  = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c)
export const isIdent = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
export const isSpace = (c: string | undefined) => c === " " || c === "\t"
export const isBlank = (v: string, o: number) => /^[ \t]*$/.test(v.slice(lineStart(v, o), lineEnd(v, o)))

/*  the end of the word at or after an offset, and the start of the word at or before it  */
export const wordEnd = (v: string, o: number, word = isWord) => {
    let i = o
    while (i < v.length && !word(v[i]))
        i++
    while (i < v.length && word(v[i]))
        i++
    return i
}
export const wordBegin = (v: string, o: number, word = isWord) => {
    let i = o
    while (i > 0 && !word(v[i - 1]))
        i--
    while (i > 0 && word(v[i - 1]))
        i--
    return i
}

/*  the blank line after resp. before the paragraph of an offset (paragraphs are separated by blank lines)  */
export const paragraphEnd = (v: string, o: number) => {
    let p = lineStart(v, o)
    while (p < v.length && isBlank(v, p))
        p = Math.min(lineEnd(v, p) + 1, v.length)
    while (p < v.length && !isBlank(v, p))
        p = Math.min(lineEnd(v, p) + 1, v.length)
    return p
}
export const paragraphBegin = (v: string, o: number) => {
    let p = lineStart(v, o)
    while (p > 0 && isBlank(v, p))
        p = lineStart(v, p - 1)
    while (p > 0 && !isBlank(v, p))
        p = lineStart(v, p - 1)
    return p
}

/*  a literal text as a regular expression, matched ignoring case without upper case letters  */
export const escapeRegExp  = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
export const literalRegExp = (text: string, icase = text === text.toLowerCase()) =>
    new RegExp(escapeRegExp(text), icase ? "gi" : "g")

/*  the matches of a literal text, the next one from an offset (wrapping around), and the previous
    one starting before an offset (wrapping around), with whether wrapping was necessary  */
export const findNext = (v: string, text: string, from: number, icase?: boolean) => {
    const re = literalRegExp(text, icase)
    re.lastIndex = Math.max(0, from)
    let m = re.exec(v)
    let wrapped = false
    if (m === null) {
        re.lastIndex = 0
        m = re.exec(v)
        wrapped = true
    }
    return m === null ? null : { match: [ m.index, m.index + m[0].length ] as [ number, number ], wrapped }
}
export const findPrevious = (v: string, text: string, before: number, icase?: boolean) => {
    const all = [ ...v.matchAll(literalRegExp(text, icase)) ].map((m) => [ m.index, m.index + m[0].length ] as [ number, number ])
    const hit = all.findLast((m) => m[0] < before)
    if (hit !== undefined)
        return { match: hit, wrapped: false }
    const last = all.at(-1)
    return last === undefined ? null : { match: last, wrapped: true }
}

/*  whether the line of an offset wraps into multiple rows  */
const isWrapped = (ops: TextOps, v: string, o: number) => {
    const s = lineStart(v, o)
    const e = lineEnd(v, o)
    const t = ops.vertical(v, s, 1)
    return t > s && t < e
}

/*  the goal column of a sequence of row moves (null for a wrapped line)  */
export const goalColumn = (ops: TextOps, v: string, o: number) =>
    isWrapped(ops, v, o) ? null : o - lineStart(v, o)

/*  the offset one row above or below, keeping the goal column between lines which are not wrapped  */
export const rowMove = (ops: TextOps, v: string, o: number, direction: 1 | -1, goal: number | null) => {
    let t = ops.vertical(v, o, direction)
    if (t !== o && goal !== null && lineNo(v, t) !== lineNo(v, o) && !isWrapped(ops, v, t)) {
        const s = lineStart(v, t)
        t = s + Math.min(goal, lineEnd(v, t) - s)
        if (ops.next(v, ops.previous(v, t)) !== t)
            t = ops.previous(v, t)
    }
    return t
}

/*  fill the paragraph of an offset to a column, keeping the offset at the same non-blank character
    (the replaced range and its new text, or null on a blank line)  */
export const fillParagraph = (v: string, o: number, column: number) => {
    if (isBlank(v, o))
        return null
    let start = lineStart(v, o)
    while (start > 0 && !isBlank(v, start - 1))
        start = lineStart(v, start - 1)
    let end = lineEnd(v, o)
    while (end < v.length && !isBlank(v, end + 1))
        end = lineEnd(v, end + 1)
    const old    = v.slice(start, end)
    const indent = /^[ \t]*/.exec(old)?.[0] ?? ""
    const lines: string[] = []
    let line = ""
    for (const w of old.split(/[ \t\n]+/).filter((x) => x !== "")) {
        if (line !== "" && indent.length + line.length + 1 + w.length > column) {
            lines.push(indent + line)
            line = w
        }
        else
            line = line === "" ? w : line + " " + w
    }
    if (line !== "")
        lines.push(indent + line)
    const text = lines.join("\n")
    let k = v.slice(start, o).replace(/[ \t\n]/g, "").length
    let p = 0
    while (p < text.length && k > 0) {
        if (!/[ \t\n]/.test(text[p]))
            k--
        p++
    }
    if (o < end && !/[ \t\n]/.test(v[o]))
        while (p < text.length && /[ \t\n]/.test(text[p]))
            p++
    return { start, end, text, off: start + p }
}


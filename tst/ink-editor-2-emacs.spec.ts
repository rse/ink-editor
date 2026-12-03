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

/*  terminal-free tests of the Emacs engine  */

/*  external dependencies (test suite)  */
import { describe, it }             from "mocha"
import * as chai                    from "chai"

/*  external dependencies  */
import { TextareaUtils }            from "better-ink-ui"

/*  internal dependencies  */
import { Emacs }                    from "../src/ink-editor-engine-emacs"
import type { EmacsFiles }          from "../src/ink-editor-engine-emacs"
import { toCursor }                 from "../src/ink-editor-text"
import type { TextOps }             from "../src/ink-editor-text"

/*  setup test suite infrastructure  */
chai.config.includeStack = true
const { expect } = chai

/*  the text operations of the Textarea, as supplied by the Editor widget  */
const textareaOps: TextOps = {
    previous:  TextareaUtils.previous,
    next:      TextareaUtils.next,
    wordStart: TextareaUtils.wordStart,
    vertical:  (v, o, direction) => {
        const cursor = TextareaUtils.cursor(v, o)
        const rows   = TextareaUtils.rows({ value: v, width: 80, cursor })
        return TextareaUtils.vertical({ value: v, rows, cursor, direction })
    }
}

/*  feed the keys of a case into a fresh engine, one key press at a time
    (with "{...}" for named keys like "{C-x}", "{M-f}", or "{RET}")  */
const run = (text: string, keys: string, files?: EmacsFiles) => {
    const emacs = new Emacs(text, textareaOps)
    if (files)
        emacs.files = files
    for (const token of keys.match(/\{[^}]+\}|./gsu) ?? [])
        emacs.keys([ token.length > 2 && token.startsWith("{") ? token.slice(1, -1) : token ])
    return emacs
}

/*  a test case: name, initial text, keys, expected text, and optional expected cursor  */
type Case = [ string, string, string, string, [ number, number ]? ]
const fill = (n: number) => Array(n).fill("word").join(" ")
const cases: Case[] = [
    /*  motion  */
    [ "C-f C-b",                "abc",              "{C-f}{C-f}{C-b}X",                     "aXbc",              [ 0, 2 ] ],
    [ "C-a C-e",                "abc\ndef",         "{C-n}{C-e}X{C-a}Y",                    "abc\nYdefX" ],
    [ "C-n goal column",        "abcdef\nab\nabcdef", "{C-e}{C-b}{C-n}{C-n}X",              "abcdef\nab\nabcdeXf", [ 2, 6 ] ],
    [ "M-f M-b",                "foo bar baz",      "{M-f}{M-f}{M-b}X",                     "foo Xbar baz" ],
    [ "M-< M->",                "abc\ndef",         "{M->}X{M-<}Y",                         "Yabc\ndefX" ],
    [ "M-g g",                  "1\n2\n3",          "{M-g}g3{RET}X",                        "1\n2\nX3" ],
    [ "C-<down> paragraph",     "a\nb\n\nc",        "{C-<down>}X",                          "a\nb\nX\nc" ],
    [ "ESC as Meta",            "foo bar",          "{ESC}fX",                              "fooX bar" ],

    /*  prefix arguments  */
    [ "C-u 3 C-d",              "abcdef",           "{C-u}3{C-d}",                          "def" ],
    [ "M-3 C-f",                "abcdef",           "{M-3}{C-f}X",                          "abcXdef" ],
    [ "C-u C-u x",              "",                 "{C-u}{C-u}x",                          "x".repeat(16) ],

    /*  inserting and deleting  */
    [ "C-o",                    "ab",               "{C-f}{C-o}",                           "a\nb",              [ 0, 1 ] ],
    [ "C-q TAB",                "",                 "{C-q}{TAB}",                           "\t" ],
    [ "DEL with region",        "abcd",             "{C-SPC}{C-f}{C-f}{DEL}",               "cd" ],
    [ "M-\\",                   "a   b",            "{C-f}{C-f}{M-\\}",                     "ab" ],
    [ "M-SPC",                  "a   b",            "{C-f}{C-f}{M-SPC}",                    "a b" ],
    [ "M-^",                    "a\n   b",          "{C-n}{M-^}",                           "a b" ],
    [ "C-x C-o",                "a\n\n\n\nb",       "{C-n}{C-x}{C-o}",                      "a\n\nb" ],

    /*  changing  */
    [ "C-t",                    "abc",              "{C-f}{C-t}",                           "bac",               [ 0, 2 ] ],
    [ "C-t at line end",        "abc",              "{C-e}{C-t}",                           "acb" ],
    [ "M-t",                    "foo bar",          "{M-f}{M-t}",                           "bar foo" ],
    [ "C-x C-t",                "a\nb\nc",          "{C-n}{C-x}{C-t}",                      "b\na\nc",           [ 2, 0 ] ],
    [ "M-u M-l M-c",            "foo BAR baz",      "{M-u}{M-l}{M-c}",                      "FOO bar Baz" ],
    [ "M-q",                    fill(20),           "{M-q}",                                fill(14) + "\n" + fill(6) ],

    /*  killing and yanking  */
    [ "M-d",                    "foo bar",          "{M-d}",                                " bar" ],
    [ "M-DEL",                  "foo bar",          "{C-e}{M-DEL}",                         "foo " ],
    [ "C-k",                    "abc\ndef",         "{C-f}{C-k}",                           "a\ndef" ],
    [ "C-k at line end",        "abc\ndef",         "{C-e}{C-k}",                           "abcdef" ],
    [ "C-k C-k C-y",            "abc\ndef",         "{C-k}{C-k}{C-y}",                      "abc\ndef",          [ 1, 0 ] ],
    [ "C-SPC C-w C-y",          "foo bar",          "{C-SPC}{M-f}{C-w}{C-e}{C-y}",          " barfoo" ],
    [ "M-w C-y",                "ab",               "{C-SPC}{C-e}{M-w}{C-y}",               "abab" ],
    [ "C-y M-y",                "a b",              "{M-d}{C-g}{M-d}{C-y}{M-y}",            "a" ],
    [ "M-z",                    "abc,def",          "{M-z},X",                              "Xdef" ],
    [ "C-x h C-w",              "abc",              "{C-x}h{C-w}",                          "" ],
    [ "C-x C-x",                "abc",              "{C-SPC}{C-e}{C-x}{C-x}X",              "Xabc" ],

    /*  undoing  */
    [ "undo amalgamated",       "",                 "abc{C-_}",                             "" ],
    [ "undo, quit, redo",       "",                 "ab{RET}cd{C-_}{C-_}{C-g}{C-_}",        "ab\n" ],

    /*  searching and replacing  */
    [ "C-s",                    "foo bar foo",      "{C-s}foo{C-s}{RET}X",                  "foo bar fooX" ],
    [ "C-r",                    "foo bar foo",      "{M->}{C-r}foo{RET}X",                  "foo bar Xfoo" ],
    [ "C-s failing C-g",        "abc",              "{C-s}bx{C-g}{RET}X",                   "abXc" ],
    [ "C-s abort",              "abc",              "{C-s}c{C-g}X",                         "Xabc" ],
    [ "C-s C-s last search",    "a b a b",          "{C-s}b{RET}{C-s}{C-s}{RET}X",          "a b a bX" ],
    [ "C-s exit by key",        "abc",              "{C-s}b{C-a}X",                         "Xabc" ],
    [ "M-% y n !",              "a a a a",          "{M-%}a{RET}b{RET}yn!",                 "b a b b" ],
    [ "M-% q",                  "a a a",            "{M-%}a{RET}b{RET}yq",                  "b a a" ],
    [ "M-x replace-string",     "a.a",              "{M-x}replace-string{RET}.{RET}-{RET}", "a-a" ],
    [ "M-x replace-regexp",     "ab ab",            "{M-x}replace-regexp{RET}(a)(b){RET}\\2\\1{RET}", "ba ba" ],

    /*  keyboard macros  */
    [ "C-x ( C-x ) C-x e e",    "a\nb\nc",          "{C-x}({C-a}-{C-n}{C-x}){C-x}ee",       "-a\n-b\n-c" ],

    /*  regressions  */
    [ "M-- DEL",                "abc",              "{M--}{DEL}",                           "bc" ],
    [ "M-- M-DEL",              "foo bar",          "{M--}{M-DEL}",                         " bar" ],
    [ "M-t inside word",        "foo bar",          "{C-f}{M-t}",                           "bar foo" ],
    [ "replace-regexp ^",       "a\nb",             "{M-x}replace-regexp{RET}^{RET}>{RET}", ">a\n>b" ],
    [ "C-u C-y",                "a b c d",          "{M-d}{C-g}{M-d}{C-g}{M-d}{C-g}{M-d}{C-g}{C-u}{C-y}X", "X d" ],
    [ "C-x e without macro",    "",                 "{C-x}ee",                              "e" ]
]

describe("Emacs engine", () => {
    for (const [ name, text, keys, expected, cursor ] of cases) {
        it(name, () => {
            const emacs = run(text, keys)
            expect(emacs.value).to.equal(expected)
            if (cursor)
                expect(toCursor(emacs.value, emacs.off)).to.deep.equal(cursor)
        })
    }
    it("undefined key", () => {
        const emacs = run("", "{C-x}{C-y}")
        expect(emacs.message).to.equal("C-x C-y is undefined")
        expect(emacs.error).to.equal(true)
    })
    it("M-x with completion", () => {
        const emacs = run("a\nb", "{C-n}{M-x}what-li{TAB}{RET}")
        expect(emacs.message).to.equal("Line 2")
    })
    it("echo of pending keys", () => {
        expect(run("", "{C-x}").echo()).to.equal("C-x-")
        expect(run("", "{C-u}5").echo()).to.equal("C-u 5-")
    })
})

/*  a fake of the file operations, logging the calls  */
const fake = (exists = false) => {
    const log: string[] = []
    let modified = true
    const files: EmacsFiles = {
        name:     () => "f.txt",
        modified: () => modified,
        write:    (file, force, rename) => {
            log.push(`write ${file}|${force}|${rename}`)
            if (exists && !force)
                return { message: `File ${file} exists`, error: true, exists: true }
            modified = false
            return { message: `Wrote ${file || "f.txt"}`, error: false }
        },
        reload:   () => { log.push("reload"); return { message: "", error: false } },
        quit:     (failed) => { log.push(`quit ${failed ? 1 : 0}`) }
    }
    return { log, files }
}

describe("Emacs engine files", () => {
    it("C-x C-s", () => {
        const { log, files } = fake()
        const emacs = run("", "{C-x}{C-s}", files)
        expect(log).to.deep.equal([ "write |false|false" ])
        expect(emacs.message).to.equal("Wrote f.txt")
    })
    it("C-x C-c saving", () => {
        const { log, files } = fake()
        run("", "{C-x}{C-c}y", files)
        expect(log).to.deep.equal([ "write |false|false", "quit 0" ])
    })
    it("C-x C-c without saving", () => {
        const { log, files } = fake()
        run("", "{C-x}{C-c}nyes{RET}", files)
        expect(log).to.deep.equal([ "quit 0" ])
    })
    it("C-x C-w overwriting", () => {
        const { log, files } = fake(true)
        run("", "{C-x}{C-w}g.txt{RET}y", files)
        expect(log).to.deep.equal([ "write g.txt|false|true", "write g.txt|true|true" ])
    })
})


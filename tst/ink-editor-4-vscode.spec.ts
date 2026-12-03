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

/*  terminal-free tests of the VS Code-style engine  */

/*  external dependencies (test suite)  */
import { describe, it }             from "mocha"
import * as chai                    from "chai"

/*  external dependencies  */
import { TextareaUtils }            from "better-ink-ui"

/*  internal dependencies  */
import { Code }                     from "../src/ink-editor-engine-vscode"
import type { CodeFiles }           from "../src/ink-editor-engine-vscode"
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
    (with "{...}" for named keys like "{ctrl+s}", "{shift+left}", or "{enter}")  */
const run = (text: string, keys: string, files?: CodeFiles) => {
    const code = new Code(text, textareaOps)
    if (files)
        code.files = files
    for (const token of keys.match(/\{[^}]+\}|./gsu) ?? [])
        code.keys([ token.length > 2 && token.startsWith("{") ? token.slice(1, -1) : token ])
    return code
}

/*  a test case: name, initial text, keys, expected text, and optional expected cursor  */
type Case = [ string, string, string, string, [ number, number ]? ]
const cases: Case[] = [
    /*  typing, selecting, and deleting  */
    [ "typing replaces selection",  "abc",          "{shift+right}{shift+right}X",            "Xc" ],
    [ "shift+end backspace",        "abc def",      "{right}{shift+end}{backspace}",          "a" ],
    [ "left collapses selection",   "abc",          "{shift+right}{shift+right}{left}X",      "Xabc" ],
    [ "ctrl+right",                 "foo bar",      "{ctrl+right}X",                          "fooX bar" ],
    [ "ctrl+shift+left",            "foo bar",      "{end}{ctrl+shift+left}X",                "foo X" ],
    [ "smart home",                 "  ab",         "{end}{home}X",                           "  Xab" ],
    [ "smart home twice",           "  ab",         "{end}{home}{home}X",                     "X  ab" ],
    [ "alt+backspace",              "foo bar",      "{end}{alt+backspace}",                   "foo " ],
    [ "down goal column",           "abcdef\nab\nabcdef", "{end}{left}{down}{down}X",         "abcdef\nab\nabcdeXf" ],

    /*  lines and indentation  */
    [ "enter keeps indentation",    "  a",          "{end}{enter}b",                          "  a\n  b" ],
    [ "tab inserts spaces",         "",             "{tab}x",                                 "    x" ],
    [ "tab indents lines",          "a\nb",         "{ctrl+a}{tab}",                          "    a\n    b" ],
    [ "shift+tab outdents",         "    a",        "{shift+tab}",                            "a" ],
    [ "alt+down",                   "a\nb\nc",      "{alt+down}",                             "b\na\nc",        [ 1, 0 ] ],
    [ "alt+up",                     "a\nb",         "{down}{alt+up}",                         "b\na",           [ 0, 0 ] ],
    [ "shift+alt+down",             "a\nb",         "{shift+alt+down}",                       "a\na\nb",        [ 1, 0 ] ],
    [ "ctrl+/ comments",            "a\n  b",       "{ctrl+a}{ctrl+_}",                       "# a\n#   b" ],
    [ "ctrl+/ uncomments",          "# a\n#   b",   "{ctrl+a}{ctrl+_}",                       "a\n  b" ],
    [ "ctrl+shift+k",               "a\nb\nc",      "{down}{ctrl+shift+k}",                   "a\nc" ],
    [ "ctrl+enter",                 "ab\ncd",       "{ctrl+enter}x",                          "ab\nx\ncd" ],
    [ "ctrl+l",                     "a\nb",         "{ctrl+l}{backspace}",                    "b" ],
    [ "ctrl+d",                     "foo bar foo",  "{ctrl+d}{ctrl+d}X",                      "foo bar X" ],

    /*  the clipboard and undoing  */
    [ "ctrl+c ctrl+v line",         "a\nb",         "{ctrl+c}{down}{ctrl+v}",                 "a\na\nb",        [ 2, 0 ] ],
    [ "ctrl+x line",                "a\nb",         "{ctrl+x}",                               "b" ],
    [ "ctrl+x ctrl+v selection",    "abc",          "{shift+right}{ctrl+x}{end}{ctrl+v}",     "bca" ],
    [ "ctrl+z",                     "",             "abc{ctrl+z}",                            "" ],
    [ "ctrl+z ctrl+y",              "",             "abc{ctrl+z}{ctrl+y}",                    "abc" ],
    [ "ctrl+x last line",           "a\nb",         "{down}{ctrl+x}",                         "a" ],
    [ "ctrl+x last line ctrl+v",    "a\nb",         "{down}{ctrl+x}{ctrl+v}",                 "b\na" ],
    [ "no-op delete keeps redo",    "",             "abc{ctrl+z}{backspace}{delete}{ctrl+y}", "abc" ],

    /*  finding and replacing  */
    [ "ctrl+f enter escape",        "foo bar foo",  "{ctrl+f}foo{enter}{escape}X",            "foo bar X" ],
    [ "ctrl+f up",                  "a x a x",      "{ctrl+end}{ctrl+f}x{up}{escape}Y",       "a x a Y" ],
    [ "ctrl+h y n y",               "a a a",        "{ctrl+h}a{enter}b{enter}yny",            "b a b" ],
    [ "ctrl+h all",                 "a a a",        "{ctrl+h}a{enter}b{enter}a",              "b b b" ],
    [ "ctrl+g",                     "1\n2\n3",      "{ctrl+g}3{enter}X",                      "1\n2\nX3" ]
]

describe("VS Code-style engine", () => {
    for (const [ name, text, keys, expected, cursor ] of cases) {
        it(name, () => {
            const code = run(text, keys)
            expect(code.value).to.equal(expected)
            if (cursor)
                expect(toCursor(code.value, code.off)).to.deep.equal(cursor)
        })
    }
    it("bracketed paste replaces selection", () => {
        const code = run("abc", "{shift+right}")
        code.paste("XY")
        expect(code.value).to.equal("XYbc")
    })
    it("find count", () => {
        expect(run("a x a x", "{ctrl+f}x{enter}").prompt()).to.equal("Find (2 of 2): x")
    })
    it("mouse click resets goal column", () => {
        const code = run("abcdef\nab\nabcdef", "{end}{down}")
        code.onCursor([ 0, 1 ])
        code.keys([ "down" ])
        code.keys([ "X" ])
        expect(code.value).to.equal("abcdef\naXb\nabcdef")
    })
    it("mouse click ends typing undo step", () => {
        const code = run("", "ab")
        code.onCursor([ 0, 0 ])
        code.keys([ "X" ])
        code.keys([ "ctrl+z" ])
        expect(code.value).to.equal("ab")
    })
})

/*  a fake of the file operations, logging the calls  */
const fake = (name = "f.txt") => {
    const log: string[] = []
    let modified = true
    const files: CodeFiles = {
        name:     () => name,
        modified: () => modified,
        write:    (file, force, rename) => {
            log.push(`write ${file}|${force}|${rename}`)
            modified = false
            return { message: `Saved ${file || name}`, error: false }
        },
        quit:     (failed) => { log.push(`quit ${failed ? 1 : 0}`) }
    }
    return { log, files }
}

describe("VS Code-style engine files", () => {
    it("ctrl+s", () => {
        const { log, files } = fake()
        const code = run("", "{ctrl+s}", files)
        expect(log).to.deep.equal([ "write |false|false" ])
        expect(code.message).to.equal("Saved f.txt")
    })
    it("ctrl+s without a name", () => {
        const { log, files } = fake("")
        run("", "{ctrl+s}g.txt{enter}", files)
        expect(log).to.deep.equal([ "write g.txt|false|true" ])
    })
    it("ctrl+q saving", () => {
        const { log, files } = fake()
        run("", "{ctrl+q}y", files)
        expect(log).to.deep.equal([ "write |false|false", "quit 0" ])
    })
    it("ctrl+q discarding", () => {
        const { log, files } = fake()
        run("", "{ctrl+q}n", files)
        expect(log).to.deep.equal([ "quit 0" ])
    })
})


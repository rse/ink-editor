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

/*  terminal-free tests of the Nano engine  */

/*  external dependencies (test suite)  */
import { describe, it }             from "mocha"
import * as chai                    from "chai"

/*  external dependencies  */
import { TextareaUtils }            from "better-ink-ui"

/*  internal dependencies  */
import { Nano }                     from "../src/ink-editor-engine-nano"
import type { NanoFiles }           from "../src/ink-editor-engine-nano"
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
    (with "{...}" for named keys like "{^K}", "{M-U}", or "{Enter}")  */
const run = (text: string, keys: string, files?: NanoFiles) => {
    const nano = new Nano(text, textareaOps)
    if (files)
        nano.files = files
    for (const token of keys.match(/\{[^}]+\}|./gsu) ?? [])
        nano.keys([ token.length > 2 && token.startsWith("{") ? token.slice(1, -1) : token ])
    return nano
}

/*  a test case: name, initial text, keys, and expected text  */
type Case = [ string, string, string, string ]
const fill = (n: number) => Array(n).fill("word").join(" ")
const cases: Case[] = [
    /*  moving  */
    [ "^F ^B",                "abc",               "{^F}{^F}{^B}X",                      "aXbc" ],
    [ "^A ^E",                "abc\ndef",          "{^N}{^E}X{^A}Y",                     "abc\nYdefX" ],
    [ "^N goal column",       "abcdef\nab\nabcdef", "{^E}{^B}{^N}{^N}X",                 "abcdef\nab\nabcdeXf" ],
    [ "^Space",               "foo bar",           "{^Space}X",                          "foo Xbar" ],
    [ "M-] bracket",          "(a)",               "{M-]}X",                             "(aX)" ],
    [ "^_ go to line",        "1\n2\n3",           "{^_}3{Enter}X",                      "1\n2\nX3" ],
    [ "Esc as Meta",          "",                  "abc{Esc}u",                          "" ],

    /*  cutting and pasting  */
    [ "^K ^U",                "a\nb\nc",           "{^K}{^N}{^U}",                       "b\na\nc" ],
    [ "^K ^K accumulating",   "a\nb\nc",           "{^K}{^K}{^E}{Enter}{^U}",            "c\na\nb\n" ],
    [ "^K on the last line",  "a\nb",              "{^N}{^K}{^U}{^U}",                   "a\nb\nb\n" ],
    [ "M-A ^K region",        "abcdef",            "{^F}{M-A}{^F}{^F}{^K}",              "adef" ],
    [ "M-6 copy line",        "a\nb",              "{M-6}{^U}",                          "a\na\nb" ],

    /*  inserting and deleting  */
    [ "^D Bsp",               "abc",               "{^F}{^D}{Bsp}",                      "c" ],
    [ "M-Bsp",                "foo bar",           "{^E}{M-Bsp}",                        "foo " ],
    [ "M-V verbatim",         "",                  "{M-V}{Tab}",                         "\t" ],
    [ "Tab with mark",        "a\nb",              "{M-A}{^E}{^N}{Tab}",                 "\ta\n\tb" ],
    [ "M-{ unindent",         "\ta",               "{M-{}",                              "a" ],
    [ "M-3 comment",          "a\nb",              "{M-3}",                              "#a\nb" ],
    [ "M-3 uncomment",        "#a\nb",             "{M-3}",                              "a\nb" ],
    [ "^J justify",           fill(20),            "{^J}",                               fill(14) + "\n" + fill(6) ],

    /*  undoing  */
    [ "M-U",                  "",                  "abc{M-U}",                           "" ],
    [ "M-U M-E",              "",                  "abc{M-U}{M-E}",                      "abc" ],

    /*  searching and replacing  */
    [ "^W",                   "foo bar foo",       "{^W}foo{Enter}X",                    "foo bar Xfoo" ],
    [ "^W wrapping",          "foo bar foo",       "{M-/}{^W}foo{Enter}X",               "Xfoo bar foo" ],
    [ "^W M-W",               "a x a x a",         "{^W}a{Enter}{M-W}X",                 "a x a x Xa" ],
    [ "^Q",                   "a x a",             "{M-/}{^Q}a{Enter}X",                 "a x Xa" ],
    [ "^\\ y n y",            "a a a",             "{^\\}a{Enter}b{Enter}yny",           "b a b" ],
    [ "^\\ all",              "a a a",             "{^\\}a{Enter}b{Enter}a",             "b b b" ],
    [ "^\\ wrapping",         "a a a",             "{^F}{^F}{^\\}a{Enter}b{Enter}a",     "b b b" ],

    /*  regressions  */
    [ "^K on the empty last line", "a\nb\n",       "{^N}{^N}{^K}{^K}{^U}",               "a\nb\n" ],
    [ "M-3 with blank line",  "#a\n\n#b",          "{M-A}{^N}{^N}{^E}{M-3}",             "a\n\nb" ],
    [ "no-op keeps redo",     "",                  "abc{M-U}{M-Bsp}{M-E}",               "abc" ]
]

describe("Nano engine", () => {
    for (const [ name, text, keys, expected ] of cases) {
        it(name, () => {
            expect(run(text, keys).value).to.equal(expected)
        })
    }
    it("search wrapped message", () => {
        expect(run("foo bar foo", "{M-/}{^W}foo{Enter}").message).to.equal("Search Wrapped")
    })
    it("unbound key", () => {
        const nano = run("", "{^]}")
        expect(nano.message).to.equal("Unbound key: ^]")
        expect(nano.error).to.equal(true)
    })
    it("^C location", () => {
        expect(run("ab\ncd", "{^N}{^C}").message).to.equal("line 2/2 (100%), col 1/3 (33%), char 4/6 (67%)")
    })
    it("M-D word count", () => {
        expect(run("a b\nc", "{M-D}").message).to.equal("Words: 3  Lines: 2  Chars: 5")
    })
    it("M-D word count with final newline", () => {
        expect(run("a\nb\n", "{M-D}").message).to.equal("Words: 2  Lines: 2  Chars: 4")
    })
})

/*  a fake of the file operations, logging the calls  */
const fake = (exists = false) => {
    const log: string[] = []
    let modified = true
    const files: NanoFiles = {
        name:     () => "f.txt",
        modified: () => modified,
        write:    (file, force, rename) => {
            log.push(`write ${file}|${force}|${rename}`)
            if (exists && !force)
                return { message: `File "${file}" exists`, error: true, exists: true }
            modified = false
            return { message: "Wrote 1 line", error: false }
        },
        quit:     (failed) => { log.push(`quit ${failed ? 1 : 0}`) }
    }
    return { log, files }
}

describe("Nano engine files", () => {
    it("^O", () => {
        const { log, files } = fake()
        const nano = run("", "{^O}{Enter}", files)
        expect(log).to.deep.equal([ "write f.txt|false|false" ])
        expect(nano.message).to.equal("Wrote 1 line")
    })
    it("^S", () => {
        const { log, files } = fake()
        run("", "{^S}", files)
        expect(log).to.deep.equal([ "write |false|false" ])
    })
    it("^X saving", () => {
        const { log, files } = fake()
        run("", "{^X}y{Enter}", files)
        expect(log).to.deep.equal([ "write f.txt|false|false", "quit 0" ])
    })
    it("^X discarding", () => {
        const { log, files } = fake()
        run("", "{^X}n", files)
        expect(log).to.deep.equal([ "quit 0" ])
    })
    it("^O overwriting", () => {
        const { log, files } = fake(true)
        run("", "{^O}{Bsp}{Bsp}{Bsp}{Bsp}{Bsp}g.txt{Enter}y", files)
        expect(log).to.deep.equal([ "write g.txt|false|true", "write g.txt|true|true" ])
    })
})


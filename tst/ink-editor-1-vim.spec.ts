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

/*  terminal-free tests of the Vim engine  */

/*  external dependencies (test suite)  */
import { describe, it }             from "mocha"
import * as chai                    from "chai"

/*  external dependencies  */
import { TextareaUtils }            from "better-ink-ui"

/*  internal dependencies  */
import { Vim, defaultOps }          from "../src/ink-editor-engine-vim"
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

/*  a test case: name, initial text, keys (with "<...>" tokens), expected text, and optional expected cursor  */
type Case = [ string, string, string, string, [ number, number ]? ]
const cases: Case[] = [
    /*  motions and operators  */
    [ "dw",               "hello world foo",   "dw",                   "world foo",       [ 0, 0 ] ],
    [ "dw at line end",   "foo bar\nbaz",      "wdw",                  "foo \nbaz" ],
    [ "cw + dot",         "two two three",     "cwone<Esc>w.",         "one one three",   [ 0, 6 ] ],
    [ "3x",               "abcdef",            "3x",                   "def",             [ 0, 0 ] ],
    [ "X",                "abc",               "$X",                   "ac" ],
    [ "e",                "foo bar",           "ex",                   "fo bar" ],
    [ "b",                "foo bar",           "$bx",                  "foo ar" ],
    [ "ge",               "foo bar",           "$gex",                 "fo bar" ],
    [ "G with count",     "1\n2\n3",           "2Gx",                  "1\n\n3" ],
    [ "%",                "(a [b] c)",         "%x",                   "(a [b] c" ],
    [ "f ; ,",            "a-b-c-d",           "f-;;,x",               "a-bc-d" ],
    [ "t ;",              "a-b-c",             "t-;x",                 "a--c" ],
    [ "d}",               "a\nb\n\nc",         "d}",                   "\nc" ],
    [ "marks",            "a\nb\nc",           "majj'ax",              "\nb\nc" ],

    /*  graphemes  */
    [ "x on emoji",       "a👍🏽b",             "lx",                   "ab",              [ 0, 1 ] ],
    [ "l over emoji",     "👍🏽x",               "lx",                   "👍🏽" ],
    [ "h over combining", "e\u{301}e",       "$hx",                  "e" ],
    [ "$ on flag",        "a🇩🇪",               "$x",                   "a" ],

    /*  linewise operations  */
    [ "dd with count",    "1\n2\n3\n4",        "j2dd",                 "1\n4",            [ 1, 0 ] ],
    [ "dd on last line",  "1\n2",              "jdd",                  "1",               [ 0, 0 ] ],
    [ "yyp",              "a\nb",              "yyp",                  "a\na\nb",         [ 1, 0 ] ],
    [ "p on last line",   "a\nb",              "yyjp",                 "a\nb\na",         [ 2, 0 ] ],
    [ "J",                "a\n  b\nc",         "J",                    "a b\nc",          [ 0, 1 ] ],
    [ "3J",               "a\nb\nc",           "3J",                   "a b c" ],
    [ ">>",               "a",                 ">>",                   "\ta" ],
    [ "cc",               "  a\nb",            "ccx<Esc>",             "x\nb" ],
    [ "S",                "a\nb",              "jSz<Esc>",             "a\nz" ],
    [ "gUU",              "abc",               "gUU",                  "ABC" ],

    /*  text objects  */
    [ "ci(",              "f(a, b) x",         "faci(z<Esc>",          "f(z) x" ],
    [ "da\"",             "x \"q\" y",         "fqda\"",               "x y" ],
    [ "diw",              "foo bar baz",       "wdiw",                 "foo  baz" ],
    [ "daw",              "foo bar baz",       "wdaw",                 "foo baz" ],
    [ "di{ over lines",   "f {\n  a\n  b\n}",  "jdi{",                 "f {\n}" ],
    [ "guiw",             "ABC DEF",           "guiw",                 "abc DEF" ],

    /*  simple changes  */
    [ "~",                "abc",               "~~",                   "ABc",             [ 0, 2 ] ],
    [ "r with count",     "abcd",              "3rx",                  "xxxd",            [ 0, 2 ] ],
    [ "Ctrl-A",           "x 41 y",            "<C-a>",                "x 42 y",          [ 0, 3 ] ],
    [ "Ctrl-X with count", "x 5",              "7<C-x>",               "x -2" ],

    /*  insert and replace mode  */
    [ "R + BS",           "hello",             "Rab<BS><BS>cd<Esc>",   "cdllo",           [ 0, 1 ] ],
    [ "o with count",     "a",                 "3ox<Esc>",             "a\nx\nx\nx",      [ 3, 0 ] ],
    [ "i with count",     "b",                 "3ia<Esc>",             "aaab",            [ 0, 2 ] ],
    [ "Ctrl-W",           "",                  "iabc def<C-w>x<Esc>",  "abc x" ],
    [ "Ctrl-W + dot",     "abc def\nabc def",  "A<C-w>x<Esc>j.",       "abc x\nabc x" ],
    [ "Ctrl-U",           "  ab",              "A cd<C-u>x<Esc>",      "  x" ],
    [ "BS",               "",                  "iab<BS>c<Esc>",        "ac" ],
    [ "BS on emoji",      "",                  "ia👍🏽<BS>b<Esc>",      "ab" ],
    [ "Up",               "abc\nde",           "jA<Up>x<Esc>",         "abxc\nde" ],

    /*  undo, repeating, registers, and macros  */
    [ "A + u",            "ab\ncd",            "jAx<Esc>u",            "ab\ncd",          [ 1, 1 ] ],
    [ "u + Ctrl-R",       "ab",                "xu<C-r>",              "b" ],
    [ "dot with count",   "a b c d e",         "dw2.",                 "d e" ],
    [ "named register",   "foo bar",           "\"ayiww\"aP",          "foo foobar" ],
    [ "macro",            "a\nb\nc",           "qaA!<Esc>jq2@a",       "a!\nb!\nc!" ],

    /*  visual mode  */
    [ "v d",              "abcdef",            "lvlld",                "aef",             [ 0, 1 ] ],
    [ "V >",              "a\nb\nc",           "Vj>",                  "\ta\n\tb\nc" ],
    [ "v ~",              "abc def",           "ve~",                  "ABC def" ],
    [ "v iw y P",         "foo bar",           "wviwy0P",              "barfoo bar" ],
    [ "v p",              "foo bar",           "yiwwviwp",             "foo foo" ],

    /*  search and Ex commands  */
    [ "/ n",              "x a x b x",         "/x<CR>nD",             "x a x b " ],
    [ "/ wrapping",       "x a x",             "$/x<CR>",              "x a x",           [ 0, 0 ] ],
    [ "*",                "foo bar foo",       "*D",                   "foo bar " ],
    [ ":%s",              "aa\naa",            ":%s/a/b/g<CR>",        "bb\nbb" ],
    [ ":s with groups",   "ab cd",             ":s/\\(\\w\\+\\) \\(\\w\\+\\)/\\2 \\1/<CR>", "cd ab" ],
    [ ":d with range",    "1\n2\n3\n4",        ":2,3d<CR>",            "1\n4" ],
    [ ":'<,'>s",          "a\na\na",           "Vj:s/a/b/<CR>",        "b\nb\na" ],

    /*  regressions  */
    [ "* on Unicode word", "über x über",      "*D",                   "über x " ],
    [ "count before reg", "foo",               "\"ayl3\"ap",           "ffffoo" ],
    [ "want after ~",     "abcd\nefgh",        "~~~j",                 "ABCd\nefgh",      [ 1, 3 ] ],
    [ ":s with n flag",   "aa\na",             ":%s/a/b/gn<CR>",       "aa\na" ],
    [ ":s with c flag",   "aa",                ":s/a/b/c<CR>",         "aa" ],
    [ "macro aborts",     "a\nb\nc",           "qaA!<Esc>jq5@a",       "a!\nb!\nc!" ],
    [ "Ctrl-R register",  "foo",               "\"ayiwA <C-r>a<Esc>",  "foo foo" ],
    [ "Ctrl-R + count",   "x",                 "yl3i<C-r>\"<Esc>",     "xxxx" ],
    [ "Ctrl-O consumed",  "ab",                "A<C-o>xy<Esc>",        "aby" ],
    [ ":s Ctrl-W Unicode", "x",                ":s/x/über<C-w>y/<CR>", "y" ],
    [ "v d + dot",        "abcdef",            "xvld.",                "f" ],
    [ "v $ d",            "abc\ndef",          "v$d",                  "def" ],
    [ "dot replaces op count", "a b c d e f g h i", "d3w2.",           "f g h i" ],
    [ "append to linewise", "a\nb",            "\"ayyj\"Aylj\"ap",     "a\nb\na\nb" ]
]

/*  feed the keys of a case into a fresh engine, one key press at a time  */
const run = (ops: TextOps, text: string, keys: string) => {
    const vim = new Vim(text, "", ops)
    for (const token of keys.match(/<[^>]+>|./gsu) ?? [])
        vim.keys([ token ])
    return vim
}

for (const [ label, ops ] of [ [ "default text operations", defaultOps ], [ "Textarea text operations", textareaOps ] ] as const) {
    describe(`Vim engine with ${label}`, () => {
        for (const [ name, text, keys, expected, cursor ] of cases) {
            it(name, () => {
                const vim = run(ops, text, keys)
                expect(vim.value).to.equal(expected)
                if (cursor)
                    expect(toCursor(vim.value, vim.off)).to.deep.equal(cursor)
            })
        }
    })
}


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

/*  syntax highlighting of a text via Shiki, as styled ranges for the Textarea  */

/*  external dependencies  */
import path                                        from "node:path"
import { createHighlighterCore }                   from "shiki/core"
import { createJavaScriptRegexEngine }             from "shiki/engine/javascript"
import { bundledLanguages, bundledLanguagesInfo }  from "shiki/langs"
import type { GrammarState }                       from "shiki/core"

/*  the style of a highlighted range (a subset of the Textarea styles)  */
export type SyntaxStyle = { color?: string, bold?: boolean, italic?: boolean }

/*  a highlighted range of a text  */
export type SyntaxRange = { start: number, end: number, label: string, style: SyntaxStyle }

/*  the highlighting of a text  */
export type Syntax = (value: string) => SyntaxRange[]

/*  the highlight groups (a restrained theme of just the named terminal colors
    gray, blue, and red, so they follow the terminal theme, plus bold and italic),
    each with the TextMate scopes it covers and a unique pseudo color, by which the
    group of a token is recognized again after Shiki resolved the theme  */
const groups: { scopes: string[], marker: string, style: SyntaxStyle }[] = [
    { marker: "#000001", style: { color: "gray", italic: true },
        scopes: [ "comment", "punctuation.definition.comment" ] },
    { marker: "#000002", style: { color: "red" },
        scopes: [ "string", "constant", "markup.inline.raw", "markup.fenced_code", "punctuation.definition.string" ] },
    { marker: "#000003", style: { color: "blue", bold: true },
        scopes: [ "keyword", "storage", "variable.language" ] },
    { marker: "#000004", style: { color: "blue", bold: true },
        scopes: [ "entity.name.type", "entity.name.class", "support.type", "support.class" ] },
    { marker: "#000005", style: { color: "blue" },
        scopes: [ "entity.name.function", "support.function", "entity.name.tag",
            "entity.other.attribute-name", "support.type.property-name", "meta.object-literal.key",
            "markup.underline.link" ] },
    { marker: "#000006", style: { color: "red", bold: true },
        scopes: [ "constant.character.escape", "punctuation.definition.template-expression",
            "punctuation.section.embedded", "meta.preprocessor", "keyword.control.directive" ] },
    { marker: "#000007", style: { color: "blue", bold: true },
        scopes: [ "markup.heading", "entity.name.section", "punctuation.definition.heading" ] },
    { marker: "#000008", style: { bold: true },
        scopes: [ "markup.bold" ] },
    { marker: "#000009", style: { italic: true },
        scopes: [ "markup.italic" ] }
]

/*  the style of each highlight group, by its pseudo color  */
const styleOf = new Map(groups.map((g) => [ g.marker, g.style ]))

/*  the scopes left uncolored (more specific scopes above still win)  */
const plain = [ "keyword.operator", "punctuation" ]

/*  the language of a file, by its name, its extension, or a Shiki language id or alias  */
export const syntaxLanguage = (file: string): string | null => {
    const known = new Map<string, string>()
    for (const info of bundledLanguagesInfo)
        for (const name of [ info.id, ...(info.aliases ?? []) ])
            known.set(name.toLowerCase(), info.id)
    const base = path.basename(file).toLowerCase()
    const ext  = path.extname(base).slice(1)
    return known.get(base) ?? known.get(ext) ?? null
}

/*  the tokens of a line (with offsets relative to the line start)  */
type LineTokens = { start: number, end: number, style: SyntaxStyle }[]

/*  load the highlighting of a language, or null where there is none  */
export const syntaxLoad = async (language: string | null): Promise<Syntax | null> => {
    if (language === null || !Object.hasOwn(bundledLanguages, language))
        return null
    const highlighter = await createHighlighterCore({
        themes: [ {
            name: "editor", type: "dark", fg: "#000000", bg: "#ffffff",
            settings: [
                ...groups.map((g) => ({ scope: g.scopes, settings: { foreground: g.marker } })),
                { scope: plain, settings: { foreground: "#000000" } },

                /*  uncolored scopes nested in a group (like a quantifier in a regex) keep its color  */
                ...groups.map((g) => ({ scope: g.scopes.flatMap((s) => plain.map((p) => `${s} ${p}`)),
                    settings: { foreground: g.marker } }))
            ]
        } ],
        langs:  [ bundledLanguages[language as keyof typeof bundledLanguages] ],
        engine: createJavaScriptRegexEngine({ forgiving: true })
    })

    /*  tokenize a single line, continuing from the grammar state at its start  */
    const tokenize = (line: string, state: GrammarState | undefined): { tokens: LineTokens, end: GrammarState } => {
        const result = highlighter.codeToTokensBase(line, { lang: language, theme: "editor", grammarState: state })
        const tokens: LineTokens = []
        for (const token of result[0] ?? []) {
            const style = styleOf.get((token.color ?? "").toLowerCase())
            if (style !== undefined && token.content !== "")
                tokens.push({ start: token.offset, end: token.offset + token.content.length, style })
        }
        return { tokens, end: highlighter.getLastGrammarState(result) as GrammarState }
    }

    /*  whether two grammar states are equal (by their internal grammar stacks)  */
    const same = (a: GrammarState, b: GrammarState) => {
        const sa = a.getInternalStack()
        const sb = b.getInternalStack()
        return sa !== undefined && sb !== undefined && sa.equals(sb)
    }

    /*  the lines, their tokens, and their grammar states at their ends, of the last highlighting:
        an edit re-tokenizes only from its first changed line on, until a line of the unchanged
        rest ends in the same grammar state as before, so a keystroke costs only a few lines  */
    let cache: { lines: string[], tokens: LineTokens[], ends: GrammarState[] } = { lines: [], tokens: [], ends: [] }
    return (value) => {
        /*  determine the unchanged leading and trailing lines  */
        const lines = value.split("\n")
        const old   = cache
        let d = 0
        while (d < lines.length && d < old.lines.length && lines[d] === old.lines[d])
            d++
        let s = 0
        while (s < lines.length - d && s < old.lines.length - d
            && lines[lines.length - 1 - s] === old.lines[old.lines.length - 1 - s])
            s++
        const delta  = lines.length - old.lines.length
        const tokens = old.tokens.slice(0, d)
        const ends   = old.ends.slice(0, d)

        /*  re-tokenize from the first changed line on, until the grammar state converges  */
        for (let i = d; i < lines.length; i++) {
            const r = tokenize(lines[i], i > 0 ? ends[i - 1] : undefined)
            tokens.push(r.tokens)
            ends.push(r.end)
            const j = i - delta
            if (i >= lines.length - s && j >= 0 && j < old.ends.length && same(r.end, old.ends[j])) {
                for (let k = j + 1; k < old.ends.length; k++) {
                    tokens.push(old.tokens[k])
                    ends.push(old.ends[k])
                }
                break
            }
        }
        cache = { lines, tokens, ends }

        /*  the ranges with offsets relative to the text start  */
        const ranges: SyntaxRange[] = []
        let off = 0
        for (let l = 0; l < lines.length; l++) {
            for (const t of tokens[l])
                ranges.push({ start: off + t.start, end: off + t.end, label: "syntax", style: t.style })
            off += lines[l].length + 1
        }
        return ranges
    }
}


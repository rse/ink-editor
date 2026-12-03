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

/*  text area for Ink, driven by an editing mode, on top of the Textarea of better-ink-ui  */

/*  external dependencies  */
import React                                                       from "react"
import { Box, Text, useInput, usePaste, useStdout, useWindowSize } from "ink"
import { Textarea, TextareaUtils, osc52 }                          from "better-ink-ui"

/*  internal dependencies  */
import type { TextOps }                                            from "./ink-editor-text.js"
import type { EditorMode, EditorModeFactory, EditorHost, EditorResult } from "./ink-editor-mode.js"
import type { Syntax }                                             from "./ink-editor-syntax.js"

const h = React.createElement

/*  styles of the highlighting of the mode  */
const STYLES = { highlight: { color: "black", backgroundColor: "yellow" } }

/*  the properties of the widget  */
export interface EditorProps {
    value:     string
    onChange:  (value: string) => void

    /*  rows of the text area (the status line takes one more row)  */
    height:    number

    /*  columns of the text area (default: the terminal width)  */
    width?:    number

    /*  whether keys go to the widget (default: true)  */
    focus?:    boolean

    /*  the creation of the editing mode (called once)  */
    mode:      EditorModeFactory

    /*  the file operations and the quitting for the commands of the mode  */
    host?:     EditorHost

    /*  the initially opened file, reported once on the status line  */
    file?:     EditorResult | null

    /*  the syntax highlighting of the text (see "ink-editor-syntax.ts"; keep its identity stable)  */
    syntax?:   Syntax | null
}

/*  the text area widget, driven by an editing mode  */
export function Editor (props: EditorProps): React.ReactElement {
    const [ , redraw ] = React.useReducer((n: number) => n + 1, 0)
    const { stdout }   = useStdout()
    const { columns }  = useWindowSize()
    const width        = Math.max(1, props.width ?? columns)

    /*  the wrapped rows by line of the last layout, so a layout re-wraps only the changed lines  */
    const cache = React.useMemo(() => new Map<string, readonly { column: number, text: string }[]>(), [ width ])

    /*  the text operations of the Textarea, so the mode agrees with it on graphemes, words, and rows  */
    const ops = React.useMemo((): TextOps => ({
        previous:  TextareaUtils.previous,
        next:      TextareaUtils.next,
        wordStart: TextareaUtils.wordStart,
        vertical:  (v, o, direction) => {
            const cursor = TextareaUtils.cursor(v, o)
            const rows   = TextareaUtils.rows({ value: v, width, cursor, cache })
            return TextareaUtils.vertical({ value: v, rows, cursor, direction })
        }
    }), [ width, cache ])

    /*  the editing mode, created once and re-bound to the current properties on each rendering  */
    const ref = React.useRef<EditorMode | null>(null)
    if (ref.current === null) {
        ref.current = props.mode(props.value, ops)
        if (props.file)
            ref.current.opened(props.file)
    }
    const mode = ref.current
    mode.bind({
        ops,
        height: props.height,
        emit:   props.onChange,
        clip:   (text) => { stdout.write(osc52(text)) },
        host:   props.host ?? null
    })
    mode.sync(props.value)

    /*  the highlighting of the mode, ahead of the syntax highlighting, as the first rule
        to claim a character keeps it (keeping their identity while unchanged)  */
    const highlight = mode.highlight()
    const syntax    = props.syntax ?? null
    const labels    = React.useMemo(() => [
        ...(highlight ? [ { pattern: highlight, label: "highlight" } ] : []),
        ...(syntax ? [ { ranges: syntax } ] : [])
    ], [ highlight, syntax ])

    /*  on a prompt of the status line, the cursor leaves the text area: the Textarea draws
        no cursor without focus, so then the keys and pastes are taken here instead  */
    const value  = mode.value
    const cursor = TextareaUtils.cursor(value, mode.off)
    const status = mode.status(cursor)
    const focus  = props.focus ?? true
    const prompt = status.prompt !== null
    const paste  = mode.paste?.bind(mode)
    useInput((input, key) => {
        mode.key(input, key)
        redraw()
    }, { isActive: focus && prompt })
    usePaste((text) => {
        paste?.(text)
        redraw()
    }, { isActive: focus && prompt })

    /*  the text area, padded with filler rows below the text end  */
    const filler = mode.filler()
    const rows   = filler !== "" ? TextareaUtils.rows({ value, width, cursor, cache }).length : props.height
    const shown  = Math.max(1, Math.min(rows, props.height))
    const area   = h(Box, { height: shown, flexShrink: 0, flexDirection: "column" },
        h(Textarea, {
            value,
            focus:             focus && !prompt,
            cursor,
            selection:         mode.selection(),
            labels,
            styles:            STYLES,
            maxRows:           props.height,
            cursorBlink:       mode.blink(),
            onChange:          (v) => { mode.onText(v); redraw() },
            onCursorChange:    (c) => { mode.onCursor(c); redraw() },
            onSelectionChange: (s) => { if (mode.onSelect(s)) redraw() },
            onPaste:           paste ? (text) => { paste(text); redraw() } : undefined,
            onKey:             (input, key) => {
                const handled = mode.key(input, key)
                redraw()
                return handled
            }
        }))
    const fillers = Array.from({ length: Math.max(0, props.height - shown) },
        (_, i) => h(Text, { key: `~${i}`, color: "blue" }, filler))

    /*  the status line with the prompt, or the message resp. the label and note, and the information  */
    const text = status.message || status.label + status.note
    const left = prompt
        ? h(Text, { wrap: "truncate-start" }, status.prompt, h(Text, { inverse: true }, " "))
        : status.message
            ? h(Text, { wrap: "truncate", color: status.error ? "red" : undefined }, status.message)
            : h(Text, { wrap: "truncate" }, h(Text, { bold: true }, status.label), status.note)

    /*  a long message overwrites the information and the keystroke hints (shown grey)  */
    let right = status.info
    let hints = status.hints
    if (prompt || TextareaUtils.textWidth(text) + TextareaUtils.textWidth(right + hints) >= width) {
        right = ""
        hints = ""
    }
    const line = h(Box, { height: 1, flexShrink: 0 },
        h(Box, { flexGrow: 1, flexShrink: 1 }, left),
        h(Box, { flexShrink: 0 }, h(Text, null, right, h(Text, { color: "gray" }, hints))))

    return h(Box, { flexDirection: "column", height: props.height + 1 }, area, fillers, line)
}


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

/*  Nano editing mode, adapting the Nano editing engine to the editor
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { literalRegExp }              from "./ink-editor-text.js"
import { Nano }                       from "./ink-editor-engine-nano.js"
import type { NanoOutcome }           from "./ink-editor-engine-nano.js"
import type { EditorKey, EditorBinding, EditorMode, EditorResult, EditorStatus } from "./ink-editor-mode.js"

/*  mapping of a key press onto Nano key tokens like "x", "^X", "M-U", or "Up"  */
const keyOf = (input: string, key: EditorKey): string[] => {
    const mod = key.ctrl ? "^" : key.meta ? "M-" : ""
    if (key.escape)                       return key.meta ? [ "Esc", "Esc" ] : [ "Esc" ]
    if (key.return)                       return [ "Enter" ]

    /*  Ctrl+J arrives as a plain linefeed, without the Ctrl modifier  */
    if (input === "\n")                   return [ "^J" ]
    if (key.tab)                          return [ key.shift ? "Sh-Tab" : "Tab" ]
    if (key.backspace)                    return [ `${mod}Bsp` ]
    if (key.delete)                       return [ `${mod}Del` ]
    if (key.upArrow)                      return [ `${mod}Up` ]
    if (key.downArrow)                    return [ `${mod}Down` ]
    if (key.leftArrow)                    return [ `${mod}Left` ]
    if (key.rightArrow)                   return [ `${mod}Right` ]
    if (key.pageUp)                       return [ `${mod}PgUp` ]
    if (key.pageDown)                     return [ `${mod}PgDn` ]
    if (key.home)                         return [ `${mod}Home` ]
    if (key.end)                          return [ `${mod}End` ]
    if (input === " " && mod !== "")      return [ `${mod}Space` ]
    if (mod !== "" && input.length === 1) return [ `${mod}${input.toUpperCase()}` ]
    return [ ...input ]
}

/*  the outcome of a file operation of the host, with the messages of Nano  */
const outcome = (r: EditorResult): NanoOutcome => {
    if ("error" in r) {
        if (r.error === "noname")
            return { message: "No file name", error: true }
        if (r.error === "exists")
            return { message: `File "${r.detail}" exists`, error: true, exists: true }
        if (r.error === "read")
            return { message: `Error reading ${r.detail}`, error: true }
        return { message: `Error writing ${r.detail}`, error: true }
    }
    return { message: `Wrote ${r.lines} line${r.lines === 1 ? "" : "s"}`, error: false }
}

/*  the Nano editing mode, on top of the Nano editing engine  */
export class NanoMode extends Nano implements EditorMode {
    /*  the highlighting of the replaced text (keeping its identity while unchanged)  */
    private hl: { text: string | null, re: RegExp | null } = { text: null, re: null }

    /*  re-bind the mode to the widget and the host  */
    bind (binding: EditorBinding) {
        const host  = binding.host
        this.ops    = binding.ops
        this.height = binding.height
        this.emit   = binding.emit
        this.clip   = binding.clip
        this.files  = host === null ? null : {
            name:     () => host.name(),
            modified: () => host.modified(),
            write:    (file, force, rename) => outcome(host.write(file, force, rename)),
            quit:     (failed) => { host.quit(failed) }
        }
    }

    /*  show the message of an opened file  */
    opened (result: EditorResult) {
        if ("error" in result)
            this.fail(outcome(result).message)
        else if (result.isNew)
            this.say("New File")
        else
            this.say(`Read ${result.lines} line${result.lines === 1 ? "" : "s"}`)
    }

    /*  the cursor blinks, the replaced text is highlighted, and the rows below the text end stay empty  */
    blink () {
        return true
    }
    highlight (): RegExp | null {
        const text = this.searched()
        if (this.hl.text !== text)
            this.hl = { text, re: text !== null ? literalRegExp(text, true) : null }
        return this.hl.re
    }
    filler () {
        return ""
    }

    /*  the status bar with the prompt or message, else the file and the main shortcuts  */
    status (): EditorStatus {
        const name = this.files?.name() || "New Buffer"
        return {
            prompt:  this.prompt(),
            message: this.message !== "" ? `[ ${this.message} ]` : "",
            error:   this.error,
            label:   "",
            note:    `${name}${this.files?.modified() ? "  Modified" : ""}`,
            info:    "",
            hints:   " ^G Help  ^O Write Out  ^W Where Is  ^K Cut  ^U Paste  ^X Exit "
        }
    }

    /*  handle a key press (all keys are taken from the Textarea)  */
    key (input: string, key: EditorKey): boolean {
        return this.keys(keyOf(input, key))
    }
}


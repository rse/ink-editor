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

/*  Emacs editing mode, adapting the Emacs editing engine to the editor
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { literalRegExp }              from "./ink-editor-text.js"
import { Emacs }                      from "./ink-editor-engine-emacs.js"
import type { EmacsOutcome }          from "./ink-editor-engine-emacs.js"
import type { EditorKey, EditorBinding, EditorMode, EditorResult, EditorStatus } from "./ink-editor-mode.js"

/*  mapping of a key press onto Emacs key tokens like "x", "C-x", "M-f", or "<up>"  */
const keyOf = (input: string, key: EditorKey): string[] => {
    const mods = (key.ctrl ? "C-" : "") + (key.meta ? "M-" : "")
    if (key.escape)                      return key.meta ? [ "ESC", "ESC" ] : [ "ESC" ]
    if (key.return)                      return [ `${mods}RET` ]

    /*  C-j arrives as a plain linefeed, without the Ctrl modifier  */
    if (input === "\n")                  return [ "C-j" ]
    if (key.tab)                         return [ key.shift ? "<backtab>" : "TAB" ]
    if (key.backspace)                   return [ `${mods}DEL` ]
    if (key.delete)                      return [ `${mods}<deletechar>` ]
    if (key.upArrow)                     return [ `${mods}<up>` ]
    if (key.downArrow)                   return [ `${mods}<down>` ]
    if (key.leftArrow)                   return [ `${mods}<left>` ]
    if (key.rightArrow)                  return [ `${mods}<right>` ]
    if (key.pageUp)                      return [ `${mods}<prior>` ]
    if (key.pageDown)                    return [ `${mods}<next>` ]
    if (key.home)                        return [ `${mods}<home>` ]
    if (key.end)                         return [ `${mods}<end>` ]
    if (input === " " && mods !== "")    return [ `${mods}SPC` ]
    if (key.ctrl && input.length === 1)  return [ `${mods}${input.toLowerCase()}` ]
    if (key.meta && input.length === 1)  return [ `M-${input}` ]
    return [ ...input ]
}

/*  the outcome of a file operation of the host, with the messages of Emacs  */
const outcome = (r: EditorResult, written: boolean): EmacsOutcome => {
    if ("error" in r) {
        if (r.error === "noname")
            return { message: "No file name", error: true }
        if (r.error === "exists")
            return { message: `File ${r.detail} exists`, error: true, exists: true }
        if (r.error === "read")
            return { message: `Opening input file: ${r.detail}`, error: true }
        return { message: `Opening output file: ${r.detail}`, error: true }
    }
    return { message: written ? `Wrote ${r.name}` : `Reverted buffer from file ${r.name}`, error: false }
}

/*  the Emacs editing mode, on top of the Emacs editing engine  */
export class EmacsMode extends Emacs implements EditorMode {
    /*  the highlighting of the searched text (keeping its identity while unchanged)  */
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
            write:    (file, force, rename) => outcome(host.write(file, force, rename), true),
            reload:   () => outcome(host.reload(), false),
            quit:     (failed) => { host.quit(failed) }
        }
    }

    /*  show the message of an opened file  */
    opened (result: EditorResult) {
        if ("error" in result)
            this.fail(outcome(result, false).message)
        else if (result.isNew)
            this.say("(New file)")
    }

    /*  the cursor blinks, the searched text is highlighted, and the rows below the text end stay empty  */
    blink () {
        return true
    }
    highlight (): RegExp | null {
        const text = this.searched()
        if (this.hl.text !== text)
            this.hl = { text, re: text !== null ? literalRegExp(text) : null }
        return this.hl.re
    }
    filler () {
        return ""
    }

    /*  the echo area with the prompt or message, else the mode line  */
    status ([ l, c ]: [ number, number ]): EditorStatus {
        const name   = this.files?.name() ?? ""
        const buffer = name === "" ? "*scratch*" : name.replace(/^.*\//, "")
        const flag   = this.files?.modified() ? "**" : "--"
        return {
            prompt:  this.prompt(),
            message: this.message !== "" ? this.message : this.echo(),
            error:   this.message !== "" && this.error,
            label:   "",
            note:    `-:${flag}-  ${buffer}`,
            info:    `(${l + 1},${c})  (Fundamental${this.defining() ? " Def" : ""}) `,
            hints:   ""
        }
    }

    /*  handle a key press (all keys are taken from the Textarea)  */
    key (input: string, key: EditorKey): boolean {
        return this.keys(keyOf(input, key))
    }
}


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

/*  VS Code-style editing mode, adapting the VS Code-style editing engine to the editor
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { literalRegExp }              from "./ink-editor-text.js"
import { Code }                       from "./ink-editor-engine-vscode.js"
import type { CodeOutcome }           from "./ink-editor-engine-vscode.js"
import type { EditorKey, EditorBinding, EditorMode, EditorResult, EditorStatus } from "./ink-editor-mode.js"

/*  mapping of a key press onto VS Code key tokens like "x", "ctrl+s", or "shift+alt+down"  */
const keyOf = (input: string, key: EditorKey): string[] => {
    const mods = (key.ctrl ? "ctrl+" : "") + (key.shift ? "shift+" : "") + (key.meta ? "alt+" : "")
    if (key.escape)                                   return [ "escape" ]
    if (key.return)                                   return [ `${mods}enter` ]
    if (key.tab)                                      return [ `${mods}tab` ]
    if (key.backspace)                                return [ `${mods}backspace` ]
    if (key.delete)                                   return [ `${mods}delete` ]
    if (key.upArrow)                                  return [ `${mods}up` ]
    if (key.downArrow)                                return [ `${mods}down` ]
    if (key.leftArrow)                                return [ `${mods}left` ]
    if (key.rightArrow)                               return [ `${mods}right` ]
    if (key.pageUp)                                   return [ `${mods}pageup` ]
    if (key.pageDown)                                 return [ `${mods}pagedown` ]
    if (key.home)                                     return [ `${mods}home` ]
    if (key.end)                                      return [ `${mods}end` ]
    if ((key.ctrl || key.meta) && input.length === 1) return [ `${mods}${input.toLowerCase()}` ]
    return [ ...input ]
}

/*  the outcome of a file operation of the host, with the messages of VS Code  */
const outcome = (r: EditorResult): CodeOutcome => {
    if ("error" in r) {
        if (r.error === "noname")
            return { message: "No file name", error: true }
        if (r.error === "exists")
            return { message: `File ${r.detail} exists`, error: true, exists: true }
        if (r.error === "read")
            return { message: `Failed to open ${r.detail}`, error: true }
        return { message: `Failed to save: ${r.detail}`, error: true }
    }
    return { message: `Saved ${r.name}`, error: false }
}

/*  the VS Code-style editing mode, on top of the VS Code-style editing engine  */
export class CodeMode extends Code implements EditorMode {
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
            write:    (file, force, rename) => outcome(host.write(file, force, rename)),
            quit:     (failed) => { host.quit(failed) }
        }
    }

    /*  show the message of an opened file  */
    opened (result: EditorResult) {
        if ("error" in result)
            this.fail(outcome(result).message)
        else if (result.isNew)
            this.say("New file")
    }

    /*  the cursor blinks, the searched text is highlighted, and the rows below the text end stay empty  */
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

    /*  the status bar with the prompt or message, else the file, the position, and the main shortcuts  */
    status ([ l, c ]: [ number, number ]): EditorStatus {
        const sel = this.selection()
        return {
            prompt:  this.prompt(),
            message: this.message,
            error:   this.error,
            label:   "",
            note:    `${this.files?.name() || "Untitled"}${this.files?.modified() ? " ●" : ""}`,
            info:    `Ln ${l + 1}, Col ${c + 1}${sel ? ` (${sel[1] - sel[0]} selected)` : ""}   `,
            hints:   "^S Save  ^Q Quit  ^F Find "
        }
    }

    /*  handle a key press (all keys are taken from the Textarea)  */
    key (input: string, key: EditorKey): boolean {
        return this.keys(keyOf(input, key))
    }
}


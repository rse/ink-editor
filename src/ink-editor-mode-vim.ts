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

/*  Vim editing mode, adapting the Vim editing engine to the editor
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import { lineAt, lineEnd }        from "./ink-editor-text.js"
import { Vim, toRegExp }          from "./ink-editor-engine-vim.js"
import type { Mode }              from "./ink-editor-engine-vim.js"
import type { EditorKey, EditorBinding, EditorMode, EditorHost, EditorError, EditorResult, EditorStatus } from "./ink-editor-mode.js"

/*  mapping of a key press onto Vim key tokens like "x" or "<C-r>"  */
const keyOf = (input: string, key: EditorKey): string[] => {
    if (key.escape)                     return [ "<Esc>" ]
    if (key.return)                     return [ "<CR>" ]
    if (key.tab)                        return [ "<Tab>" ]
    if (key.backspace)                  return [ key.meta || key.ctrl ? "<C-w>" : "<BS>" ]
    if (key.delete)                     return [ "<Del>" ]
    if (key.upArrow)                    return [ "<Up>" ]
    if (key.downArrow)                  return [ "<Down>" ]
    if (key.leftArrow)                  return [ "<Left>" ]
    if (key.rightArrow)                 return [ "<Right>" ]
    if (key.pageUp)                     return [ "<PageUp>" ]
    if (key.pageDown)                   return [ "<PageDown>" ]
    if (key.home)                       return [ "<Home>" ]
    if (key.end)                        return [ "<End>" ]
    if (key.ctrl && input.length === 1) return [ `<C-${input.toLowerCase()}>` ]

    /*  an Escape typed quickly before a key arrives as Meta+key  */
    if (key.meta && input.length === 1) return [ "<Esc>", input ]
    return [ ...input ]
}

/*  the mode labels of the command line  */
const LABELS: Record<Mode, string> = {
    normal: "", insert: "-- INSERT --", replace: "-- REPLACE --",
    visual: "-- VISUAL --", vline: "-- VISUAL LINE --", cmdline: ""
}

/*  the messages of the file operations of the host  */
const MODIFIED = "E37: No write since last change (add ! to override)"
const FAILURES: Record<EditorError["error"], (detail: string) => string> = {
    noname: () => "E32: No file name",
    exists: () => "E13: File exists (add ! to override)",
    read:   (detail) => `E484: Can't open file ${detail}`,
    write:  (detail) => `E212: Can't open file for writing: ${detail}`
}
const fileMessage = (r: EditorResult, written: boolean) => {
    if ("error" in r)
        return FAILURES[r.error](r.detail)
    if (!written && r.isNew)
        return `"${r.name}" [New]`
    return `"${r.name}" ${r.isNew ? "[New] " : ""}${!written && r.crlf ? "[dos] " : ""}` +
        `${r.lines}L, ${r.bytes}B${written ? " written" : ""}`
}

/*  the Ex commands of files and quitting, as their required abbreviation and optional rest  */
const COMMANDS = [ "w|rite", "wq|", "wqa|ll", "wa|ll", "x|it", "exi|t", "xa|ll", "q|uit", "qa|ll",
    "quita|ll", "cq|uit", "up|date", "e|dit", "sav|eas", "f|ile" ]
const commandOf = (cmd: string) => COMMANDS.map((c) => c.split("|"))
    .find(([ abbr, rest ]) => cmd.startsWith(abbr) && (abbr + rest).startsWith(cmd))?.join("")

/*  the file argument of an Ex command, with "%" expanded and "\ ", "\%", and "\\" unescaped  */
const fileArg = (host: EditorHost, arg: string): { file: string } | { error: string } => {
    if (arg.startsWith("!"))
        return { error: "E492: writing to a command is not supported" }
    if (arg.startsWith(">>"))
        return { error: "E492: appending to a file is not supported" }
    let empty = false
    const file = arg.replace(/\\([ %\\])|%/g, (_m: string, c?: string) => {
        if (c !== undefined)
            return c
        empty = empty || host.name() === ""
        return host.name()
    })
    return empty ? { error: "E499: Empty file name for '%' or '#'" } : { file }
}

/*  the Ex commands of files and quitting, on top of the host
    (a string is shown as message, null shows nothing, and undefined is an unknown command)  */
const fileCommand = (host: EditorHost, command: string, value: string): string | null | undefined => {
    const m = /^([a-zA-Z]+)(!?)\s*(.*)$/.exec(command)
    if (!m)
        return undefined
    const cmd = commandOf(m[1])
    if (cmd === undefined)
        return undefined
    const parsed = fileArg(host, m[3])
    if ("error" in parsed)
        return parsed.error
    const arg   = parsed.file
    const force = m[2] === "!"
    switch (cmd) {
        case "write":
            return fileMessage(host.write(arg, force), true)
        case "cquit":
            host.quit(true)
            return null
        case "quit": case "qall": case "quitall":
            if (host.modified() && !force)
                return MODIFIED
            host.quit()
            return null
        case "wq": case "xit": case "exit": case "wqall": case "xall": {
            if (cmd.startsWith("wq") || host.modified() || arg !== "") {
                const res = host.write(arg, force)
                if ("error" in res)
                    return fileMessage(res, true)
            }
            host.quit()
            return null
        }
        case "update": case "wall":
            return host.modified() ? fileMessage(host.write(arg, force), true) : null
        case "edit": {
            if (arg !== "" && arg !== host.name())
                return "E492: editing another file is not supported"
            if (host.name() === "")
                return FAILURES.noname("")
            if (host.modified() && !force)
                return MODIFIED
            return fileMessage(host.reload(), false)
        }
        case "saveas":
            if (arg === "")
                return "E471: Argument required"
            return fileMessage(host.write(arg, force, true), true)
        case "file": {
            if (arg !== "")
                return "E492: renaming the buffer is not supported"
            const name  = host.name() || "[No Name]"
            const lines = value === "" ? 0 : value.split("\n").length
            return `"${name}"${host.modified() ? " [Modified]" : ""} ${lines} line${lines === 1 ? "" : "s"}`
        }
    }
    return undefined
}

/*  the Vim editing mode, on top of the Vim editing engine  */
export class VimMode extends Vim implements EditorMode {
    /*  the highlighting of the last search pattern (keeping its identity while unchanged)  */
    private hl: { key: string, re: RegExp | null } = { key: ":", re: null }

    /*  re-bind the mode to the widget and the host  */
    bind (binding: EditorBinding) {
        const host  = binding.host
        this.ops    = binding.ops
        this.height = binding.height
        this.emit   = binding.emit
        this.clip   = binding.clip
        this.host   = host === null ? () => undefined : (command) => fileCommand(host, command, this.value)
    }

    /*  show the message of an opened file  */
    opened (result: EditorResult) {
        const text = fileMessage(result, false)
        if ("error" in result)
            this.fail(text)
        else
            this.say(text)
    }

    /*  the cursor blinks while typing text, the search matches are highlighted,
        and the rows below the text end are marked with "~"  */
    blink () {
        return this.mode === "insert" || this.mode === "replace"
    }
    highlight (): RegExp | null {
        const pattern = this.hlsearch && this.search ? this.search.pattern : ""
        const icase   = pattern !== "" && this.icase(pattern)
        const key     = `${icase ? "i" : ""}:${pattern}`
        if (this.hl.key !== key)
            this.hl = { key, re: pattern !== "" ? toRegExp(pattern, icase) : null }
        return this.hl.re
    }
    filler () {
        return "~"
    }

    /*  the command line with the mode, message, pending command, and ruler  */
    status ([ l, c ]: [ number, number ]): EditorStatus {
        const start = lineAt(this.value, l)
        const empty = lineEnd(this.value, start) === start
        const ruler = `${l + 1},${empty ? "0-1" : c + 1}`
        return {
            prompt:  this.mode === "cmdline" ? this.cmdKind + this.cmdText : null,
            message: this.message,
            error:   this.error,
            label:   LABELS[this.mode],
            note:    this.recording ? `recording @${this.recording}` : "",
            info:    `${this.pend.join("").padEnd(11)}${ruler.padEnd(14)}`,
            hints:   ""
        }
    }

    /*  handle a key press, leaving plain insert mode keys to the front end  */
    key (input: string, key: EditorKey): boolean {
        return this.keys(keyOf(input, key), true)
    }
}


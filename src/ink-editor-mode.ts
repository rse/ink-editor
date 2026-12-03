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

/*  the contract between the editor, its widget, and its editing modes
    (dependency-free: it knows nothing about React, Ink, or any terminal)  */

/*  internal dependencies  */
import type { TextOps } from "./ink-editor-text.js"

/*  a key press (structurally a subset of the "Key" of Ink)  */
export interface EditorKey {
    escape:     boolean
    return:     boolean
    tab:        boolean
    backspace:  boolean
    delete:     boolean
    upArrow:    boolean
    downArrow:  boolean
    leftArrow:  boolean
    rightArrow: boolean
    pageUp:     boolean
    pageDown:   boolean
    home:       boolean
    end:        boolean
    ctrl:       boolean
    meta:       boolean
    shift:      boolean
}

/*  the outcome of a file operation of the host: the file, or the failure  */
export type EditorFile   = { name: string, isNew: boolean, crlf: boolean, lines: number, bytes: number }
export type EditorError  = { error: "noname" | "exists" | "read" | "write", detail: string }
export type EditorResult = EditorFile | EditorError

/*  the file operations and the quitting of the host, used by the modes for their commands  */
export interface EditorHost {
    /*  the name of the edited file ("" for none), and whether its text is modified  */
    name     (): string
    modified (): boolean

    /*  write the text to a file ("" for the edited one), overwriting another existing file
        only with "force", and with "rename" making the written file the edited one  */
    write    (file: string, force: boolean, rename?: boolean): EditorResult

    /*  reload the text of the edited file  */
    reload   (): EditorResult

    /*  quit the editor, optionally with a failure exit status  */
    quit     (failed?: boolean): void
}

/*  the bindings of a mode to the widget and the host, re-bound on each rendering  */
export interface EditorBinding {
    ops:    TextOps
    height: number
    emit:   (value: string) => void
    clip:   (text: string) => void
    host:   EditorHost | null
}

/*  the status line, as drawn by the widget  */
export interface EditorStatus {
    /*  the input typed on the status line (with the cursor at its end), or null  */
    prompt:  string | null

    /*  a message, shown in place of the label and the note, and whether it is an error  */
    message: string
    error:   boolean

    /*  the label (like the mode) shown bold, and the note following it  */
    label:   string
    note:    string

    /*  the right-aligned information and the keystroke hints following it (shown grey),
        both dropped when they do not fit  */
    info:    string
    hints:   string
}

/*  an editing mode, driving the Textarea of the widget  */
export interface EditorMode {
    /*  re-bind the mode, take over an externally changed text, and report an opened file  */
    bind      (binding: EditorBinding): void
    sync      (value: string): void
    opened    (result: EditorResult): void

    /*  the text and the cursor offset to be drawn  */
    readonly value: string
    readonly off:   number

    /*  the selection to be drawn (undefined to leave it to the Textarea)  */
    selection (): [ number, number ] | null | undefined

    /*  whether the cursor blinks, the pattern to highlight, and the text of the rows below the end  */
    blink     (): boolean
    highlight (): RegExp | null
    filler    (): string

    /*  the status line, given the [ line, column ] cursor of the Textarea  */
    status    (cursor: [ number, number ]): EditorStatus

    /*  handle a key press (false for one left to the Textarea) and a bracketed paste
        (without the latter, the Textarea inserts a paste itself)  */
    key       (input: string, key: EditorKey): boolean
    paste?    (text: string): void

    /*  take over the text, cursor, and selection changes of the Textarea
        (the latter returning whether the mode took it over)  */
    onText    (value: string): void
    onCursor  (cursor: [ number, number ]): void
    onSelect  (selection: [ number, number ] | null): boolean
}

/*  the creation of a mode for an initial text and the text operations of the Textarea  */
export type EditorModeFactory = (value: string, ops: TextOps) => EditorMode


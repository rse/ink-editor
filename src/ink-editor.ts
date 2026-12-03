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

/*  internal dependencies  */
import type { EditorModeFactory } from "./ink-editor-mode"
import { VimMode }                from "./ink-editor-mode-vim"
import { EmacsMode }              from "./ink-editor-mode-emacs"
import { NanoMode }               from "./ink-editor-mode-nano"
import { CodeMode }               from "./ink-editor-mode-vscode"

/*  re-export the public API  */
export type *                                     from "./ink-editor-mode"
export type { TextOps }                           from "./ink-editor-text"
export type { Syntax, SyntaxRange, SyntaxStyle }  from "./ink-editor-syntax"
export type { EditorProps }                       from "./ink-editor-widget"
export { Editor }                                 from "./ink-editor-widget"
export { syntaxLanguage, syntaxLoad }             from "./ink-editor-syntax"
export { VimMode, EmacsMode, NanoMode, CodeMode }

/*  the editing modes, by their name  */
export const editorModes: Record<string, EditorModeFactory> = {
    vim:    (value, ops) => new VimMode(value, "", ops),
    emacs:  (value, ops) => new EmacsMode(value, ops),
    nano:   (value, ops) => new NanoMode(value, ops),
    vscode: (value, ops) => new CodeMode(value, ops)
}


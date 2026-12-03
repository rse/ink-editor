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

import path                  from "node:path"
import * as Vite             from "vite"
import { tscPlugin }         from "@wroud/vite-plugin-tsc"

export default Vite.defineConfig(({ mode }) => ({
    logLevel: "info",
    appType:  "custom",
    base:     "",
    root:     "",
    plugins: [
        tscPlugin({
            tscArgs: [
                "--build", "etc/tsc.json",
                ...(mode === "development" ? [ "--sourceMap" ] : [])
            ],
            packageManager: "npx",
            prebuild:       true
        }),

        /*  let the CLI import the library bundle instead of sharing a hashed chunk with it  */
        {
            name:    "ink-editor-cli",
            enforce: "pre" as const,
            resolveId (id: string, importer?: string) {
                if (id === "./ink-editor" && importer?.endsWith("ink-editor-cli.js"))
                    return { id: "./ink-editor.esm.js", external: "relative" as const }
                return null
            }
        }
    ],
    build: {
        rollupOptions: {
            /*  all non-relative imports (Node.js built-ins and NPM packages) stay external  */
            external: (id: string) => !id.startsWith(".") && !path.isAbsolute(id)
        },
        lib: {
            entry: {
                "ink-editor":     "dst-stage1/ink-editor.js",
                "ink-editor-cli": "dst-stage1/ink-editor-cli.js"
            },
            formats:  [ "es" ],
            fileName: (_format, entryName) => `${entryName}.esm.js`
        },
        target:                 "node22",
        outDir:                 "dst-stage2",
        assetsDir:              "",
        emptyOutDir:            false,
        chunkSizeWarningLimit:  750,
        assetsInlineLimit:      0,
        sourcemap:              (mode === "development"),
        minify:                 false,
        reportCompressedSize:   (mode === "production")
    }
}))


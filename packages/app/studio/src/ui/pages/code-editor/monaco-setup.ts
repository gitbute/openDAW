import "@/monaco/imports"
import * as monaco from "monaco-editor"
import "monaco-editor/esm/vs/language/typescript/monaco.contribution"
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution"
import declarations from "@opendaw/studio-scripting/api.declaration?raw"
import library from "@opendaw/studio-scripting/library?raw"
import {TopLevelReturn} from "./TopLevelReturn"
import {EditorCompilerOptions, EditorLibraryUris} from "./EditorCompilerOptions"

// Configure TypeScript defaults
const tsDefaults = monaco.languages.typescript.typescriptDefaults

tsDefaults.setEagerModelSync(true)

// Every script is a module (top-level await, no global leaks) without the user writing `export {}` (moduleDetection)
tsDefaults.setCompilerOptions({...EditorCompilerOptions})

tsDefaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
    onlyVisible: false,
    diagnosticCodesToIgnore: [TopLevelReturn]
})

tsDefaults.addExtraLib(library, EditorLibraryUris.library)
tsDefaults.addExtraLib(declarations, EditorLibraryUris.declarations)

export {monaco}
export type Monaco = typeof monaco
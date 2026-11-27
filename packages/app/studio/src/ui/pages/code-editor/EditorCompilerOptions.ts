// numeric enums (ES2020, ESNext, NodeJs, Preserve, Force) shared by Monaco and the typescript package, used by tests too
export const EditorCompilerOptions = {
    target: 7, module: 99, moduleResolution: 2, allowJs: true, noLib: true, checkJs: false, strict: true, jsx: 1,
    noEmit: false, sourceMap: true, esModuleInterop: true, allowSyntheticDefaultImports: true, moduleDetection: 3
} as const

export const EditorLibraryUris = {library: "file:///library.d.ts", declarations: "ts:opendaw.d.ts"} as const

import type {ScriptEntryPoints} from "@opendaw/studio-adapters"

// the code editor's entry point docs of a script device, one line each
export namespace ScriptEntryPointSummary {
    const firstParagraph = (text: string): string => text.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim()

    const line = ({signature, documentation}: ScriptEntryPoints.Entry): string => `- ${signature}: ${firstParagraph(documentation)}`

    export const of = ({className, methods, properties, globals}: ScriptEntryPoints.Api): string =>
        [`## Entry points of class ${className}`, ...methods.map(line), ...properties.map(line), ...globals.map(line)].join("\n")
}

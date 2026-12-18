export interface IndexReader {
    read<T>(source: IndexReader.Source, task: Promise<T>, fallback: T): Promise<T>
}

export namespace IndexReader {
    export type Source = "openDAW WebCLAP" | "Commons WebCLAP" | "community WebCLAP" | "local WebCLAP"
        | "stock soundfonts" | "local soundfonts"
        | "stock presets" | "dev presets" | "community presets" | "user presets"

    export const Optional: IndexReader = {
        read: (source, task, fallback) => task.catch(error => {
            console.warn(`${source} unavailable`, error)
            return fallback
        })
    }
}

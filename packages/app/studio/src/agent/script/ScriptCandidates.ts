import {Arrays, isAbsent, isDefined, isNull, Nullable, panic, UUID} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {BoxGraph} from "@opendaw/lib-box"
import type {AgentScriptEdits} from "@opendaw/studio-scripting"
import {TrackType} from "@opendaw/studio-adapters"
import {ModulationBox, TrackBox} from "@opendaw/studio-boxes"
import type {AgentScriptEnvironment, CandidateId, PreparedCandidate, ScriptRunResult} from "./AgentScriptRunner"

type Candidate = {
    graph: BoxGraph
    edits: AgentScriptEdits
    losses: ReadonlyArray<string>
    result: ScriptRunResult
    dependencies: ReadonlyArray<string>
}

type Retained = Candidate & {expires: number, timer: ReturnType<typeof setTimeout>}

const Lifetime = 10 * 60_000
const Capacity = 9
const MaxBytes = 8 * 1024 * 1024

const size = (edits: AgentScriptEdits): number => edits.updates.reduce((total, task) => {
    const overhead = total + 256
    switch (task.type) {
        case "new": return overhead + task.buffer.byteLength
        case "update-bytes": return overhead + task.bytes.byteLength
        case "update-primitive": return overhead + (typeof task.value === "string" ? 2 * task.value.length : 0)
        default: return overhead
    }
}, 0)

const lossesOf = (graph: BoxGraph, edits: AgentScriptEdits): ReadonlyArray<string> =>
    edits.updates.flatMap(task => {
        if (task.type !== "delete") {return []}
        const box = graph.findBox(task.uuid).unwrapOrNull()
        if (!(box instanceof ModulationBox || (box instanceof TrackBox && box.type.getValue() === TrackType.Value))) {return []}
        const target = box.target.targetVertex.mapOr(vertex =>
            vertex.isField() ? `${vertex.box.name}.${vertex.fieldName}` : vertex.box.name, "unbound")
        return [`${box instanceof ModulationBox ? "Modulation" : "Automation"} ${UUID.toString(task.uuid)} on ${target}`]
    })

const hasOrigin = (expected: BoxGraph, current: Nullable<BoxGraph>, edits: AgentScriptEdits): boolean =>
    expected === current && Arrays.equals(expected.checksum(), edits.checksum)

const ProjectChanged = "The open project changed. Compare again."

export class ScriptCandidates {
    readonly #environment: AgentScriptEnvironment
    readonly #prepared: WeakMap<PreparedCandidate, Candidate & {signal?: AbortSignal}>
    readonly #retained: Map<string, Retained>

    constructor(environment: AgentScriptEnvironment) {
        this.#environment = environment
        this.#prepared = new WeakMap()
        this.#retained = new Map()
    }

    async prepare(graph: Nullable<BoxGraph>, proposal: PreparedCandidate, signal?: AbortSignal): Promise<PreparedCandidate> {
        const {edits, result} = proposal
        if (isNull(graph) || isNull(edits) || !result.ok) {return proposal}
        if (!hasOrigin(graph, this.#current(), edits)) {return panic(ProjectChanged)}
        const losses = lossesOf(graph, edits)
        const prepared = {...proposal, losses}
        if (this.#environment.hasTemporarySamples?.()) {
            return {...prepared, previewOnly: "New temporary samples are discarded after preview."}
        }
        if (size(edits) > MaxBytes) {return {...prepared, previewOnly: "Recorded edits exceed the 8 MiB candidate limit."}}
        const dependencies = await this.#environment.dependencies?.(graph, edits) ?? Arrays.empty<string>()
        this.#prepared.set(prepared, {graph, result, edits, losses, dependencies, signal})
        return prepared
    }

    retain(prepared: PreparedCandidate): CandidateId {
        const candidate = this.#prepared.get(prepared)
        if (isAbsent(candidate)) {return panic(prepared.previewOnly ?? "Candidate unavailable. Compare again.")}
        this.#prepared.delete(prepared)
        const {signal, ...recording} = candidate
        signal?.throwIfAborted()
        if (!hasOrigin(candidate.graph, this.#current(), candidate.edits)) {return panic(ProjectChanged)}
        const oldest = this.#retained.keys().next()
        if (this.#retained.size >= Capacity && !oldest.done) {this.discard(oldest.value)}
        const id = UUID.toString(UUID.generate())
        const expires = Date.now() + Lifetime
        const timer = setTimeout(() => this.discard(id), Lifetime)
        this.#retained.set(id, {...recording, expires, timer})
        return {id, expiresAt: new Date(expires).toISOString()}
    }

    async validate(id: string, accepted: ReadonlyArray<string>): Promise<void> {
        const candidate = this.#lookup(id)
        const {graph, edits, losses, dependencies} = candidate
        if (!Arrays.equals(losses, accepted)) {
            return panic("The accepted losses do not match. Pass the exact losses list as acceptLosses after reviewing it.")
        }
        if (isAbsent(this.#environment.dependencies)) {return}
        const current = await Promises.tryCatch(this.#environment.dependencies(graph, edits))
        if (current.status === "rejected") {
            this.discard(id)
            return panic(`Could not verify candidate dependencies. Compare again. ${String(current.error)}`)
        }
        if (!Arrays.equals(dependencies, current.value)) {
            this.discard(id)
            return panic("A candidate dependency changed. Compare again.")
        }
    }

    consume(id: string): Candidate {
        const candidate = this.#lookup(id)
        this.discard(id)
        return candidate
    }

    discard(id: string): void {
        const entry = this.#retained.get(id)
        if (isDefined(entry)) {clearTimeout(entry.timer)}
        this.#retained.delete(id)
    }

    clear(): void {this.#retained.forEach((_, id) => this.discard(id))}

    #lookup(id: string): Retained {
        const entry = this.#retained.get(id)
        if (isAbsent(entry) || Date.now() >= entry.expires) {
            this.discard(id)
            return panic("Candidate unknown, expired or already used. Compare again.")
        }
        if (!hasOrigin(entry.graph, this.#current(), entry.edits)) {
            this.discard(id)
            return panic(ProjectChanged)
        }
        return entry
    }

    #current(): Nullable<BoxGraph> {return this.#environment.target().map(target => target.boxGraph).unwrapOrNull()}
}

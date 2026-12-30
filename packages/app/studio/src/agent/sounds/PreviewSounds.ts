import {isAbsent, isDefined, isNull, panic} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentJson, AgentTool, AgentToolResult, JsonObject, JsonValue, ToolProgress} from "@/agent/AgentTool"
import {RenderContext} from "@/agent/listen/RenderContext"
import {AudioClip} from "@/agent/listen/AudioClip"
import {ListenRequest} from "@/agent/listen/ListenRequest"
import {ListenFocus} from "@/agent/listen/ListenFocus"
import {SoundPreviewSpec} from "./SoundPreviewSpec"
import {PreviewBank} from "./PreviewBank"
import {SoundSource} from "./SoundSource"

export namespace PreviewSounds {
    const Notes: JsonObject = {
        type: "array", minItems: 1, maxItems: SoundPreviewSpec.MaxNotes,
        description: "Instead of pattern. Fractional sixteenth steps from 0, 16 per 4/4 bar. Velocity 0..1 or MIDI above 1.",
        items: {
            type: "object", additionalProperties: false, required: ["pitch", "startStep", "lengthSteps"],
            properties: {
                pitch: {type: "integer", minimum: 0, maximum: 127}, velocity: {type: "number", minimum: 0, maximum: 127},
                startStep: {type: "number", minimum: 0}, lengthSteps: {type: "number", exclusiveMinimum: 0}
            }
        }
    }

    const notesOf = (value: JsonValue, bars: JsonValue): JsonValue => {
        if (!Array.isArray(value)) {return panic("'notes' must be an array")}
        const end = (typeof bars === "number" ? bars : SoundPreviewSpec.DefaultBars) * 16
        return value.map((entry: JsonValue, index) => {
            if (!AgentJson.isJsonObject(entry) || Object.keys(entry).some(key => !["pitch", "velocity", "startStep", "lengthSteps"].includes(key))) {
                return panic(`notes[${index}] takes {pitch, startStep, lengthSteps, velocity?} in sixteenth steps`)
            }
            const {pitch, velocity, startStep, lengthSteps} = entry
            if (typeof startStep !== "number" || startStep < 0 || startStep >= end) {
                return panic(`notes[${index}].startStep must be in [0, ${end}) in sixteenth steps`)
            }
            if (typeof lengthSteps !== "number" || lengthSteps <= 0) {
                return panic(`notes[${index}].lengthSteps must be positive in sixteenth steps`)
            }
            return {pitch, position: startStep, duration: lengthSteps, ...(isDefined(velocity) ? {velocity} : {})}
        })
    }

    const sourceOf = ({bank, sounds, sound, variations, count, cursor}: JsonObject): JsonObject => {
        const sources = [isDefined(bank), isDefined(sounds), isDefined(sound) || isDefined(variations)]
        if (sources.filter(Boolean).length !== 1) {
            return panic(`Choose bank (up to ${PreviewBank.MaxCount} patches), sounds (up to ${SoundPreviewSpec.MaxVariations}), or sound with optional variations`)
        }
        if (isDefined(bank)) {
            if (!AgentJson.isJsonObject(bank)) {return panic("'bank' takes {device, folder?}")}
            return {sound: {device: bank.device}}
        }
        if (isDefined(count) || isDefined(cursor)) {return panic("'count' and 'cursor' require 'bank'")}
        if (isAbsent(sounds)) {return {}}
        if (!Array.isArray(sounds)) {return panic("'sounds' must be an array")}
        return {variations: sounds.map((entry: JsonValue, index) => {
            if (!AgentJson.isJsonObject(entry) || Object.keys(entry).some(key => !["device", "preset", "code", "params"].includes(key))) {
                return panic(`sounds[${index}] takes {device, preset?, code?, params?}`)
            }
            return {...entry, label: `${index + 1}. ${entry.preset ?? entry.device ?? "sound"}`}
        })}
    }

    export const create = (deps: RenderContext.Dependencies): AgentTool => {
        const {sandbox, supportsImages, views, viewsOf} = RenderContext.prepare(deps)
        const keys = views.map(({key}) => key)
        const properties: JsonObject = {
            ...SoundPreviewSpec.ListenProperties, ...PreviewBank.Properties, notes: Notes,
            sounds: {
                type: "array", minItems: 1, maxItems: SoundPreviewSpec.MaxVariations,
                description: "Up to four sounds in playback order, including returned candidate sounds and custom designs.",
                items: SoundPreviewSpec.ListenProperties.sound
            },
            focus: {...ListenFocus.Schema, description: "Zoom descriptors, views and playback into {from, to} seconds or {note} from 1."},
            views: {type: "array", items: {type: "string", enum: keys}, maxItems: keys.length},
            detail: {type: "string", enum: ["summary", "full"], description: "Full includes per-note descriptors."},
            audio: {type: "boolean", description: `One matched clip, up to ${AudioClip.MaxSecondsPerCall} s. ${AudioClip.Hearing}`}
        }
        const execute = async (args: JsonObject, signal?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> => {
            signal?.throwIfAborted()
            if (isAbsent(sandbox)) {return AgentToolResult.failure("Sound previews are unavailable here")}
            const unknown = Object.keys(args).find(key => !Object.hasOwn(properties, key))
            if (isDefined(unknown)) {return AgentToolResult.failure(`Unknown preview_sounds option '${unknown}'`)}
            const empty = Object.keys(args).find(key => isNull(args[key]))
            if (isDefined(empty)) {return AgentToolResult.failure(`Omit '${empty}' instead of passing null`)}
            if (Object.hasOwn(args, "audio") && typeof args.audio !== "boolean") {return AgentToolResult.failure("'audio' must be true or false")}
            const parsed = ListenRequest.parseArguments({
                ...args, ...sourceOf(args), ...(isDefined(args.notes) ? {notes: notesOf(args.notes, args.soundBars)} : {})
            }, keys)
            if (parsed.isFailure()) {return AgentToolResult.failure(parsed.failureReason())}
            const {source, views: requested, focus, detail} = parsed.result()
            if (source.kind !== "sound") {return AgentToolResult.failure("Supply a sound preview")}
            const {request, host, preview} = isDefined(args.bank)
                ? await PreviewBank.load(sandbox.host, args, source.request, signal)
                : {request: source.request, host: sandbox.host, preview: {}}
            if (request.variations.length * requested.length > ListenRequest.MaxSoundImages) {
                return AgentToolResult.failure(`At most ${ListenRequest.MaxSoundImages} images per call. Request fewer views or sounds.`)
            }
            progress?.("render")
            const result = await SoundSource.listen({...sandbox, host, signal}, request, {
                views: viewsOf(requested), focus, detail, supportsImages: supportsImages(), audio: args.audio === true, preview
            })
            progress?.("rendered")
            return result
        }
        return {
            name: "preview_sounds", resource: "sandbox", inputSchema: {type: "object", additionalProperties: false, properties},
            description: `Compare up to ${SoundPreviewSpec.MaxVariations} chosen sounds with {sounds:[a.sound,b.sound],notes} or try up to ${PreviewBank.MaxCount} odPlug or WebCLAP patches `
                + 'with {bank:{device:id,folder:path},pattern:"arp"}. Omit folder to sample across folders. Repeat the bank with cursor:nextCursor. '
                + "Use pattern or notes [{pitch,startStep,lengthSteps}] in sixteenths from zero. No edits. "
                + "Returns measurements and candidates[].sound for openDAW.addSound or compare_project_changes. "
                + "Adapt a patch with {...candidate.sound,params:[{path,value}]}. Get paths via browse_library({controls:[id]}) then select a module. "
                + 'Fill in this skeleton for {device:"stock:Apparat",code}. class Processor {noteOn(pitch,velocity,cent,id){} noteOff(id){} process(output,block){}}\n'
                + 'Write output[0] and output[1] from block.s0 up to but excluding block.s1. See browse_library({controls:["stock:Apparat"]}) for callbacks. '
                + `audio:true adds one matched clip in order, up to ${AudioClip.MaxSecondsPerCall} s. ${AudioClip.Hearing}`,
            execute: async (args, signal, _committed, progress) => {
                const result = await Promises.tryCatch(execute(args, signal, progress))
                return result.status === "resolved" ? result.value : AgentToolResult.failure(AgentJson.errorMessage(result.error))
            }
        }
    }
}

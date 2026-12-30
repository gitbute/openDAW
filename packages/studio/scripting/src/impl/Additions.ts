import {Field, IndexedBox} from "@opendaw/lib-box"
import {InstrumentFactories, PluginCatalogue, PluginManifest} from "@opendaw/studio-adapters"
import {asInstanceOf, int, isDefined, Optional, panic} from "@opendaw/lib-std"
import {AnyDevice, AudioEffects, MIDIEffects} from "../Api"
import {ScriptAddition, ScriptDeviceRole, ScriptPreset} from "../ScriptHostProtocol"
import {Context} from "./Context"
import {AudioUnitFacade, AudioUnitImpls, InstrumentAudioUnitImpl} from "./AudioUnits"
import {Presets} from "./Presets"
import {ProjectImpl} from "./ProjectImpl"
import {DeviceBoxes} from "./devices/DeviceBoxes"
import {AudioEffectImpls} from "./devices/AudioEffects"
import {MIDIEffectImpls} from "./devices/MIDIEffects"
import {SoundfontImpl} from "./devices/PluginInstrumentImpls"
import {ApparatImpl, WclapInstrumentImpl} from "./devices/Instruments"

export type AdditionTarget = { readonly context: Context, readonly unit: Optional<AudioUnitFacade> }

export namespace Additions {
    export const HostPrefixes: ReadonlyArray<string> = ["odplug:", "preset:", "soundfont:", "wclap:", "community:"]

    export const target = (value: unknown): AdditionTarget => {
        if (value instanceof AudioUnitFacade) {return {context: value.context, unit: value}}
        if (value instanceof ProjectImpl) {return {context: value.context, unit: undefined}}
        return panic(new TypeError("add: target must be the project (instruments) or a unit (effects)"))
    }

    export const stockRole = (key: string): Optional<ScriptDeviceRole> => {
        if (Object.hasOwn(InstrumentFactories.Named, key)) {return "instrument"}
        if (Object.hasOwn(DeviceBoxes.AudioEffectLabels, key)) {return "audio-effect"}
        if (Object.hasOwn(DeviceBoxes.MIDIEffectLabels, key)) {return "midi-effect"}
        return undefined
    }

    const roleOfPreset = ({category}: ScriptPreset): ScriptDeviceRole =>
        category === "instrument" || category === "audio-unit" ? "instrument"
            : category === "midi-effect" || category === "midi-effect-chain" ? "midi-effect" : "audio-effect"

    const roleOf = (addition: ScriptAddition): ScriptDeviceRole => {
        switch (addition.type) {
            case "preset":
                return roleOfPreset(addition.preset)
            case "soundfont":
                return "instrument"
            case "odplug":
            case "wclap":
                return addition.role
            case "script":
                return addition.device === "Apparat" ? "instrument" : addition.device === "Werkstatt" ? "audio-effect" : "midi-effect"
        }
    }

    const newUnit = (id: string, {context, unit}: AdditionTarget, key: string, label: string): InstrumentAudioUnitImpl => {
        if (isDefined(unit)) {
            return panic(new TypeError(`add: '${id}' is an instrument, pass the project to create a new instrument unit ` +
                "(openDAW.applyPreset swaps the instrument of an existing unit)"))
        }
        return AudioUnitImpls.createInstrumentUnit(context, key, label, key === "Wclap")
    }

    const chainOf = (id: string, {unit}: AdditionTarget): AudioUnitFacade => isDefined(unit) ? unit
        : panic(new TypeError(`add: '${id}' is an effect, pass the unit whose chain takes it`))

    const at = (field: Field, index: Optional<int>): int =>
        IndexedBox.insertOrder(field, isDefined(index) ? Math.max(0, Math.round(index)) : Number.MAX_SAFE_INTEGER)

    export const stock = (id: string, target: AdditionTarget, key: string, index: Optional<int>): AnyDevice => {
        const role = stockRole(key)
        if (!isDefined(role)) {return panic(new RangeError(`add: '${id}' is no stock device`))}
        if (key === "Wclap" || key === "WclapMidi") {return panic(new TypeError(DeviceBoxes.PluginByAdd))}
        return create(id, target, key, role, index)
    }

    export const installed = (id: string): PluginManifest => {
        const plugin = PluginCatalogue.added.find(entry => "odplug:" + entry.id === id)
        if (!isDefined(plugin)) {return panic(`Install '${id}' in the Studio device browser first`)}
        const {key, kind} = plugin
        if (stockRole(key) === kind || PluginCatalogue.added.some(entry =>
            entry.kind === kind && entry.key === key && entry.id !== plugin.id)) {
            return panic(`Ambiguous device key '${key}' for '${id}'`)
        }
        return plugin
    }

    const create = (id: string, target: AdditionTarget, key: string, role: ScriptDeviceRole, index: Optional<int>): AnyDevice => {
        switch (role) {
            case "instrument":
                return newUnit(id, target, key, DeviceBoxes.instrumentFacts(key).defaultName).instrument
            case "audio-effect":
                return chainOf(id, target).addAudioEffect(key as keyof AudioEffects, undefined, index)
            case "midi-effect":
                return chainOf(id, target).addMIDIEffect(key as keyof MIDIEffects, undefined, index)
        }
    }

    const wclap = (id: string, target: AdditionTarget, addition: Extract<ScriptAddition, { type: "wclap" }>,
                   index: Optional<int>): AnyDevice => {
        const {role, url, clapId, name} = addition
        const {context} = target
        return context.edit(() => {
            if (role === "instrument") {
                const plugin = asInstanceOf(newUnit(id, target, "Wclap", name).instrument, WclapInstrumentImpl)
                plugin.box.url.setValue(url)
                plugin.box.clapId.setValue(clapId)
                return plugin
            }
            const unit = chainOf(id, target)
            if (role === "midi-effect") {
                const field = unit.box.midiEffects
                const box = DeviceBoxes.createWclapMIDIEffect(context.boxGraph, field, at(field, index), name)
                box.url.setValue(url)
                box.clapId.setValue(clapId)
                return MIDIEffectImpls.wrap(context, box)
            }
            const field = unit.box.audioEffects
            const box = DeviceBoxes.createWclapAudioEffect(context.boxGraph, field, at(field, index), name)
            box.url.setValue(url)
            box.clapId.setValue(clapId)
            return AudioEffectImpls.wrap(context, box)
        })
    }

    const script = (id: string, target: AdditionTarget, addition: Extract<ScriptAddition, { type: "script" }>,
                    index: Optional<int>): AnyDevice => {
        const {device, code, name} = addition
        return target.context.edit(() => {
            if (device === "Apparat") {
                const apparat = asInstanceOf(newUnit(id, target, "Apparat", name).instrument, ApparatImpl)
                apparat.code = code
                return apparat
            }
            const unit = chainOf(id, target)
            const created = device === "Werkstatt"
                ? unit.addAudioEffect("Werkstatt", {label: name}, index)
                : unit.addMIDIEffect("Spielwerk", {label: name}, index)
            created.code = code
            return created
        })
    }

    export const apply = (id: string, target: AdditionTarget, addition: ScriptAddition, index: Optional<int>): AnyDevice => {
        const role = roleOf(addition)
        switch (addition.type) {
            case "odplug": {
                const plugin = installed(id)
                if (plugin.id !== addition.id || plugin.kind !== role) {return panic("Installed odPlug changed. Browse again.")}
                return create(id, target, plugin.key, role, index)
            }
            case "preset": {
                const {preset} = addition
                if (role !== "instrument") {
                    return Presets.insertInto(chainOf(id, target), preset, isDefined(index) ? Math.max(0, Math.round(index)) : Number.MAX_SAFE_INTEGER)
                }
                return target.context.edit(() => Presets.apply(newUnit(id, target, "Vaporisateur", preset.name), preset))
            }
            case "soundfont":
                return target.context.edit(() => {
                    const player = asInstanceOf(newUnit(id, target, "Soundfont", addition.name).instrument, SoundfontImpl)
                    player.file = {uuid: addition.uuid, name: addition.name}
                    return player
                })
            case "wclap":
                return wclap(id, target, addition, index)
            case "script":
                return script(id, target, addition, index)
        }
    }
}

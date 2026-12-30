import {Box, SchemaBox} from "@opendaw/lib-box"
import {asInstanceOf, isDefined, Optional, panic, UUID} from "@opendaw/lib-std"
import {InstrumentFactories, PluginCatalogue, PluginPresets, ScriptDeclaration} from "@opendaw/studio-adapters"
import {ModulationBox, TrackBox, WclapInstrumentBox, WerkstattParameterBox} from "@opendaw/studio-boxes"
import {
    AddSoundOptions, Api, InstrumentAudioUnit, Project, Sample, SetSoundOptions, SoundSpec, StockInstrumentKey
} from "../Api"
import {ScriptHostProtocol} from "../ScriptHostProtocol"
import {InstrumentAudioUnitImpl} from "./AudioUnits"
import {Additions} from "./Additions"
import {DeviceBoxes} from "./devices/DeviceBoxes"
import {Presets} from "./Presets"
import {SoundParameters} from "./SoundParameters"

export namespace Sounds {
    const checkDevice = (device: Optional<string>): void => {
        if (device === "Tape" || device === "MIDIOutput") {return panic(`${device} cannot play a note-driven sound`)}
    }

    const sampleOf = async (host: Pick<ScriptHostProtocol, "listSamples">, device: string): Promise<Sample> => {
        const uuid = device.slice("sample:".length).trim()
        return (await host.listSamples()).find(entry => entry.uuid === uuid)
            ?? panic(`Unknown sample '${device}': find ids with listSamples()`)
    }

    const checkLosses = (box: Box): void => {
        const losses = Array.from(box.graph.dependenciesOf(box).boxes)
            .filter(entry => entry instanceof TrackBox || entry instanceof ModulationBox)
            .map(entry => `${entry instanceof TrackBox ? "automation lane" : "modulation link"} ${UUID.toString(entry.address.uuid)}`)
        if (losses.length > 0) {panic(`setSound would remove ${losses.join(", ")}. Review before passing {acceptLosses: true}`)}
    }

    const presetOf = async (unit: InstrumentAudioUnitImpl, preset: string): Promise<void> => {
        const loaded = await unit.context.host.fetchPreset(preset.trim().replace(/^preset:/, ""))
        if (loaded.category !== "instrument" && loaded.category !== "audio-unit") {
            return panic(`'${preset}' is not an instrument preset`)
        }
        unit.context.edit(() => Presets.replaceInstrument(unit.context, loaded, unit.box, true))
    }

    const isStock = (key: string): key is StockInstrumentKey =>
        key !== "Wclap" && Object.hasOwn(InstrumentFactories.Named, key)

    const replace = async (unit: InstrumentAudioUnitImpl, device: string): Promise<void> => {
        const {context, label} = unit
        if (device.startsWith("sample:")) {
            const sample = await sampleOf(context.host, device)
            unit.setInstrument("Nano", {sample, fixedPitch: true, oneShot: true})
        } else if (device.startsWith("preset:")) {
            await presetOf(unit, device)
        } else if (device.startsWith("community:") || device.startsWith("soundfont:") || device.startsWith("wclap:")) {
            const addition = await context.host.fetchAddition(device)
            if (addition.type === "wclap" && addition.role === "instrument") {
                context.edit(() => {
                    unit.instrumentBox.delete()
                    const box = DeviceBoxes.createInstrument(context.boxGraph, "Wclap", unit.box.input, label, true)
                    const plugin = asInstanceOf(box, WclapInstrumentBox)
                    plugin.url.setValue(addition.url)
                    plugin.clapId.setValue(addition.clapId)
                })
            } else if (addition.type === "soundfont") {
                unit.setInstrument("Soundfont").file = {uuid: addition.uuid, name: addition.name}
            } else if (addition.type === "script" && addition.device === "Apparat") {
                unit.setInstrument("Apparat").code = addition.code
            } else {return panic(`${device} is not an instrument`)}
        } else if (device.startsWith("odplug:")) {
            const plugin = Additions.installed(device)
            if (plugin.kind !== "instrument" || plugin.schema?.tags?.content === "audio") {
                return panic(`${device} is not a note instrument`)
            }
            context.edit(() => {
                unit.instrumentBox.delete()
                DeviceBoxes.createInstrument(context.boxGraph, plugin.key, unit.box.input, label)
            })
        } else if (isStock(device)) {
            unit.setInstrument(device)
        } else {return panic(`Unknown instrument '${device}'`)}
    }

    const configure = async (unit: InstrumentAudioUnitImpl, {preset, code, params = []}: SoundSpec,
                             warnings: Optional<Array<string>>, subject: string): Promise<void> => {
        const instrument = unit.instrument
        if (isDefined(preset)) {
            const box = unit.instrumentBox
            const plugin = PluginCatalogue.added.find(entry => entry.boxType === box.name)
            if (instrument.key === "Wclap") {
                await instrument.loadPreset(preset)
            } else if (isDefined(plugin) && box instanceof SchemaBox && !preset.startsWith("preset:")) {
                const addition = await unit.context.host.fetchAddition("odplug:" + plugin.id, preset)
                if (addition.type !== "odplug" || addition.id !== plugin.id || !isDefined(addition.file)) {
                    return panic(`Unknown preset '${preset}' for ${plugin.name}`)
                }
                const file = addition.file
                unit.context.edit(() => PluginPresets.apply(box, file, file.presets[0]))
            } else {await presetOf(unit, preset)}
        }
        const current = unit.instrument
        if (isDefined(code)) {
            if (current.key !== "Apparat") {return panic(`'code' needs an Apparat instrument, the sound is ${current.key}`)}
            current.code = code
        }
        if (current.key === "Apparat" && current.code.trim().length === 0) {return panic("Apparat needs 'code'")}
        if (current.key === "Wclap") {
            await SoundParameters.applyWclapParams(current, params, subject, warnings)
        } else {
            SoundParameters.applyParams(current, params, subject, warnings)
        }
    }

    export const add = async (api: Api, project: Project, sound: SoundSpec,
                              {label, warnings}: AddSoundOptions = {}): Promise<InstrumentAudioUnit> => {
        const device = sound.device?.replace(/^stock:/, "") ?? "Vaporisateur"
        checkDevice(device)
        const added = device.startsWith("sample:")
            ? project.addInstrumentUnit("Nano", {}, {sample: await sampleOf(api, device), fixedPitch: true, oneShot: true})
            : (await api.add(device.includes(":") ? device : "stock:" + device, project)).audioUnit
        const unit = asInstanceOf(added, InstrumentAudioUnitImpl)
        await configure(unit, sound, warnings, `params (${device})`)
        if (isDefined(label)) {unit.label = label}
        return unit
    }

    export const set = async (unit: InstrumentAudioUnitImpl, sound: SoundSpec,
                              {acceptLosses, warnings}: SetSoundOptions = {}): Promise<void> => {
        const device = sound.device?.replace(/^stock:/, "")
        const {instrument, label} = unit
        if (instrument.key === "Tape") {return panic(`'${label}' plays audio regions (Tape)`)}
        checkDevice(device)
        if (acceptLosses !== true) {
            const nativePreset = instrument.key === "Wclap" || (isDefined(sound.preset) && !sound.preset.startsWith("preset:")
                && PluginCatalogue.added.some(plugin => plugin.boxType === unit.instrumentBox.name))
            if (isDefined(device) || (isDefined(sound.preset) && !nativePreset)) {
                checkLosses(unit.instrumentBox)
            } else if (isDefined(sound.code) && instrument.key === "Apparat") {
                const declared = new Set(ScriptDeclaration.parseParams(sound.code).map(param => param.label))
                for (const {box} of instrument.box.parameters.pointerHub.incoming()) {
                    if (!declared.has(asInstanceOf(box, WerkstattParameterBox).label.getValue())) {checkLosses(box)}
                }
            }
        }
        if (isDefined(device)) {await replace(unit, device)}
        await configure(unit, sound, warnings, `params (${label})`)
        if (unit.label !== label) {unit.label = label}
    }
}

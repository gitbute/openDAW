import {WclapDeviceBox, WclapInstrumentBox, WclapMidiEffectBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {asInstanceOf, float, int, isDefined, Nullable, panic, UUID} from "@opendaw/lib-std"
import {WclapParameter, WclapStep} from "../../Api"
import {ScriptWclapParameter} from "../../ScriptHostProtocol"
import {Context} from "../Context"
import {Facade} from "../Common"
import {Guard} from "../Guard"

export type WclapHostBox = WclapDeviceBox | WclapInstrumentBox | WclapMidiEffectBox

// CLAP_PARAM_IS_HIDDEN | CLAP_PARAM_IS_READONLY, set by the studio on parameters the plugin no longer offers
const NotAutomatable = (1 << 2) | (1 << 3)

const IsStepped = 1 << 0
const IsBypass = 1 << 4
const IsEnum = 1 << 16
const MaxListed = 40

// what the plugin showed for a parameter during this run: its steps and the text of the last value asked
type Shown = { steps: ReadonlyArray<WclapStep>, value: float, text: string }

const shown = new WeakMap<WclapParameterBox, Shown>()

// devices whose plugin this run loaded (ready or loadPreset), so their texts are known
const loaded = new WeakSet<WclapHostBox>()

const NumberWithUnit = /^([-+]?(?:\d+\.?\d*|\.\d+))\s*(.*)$/

// the plugin read a number as a different one in the same unit ("26 dB" shown as "-24.00 dB"): it wrapped or clamped
const misread = (wanted: string, text: string): boolean => {
    const asked = NumberWithUnit.exec(wanted)
    const shown = NumberWithUnit.exec(text.trim())
    if (!isDefined(asked) || !isDefined(shown)) {return false}
    const unit = asked[2].trim().toLowerCase()
    if (unit.length > 0 && unit !== shown[2].trim().toLowerCase()) {return false}
    const [want, got] = [Number(asked[1]), Number(shown[1])]
    return Math.abs(want - got) > Math.max(0.15 * Math.abs(want), 0.5)
}

const hostBoxOf = (box: WclapParameterBox): WclapHostBox => {
    const owner = box.owner.targetVertex.unwrap(`${box.label.getValue()} has no device`).box
    if (owner instanceof WclapDeviceBox || owner instanceof WclapInstrumentBox || owner instanceof WclapMidiEffectBox) {return owner}
    return panic(`${owner.name} is no WebCLAP device`)
}

const automatable = (hub: WclapHostBox): ReadonlyArray<WclapParameterBox> => hub.parameters.pointerHub.incoming()
    .map(({box}) => asInstanceOf(box, WclapParameterBox))
    .filter(box => (box.flags.getValue() & NotAutomatable) === 0)

const baseOf = (box: WclapParameterBox): string => {
    const module = box.module.getValue().trim()
    return module.length > 0 ? `${module}/${box.label.getValue()}` : box.label.getValue()
}

// "module/label", "#id" appended where that still repeats
const pathOf = (box: WclapParameterBox): string => {
    const base = baseOf(box)
    const twins = automatable(hostBoxOf(box)).filter(other => baseOf(other) === base)
    return twins.length > 1 ? `${base}#${box.clapId.getValue() >>> 0}` : base
}

const sameValue = (a: float, b: float): boolean => Math.fround(a) === Math.fround(b)

// every client derives the same uuid as WclapParameters.parameterUuid (studio-core), so the studio's later report finds the box
const parameterUuid = (deviceUuid: UUID.Bytes, clapId: int): UUID.Bytes => {
    const bytes = new Uint8Array(deviceUuid)
    new DataView(bytes.buffer).setUint32(0, new DataView(bytes.buffer).getUint32(0) ^ clapId)
    bytes[15] ^= 0xA5
    return bytes as UUID.Bytes
}

export class WclapParameterImpl extends Facade<WclapParameterBox> implements WclapParameter {
    static wrap(context: Context, box: WclapParameterBox): WclapParameterImpl {
        return context.facade(box, () => new WclapParameterImpl(context, box))
    }

    declare value: float

    private constructor(context: Context, box: WclapParameterBox) {
        super(context, box)
        this.bind({value: box.value})
    }

    get id(): int {return this.box.clapId.getValue() >>> 0}
    get label(): string {return this.box.label.getValue()}
    get module(): string {return this.box.module.getValue()}
    get path(): string {return pathOf(this.box)}
    get min(): float {return this.box.min.getValue()}
    get max(): float {return this.box.max.getValue()}
    get defaultValue(): float {return this.box.defaultValue.getValue()}
    get kind(): WclapParameter["kind"] {
        const flags = this.box.flags.getValue()
        return (flags & IsBypass) !== 0 ? "bypass" : (flags & IsEnum) !== 0 ? "enum" : (flags & IsStepped) !== 0 ? "stepped" : "continuous"
    }
    get steps(): ReadonlyArray<WclapStep> {return shown.get(this.box)?.steps ?? []}
    get text(): Nullable<string> {
        const value = this.value
        const known = shown.get(this.box)
        if (!isDefined(known)) {
            if (!loaded.has(hostBoxOf(this.box))) {
                return panic(new RangeError(`${this.path}: the plugin's texts are unknown until await device.ready() (or loadPreset)`))
            }
            return null
        }
        if (sameValue(known.value, value) && known.text.length > 0) {return known.text}
        return known.steps.find(step => sameValue(step.value, value))?.text ?? null
    }

    async setText(text: string): Promise<float> {
        const wanted = Guard.string(text, "text").trim()
        const lower = wanted.toLowerCase()
        const step = this.steps.find(entry => entry.text === wanted) ?? this.steps.find(entry => entry.text.toLowerCase() === lower)
        const value = isDefined(step) ? step.value : (await this.context.host.queryWclap({
            type: "parse", ...this.#plugin(), id: this.id, text: wanted
        })).value
        if (!isDefined(value)) {
            return panic(new RangeError(`${this.path}: the plugin cannot read '${wanted}'` +
                (this.steps.length > 0 ? `. Steps: ${this.steps.map(entry => entry.text).join(", ")}` : "")))
        }
        if (value < this.min || value > this.max) {return panic(await this.#outOfRange(wanted))}
        const previous = this.value
        this.value = value
        const result = await this.format()
        if (!isDefined(step) && misread(wanted, result)) {
            this.value = previous
            await this.format()
            return panic(await this.#outOfRange(wanted, result))
        }
        return this.value
    }

    async format(value?: float): Promise<string> {
        const asked = isDefined(value) ? Guard.finite(value, "value") : this.value
        const [text] = await this.#texts([asked])
        shown.set(this.box, {steps: this.steps, value: asked, text})
        return text
    }

    #plugin(): { url: string, clapId: string } {
        const device = hostBoxOf(this.box)
        return {url: device.url.getValue(), clapId: device.clapId.getValue()}
    }

    async #texts(values: ReadonlyArray<float>): Promise<ReadonlyArray<string>> {
        const {texts} = await this.context.host.queryWclap({
            type: "texts", ...this.#plugin(), values: values.map(value => ({id: this.id, value}))
        })
        return values.map((value, index) => texts[index] ?? String(value))
    }

    async #outOfRange(wanted: string, shownAs?: string): Promise<RangeError> {
        const [low, high] = await this.#texts([this.min, this.max])
        return new RangeError(`${this.path}: '${wanted}' is out of range (${low} to ${high})` +
            (isDefined(shownAs) ? `, the plugin read it as '${shownAs}'` : "") + ". Nothing was set, pass a value inside the range")
    }
}

export class WclapSupport {
    readonly #context: Context
    readonly #box: WclapHostBox

    constructor(context: Context, box: WclapHostBox) {
        this.#context = context
        this.#box = box
    }

    get clapId(): string {return this.#box.clapId.getValue()}
    get url(): string {return this.#box.url.getValue()}

    get parameters(): ReadonlyArray<WclapParameterImpl> {
        const parameters = this.#all()
        if (parameters.length === 0 && !loaded.has(this.#box)) {
            return panic(new RangeError(`'${this.clapId}' has no parameters yet: await device.ready() loads the plugin for this script`))
        }
        return parameters
    }

    #all(): ReadonlyArray<WclapParameterImpl> {
        return automatable(this.#box).map(box => WclapParameterImpl.wrap(this.#context, box))
    }

    parameter(key: string | int): WclapParameterImpl {
        const parameters = this.#all()
        if (parameters.length === 0) {
            return panic(new RangeError(`'${this.clapId}' has no parameters yet: await device.ready() loads the plugin for this script`))
        }
        if (typeof key === "number") {
            return parameters.find(parameter => parameter.id === key)
                ?? panic(new RangeError(`No parameter with id ${key} in '${this.clapId}'`))
        }
        const wanted = Guard.string(key, "key").trim()
        const lower = wanted.toLowerCase()
        const byId = /^#?\d+$/.test(wanted) ? Number(wanted.replace("#", "")) : -1
        const matches: ReadonlyArray<(parameter: WclapParameterImpl) => boolean> = [
            parameter => parameter.path === wanted,
            parameter => parameter.label === wanted,
            parameter => parameter.path.toLowerCase() === lower,
            parameter => parameter.label.toLowerCase() === lower,
            parameter => parameter.id === byId
        ]
        for (const match of matches) {
            const found = parameters.filter(match)
            if (found.length === 1) {return found[0]}
            if (found.length > 1) {
                return panic(new RangeError(`'${wanted}' names ${found.length} parameters of '${this.clapId}', ` +
                    `use a path or id: ${found.map(parameter => `"${parameter.path}" (id ${parameter.id})`).join(", ")}`))
            }
        }
        const listed = parameters.slice(0, MaxListed).map(parameter => parameter.path).join(", ")
        return panic(new RangeError(`No parameter '${wanted}' in '${this.clapId}'. Paths: ${listed}` +
            (parameters.length > MaxListed ? `, ... (${parameters.length - MaxListed} more)` : "")))
    }

    async ready(): Promise<ReadonlyArray<WclapParameterImpl>> {
        const {url, clapId} = this.#query()
        const {parameters} = await this.#context.host.queryWclap({type: "describe", url, clapId, state: this.#box.pluginState.getValue()})
        const reported = parameters.filter(parameter => (parameter.flags & NotAutomatable) === 0)
        this.#context.edit(() => {
            const existing = new Map(automatable(this.#box).map(box => [box.clapId.getValue() >>> 0, box]))
            for (const parameter of reported) {
                if (existing.has(parameter.id)) {continue}
                WclapParameterBox.create(this.#context.boxGraph, parameterUuid(this.#box.address.uuid, parameter.id), box => {
                    box.owner.refer(this.#box.parameters)
                    box.label.setValue(parameter.name)
                    box.module.setValue(parameter.module)
                    box.clapId.setValue(parameter.id | 0)
                    box.min.setValue(parameter.min)
                    box.max.setValue(parameter.max)
                    box.flags.setValue(parameter.flags)
                    box.defaultValue.setValue(parameter.defaultValue)
                    box.value.setValue(parameter.value)
                })
            }
        })
        loaded.add(this.#box)
        await this.#show(reported)
        return this.#all()
    }

    async presets(): Promise<ReadonlyArray<string>> {
        const {url, clapId} = this.#query()
        return (await this.#context.host.queryWclap({type: "describe", url, clapId, state: this.#box.pluginState.getValue()})).presets
    }

    async loadPreset(name: string): Promise<void> {
        const {url, clapId} = this.#query()
        const {state, parameters} = await this.#context.host.queryWclap({type: "preset", url, clapId, name: Guard.string(name, "name")})
        if (this.#all().length === 0) {await this.ready()}
        loaded.add(this.#box)
        const values = new Map(parameters.map(parameter => [parameter.id, parameter]))
        this.#context.edit(() => {
            if (isDefined(state)) {
                this.#box.pluginState.setValue(state)
                this.#box.state.setValue("")
            }
            for (const box of automatable(this.#box)) {
                const reported = values.get(box.clapId.getValue() >>> 0)
                if (isDefined(reported)) {box.value.setValue(reported.value)}
            }
        })
        await this.#show(parameters)
    }

    #query(): { url: string, clapId: string } {
        const url = this.url
        const clapId = this.clapId
        if (url.length === 0 || clapId.length === 0) {return panic(new RangeError("The WebCLAP device names no plugin"))}
        return {url, clapId}
    }

    // the texts of the current values, asked again only for values the plugin did not report
    async #show(reported: ReadonlyArray<ScriptWclapParameter>): Promise<void> {
        const byId = new Map(reported.map(parameter => [parameter.id, parameter]))
        const boxes = automatable(this.#box)
        const unknown = boxes.filter(box => !sameValue(byId.get(box.clapId.getValue() >>> 0)?.value ?? Number.NaN, box.value.getValue()))
        const {url, clapId} = this.#query()
        const {texts} = unknown.length === 0 ? {texts: []} : await this.#context.host.queryWclap({
            type: "texts", url, clapId, values: unknown.map(box => ({id: box.clapId.getValue() >>> 0, value: box.value.getValue()}))
        })
        const asked = new Map(unknown.map((box, index) => [box, texts[index] ?? null]))
        for (const box of boxes) {
            const parameter = byId.get(box.clapId.getValue() >>> 0)
            const steps = parameter?.steps ?? shown.get(box)?.steps ?? []
            const text = asked.has(box) ? asked.get(box) ?? "" : parameter?.text ?? ""
            if (text.length > 0 || steps.length > 0) {shown.set(box, {steps, value: box.value.getValue(), text})}
        }
    }
}

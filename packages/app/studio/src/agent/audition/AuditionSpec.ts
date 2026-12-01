import {Attempt, Attempts, int, isDefined, Optional} from "@opendaw/lib-std"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"

export type ParamValue = number | boolean | string

export type ParamSetting = { readonly path: string, readonly value: ParamValue }

export type SoundSpec = {
    readonly device: Optional<string>
    readonly preset: Optional<string>
    readonly code: Optional<string>
    readonly params: ReadonlyArray<ParamSetting>
}

export type EffectSpec = { readonly device: string, readonly code: Optional<string>, readonly params: ReadonlyArray<ParamSetting> }

export type AuditionNote = { readonly pitch: int, readonly position: number, readonly duration: number, readonly velocity: number }

export type AuditionPattern = "sustain" | "quarters" | "8ths" | "16ths" | "offbeats" | "chord-stabs" | "chords" | "arp"

export type AuditionVariation = {
    readonly label: string, readonly sound: SoundSpec, readonly effects: ReadonlyArray<EffectSpec>
}

export type AuditionRequest = {
    readonly effects: ReadonlyArray<EffectSpec>
    readonly notes: ReadonlyArray<AuditionNote>
    readonly pattern: Optional<AuditionPattern>
    readonly bpm: number
    readonly bars: int
    readonly variations: ReadonlyArray<AuditionVariation>
}

export namespace AuditionSpec {
    export const MaxVariations = 4
    export const MaxBars = 4
    export const MaxEffects = 8
    export const MaxNotes = 256
    export const MaxParams = 64
    export const DefaultBpm = 120
    export const DefaultBars = 2
    export const DefaultRoot = 48
    export const DefaultPattern: AuditionPattern = "quarters"
    export const Patterns: ReadonlyArray<AuditionPattern> = ["sustain", "quarters", "8ths", "16ths", "offbeats", "chord-stabs", "chords", "arp"]
    export const UnsupportedInstruments: ReadonlyArray<string> = ["Tape", "MIDIOutput"]

    const ParamsRules = "'path' is a property path exactly as device_reference lists it (e.g. 'cutoff', 'lfo.rate', 'oscillators.1.volume'); for Apparat/Werkstatt it is a '// @param' label and 'value' is in the param's own unit; for a WebCLAP it is a parameter path, label or id (device_reference wclap:<clapId>) and a string 'value' is read by the plugin ('-12 dB', 'Saw')."

    export const paramsSchema = (subject: string): JsonObject => ({
        type: "array",
        maxItems: MaxParams,
        description: `${subject} settings. ${ParamsRules}`,
        items: {
            type: "object",
            additionalProperties: false,
            properties: {
                path: {type: "string"},
                value: {anyOf: [{type: "number"}, {type: "boolean"}, {type: "string"}, {type: "null"}], description: "null means -Infinity (e.g. a volume switched off), which JSON cannot carry"}
            },
            required: ["path", "value"]
        }
    })

    const soundProperties = (subject: string): JsonObject => ({
        device: {type: "string", description: "Instrument key as device_reference lists it (e.g. 'Apparat', 'Vaporisateur', 'Nano'), a WebCLAP instrument 'wclap:<clapId>' or a library sample 'sample:<uuid>' (browse kind sample; a Nano plays it whole at its own pitch on every note, fixedPitch/oneShot on; params set the Nano). Optional when 'preset' is given."},
        preset: {type: "string", description: "Preset uuid from browse (for a WebCLAP: one of its own preset names); loaded first, then 'code' and 'params' apply on top."},
        code: {type: "string", description: "Apparat script source (the same code you would assign to apparat.code)."},
        params: paramsSchema(subject)
    })

    const effectsSchema = (description: string): JsonObject => ({
        type: "array",
        maxItems: MaxEffects,
        description,
        items: {
            type: "object",
            additionalProperties: false,
            properties: {
                device: {type: "string", description: "Audio effect key as device_reference lists it (e.g. 'Reverb', 'Werkstatt') or a WebCLAP effect 'wclap:<clapId>'."},
                code: {type: "string", description: "Werkstatt script source."},
                params: paramsSchema("Effect")
            },
            required: ["device"]
        }
    })

    const NotesSchema: JsonObject = {
        type: "array",
        maxItems: MaxNotes,
        description: "Notes to play instead of a pattern: pitch is MIDI (60 = middle C); position and duration are 16th steps from the start (4 per beat, 16 per 4/4 bar, fractions allowed); velocity 0..1 (above 1 read as MIDI 1..127), default 0.8.",
        items: {
            type: "object",
            additionalProperties: false,
            properties: {
                pitch: {type: "integer", minimum: 0, maximum: 127},
                position: {type: "number", minimum: 0},
                duration: {type: "number", minimum: 0.01},
                velocity: {type: "number", minimum: 0, maximum: 127}
            },
            required: ["pitch", "position", "duration"]
        }
    }

    const PatternSchema: JsonObject = {
        type: "string",
        enum: [...Patterns],
        description: "Built-in note pattern when 'notes' is omitted (default 'quarters'): sustain (one held note, last half bar free for the release), quarters, 8ths, 16ths, offbeats (8th offbeats), chord-stabs (short minor triads on the offbeats), chords (held minor 7th chord per bar), arp (16th minor arpeggio)."
    }

    // params whose path/value rules are stated once elsewhere in the same schema
    export const ShortParamsSchema: JsonObject = {
        type: "array",
        maxItems: MaxParams,
        items: {
            type: "object",
            additionalProperties: false,
            properties: {path: {type: "string"}, value: {anyOf: [{type: "number"}, {type: "boolean"}, {type: "string"}, {type: "null"}]}},
            required: ["path", "value"]
        }
    }

    const shortEffectsSchema = (description: string): JsonObject => ({
        type: "array",
        maxItems: MaxEffects,
        description,
        items: {
            type: "object",
            additionalProperties: false,
            properties: {device: {type: "string"}, code: {type: "string"}, params: ShortParamsSchema},
            required: ["device"]
        }
    })

    /** Request properties as listen takes them next to its own: every shared rule is stated once. */
    export const ListenProperties: JsonObject = {
        sound: {
            type: "object",
            additionalProperties: false,
            description: "Listen to this instrument instead of the project, in a throwaway sandbox. Every variation starts from it.",
            properties: {
                ...soundProperties("Instrument"),
                params: {
                    ...ShortParamsSchema,
                    description: `Instrument settings; these rules hold for every 'params' in this tool: ${ParamsRules} A null value means -Infinity (e.g. a volume switched off).`
                }
            }
        },
        effects: shortEffectsSchema("Audio effects after the instrument, in order (every variation starts from them): device is an audio effect key as device_reference lists it (e.g. 'Reverb', 'Werkstatt') or 'wclap:<clapId>', code a Werkstatt script."),
        notes: NotesSchema,
        pattern: PatternSchema,
        root: {type: "integer", minimum: 0, maximum: 127, description: "Root pitch of the pattern (default 48 = C3)."},
        bpm: {type: "number", minimum: 30, maximum: 300, description: "Tempo (default 120), 4/4."},
        soundBars: {type: "integer", minimum: 1, maximum: MaxBars, description: `Bars the sound plays (default ${DefaultBars}); a 1 s tail is added.`},
        variations: {
            type: "array",
            minItems: 1,
            maxItems: MaxVariations,
            description: "Alternatives to 'sound', each rendered separately: 'params' merge over the base params, 'code'/'preset' replace them, another 'device' starts from scratch; 'effects' override the base effect at the same index (params merge by path, another device replaces it, extra entries append).",
            items: {
                type: "object",
                additionalProperties: false,
                properties: {
                    label: {type: "string"}, device: {type: "string"}, preset: {type: "string"}, code: {type: "string"},
                    params: ShortParamsSchema, effects: shortEffectsSchema("Effect overrides by index.")
                },
                required: ["label"]
            }
        }
    }

    /** Request properties as listen takes them next to its own (bars there doubles as the project bar range). */
    export const Properties: JsonObject = {
        sound: {
            type: "object",
            additionalProperties: false,
            description: "Listen to this instrument instead of the project: it plays the pattern or notes in a throwaway sandbox project (the open project is never touched). Every variation starts from it.",
            properties: soundProperties("Instrument")
        },
        effects: effectsSchema("Audio effects after the instrument, in order (every variation starts from them)."),
        notes: NotesSchema,
        pattern: PatternSchema,
        root: {type: "integer", minimum: 0, maximum: 127, description: "Root pitch of the pattern (default 48 = C one octave below middle C)."},
        bpm: {type: "number", minimum: 30, maximum: 300, description: "Tempo (default 120), 4/4."},
        soundBars: {type: "integer", minimum: 1, maximum: MaxBars, description: `Bars the sound plays (default ${DefaultBars}); a 1 s tail is added.`},
        variations: {
            type: "array",
            minItems: 1,
            maxItems: MaxVariations,
            description: "Alternatives to compare, each rendered separately. Each overrides the base sound: 'params' are merged over the base params, 'code'/'preset' replace them, a different 'device' starts from scratch. 'effects' override the base effect at the same index (params merge by path, another device replaces it, extra entries are appended). Omit to render the base sound alone.",
            items: {
                type: "object",
                additionalProperties: false,
                properties: {
                    label: {type: "string", description: "Short unique name"}, ...soundProperties("Instrument"),
                    effects: effectsSchema("Effect overrides by index for this variation, e.g. [{device: \"Reverb\", params: [{path: \"decay\", value: 0.8}]}].")
                },
                required: ["label"]
            }
        }
    }



    const isObject = (value: Optional<JsonValue>): value is JsonObject =>
        isDefined(value) && typeof value === "object" && !Array.isArray(value)

    const isArray = (value: Optional<JsonValue>): value is ReadonlyArray<JsonValue> => Array.isArray(value)

    const isPattern = (value: JsonValue): value is AuditionPattern => Patterns.some(pattern => pattern === value)

    export const isSample = (device: Optional<string>): device is `sample:${string}` => isDefined(device) && device.startsWith("sample:")

    const optionalString = (value: Optional<JsonValue>, name: string): Attempt<Optional<string>, string> => {
        if (!isDefined(value)) {return Attempts.ok(undefined)}
        return typeof value === "string" ? Attempts.ok(value) : Attempts.err(`'${name}' must be a string`)
    }

    const parseParams = (value: Optional<JsonValue>, name: string): Attempt<ReadonlyArray<ParamSetting>, string> => {
        if (!isDefined(value)) {return Attempts.ok([])}
        if (!isArray(value)) {return Attempts.err(`'${name}' must be a list of {path, value}`)}
        if (value.length > MaxParams) {return Attempts.err(`'${name}' has ${value.length} entries; at most ${MaxParams}`)}
        const settings: Array<ParamSetting> = []
        for (const entry of value) {
            if (!isObject(entry)) {return Attempts.err(`'${name}' entries must be objects {path, value}`)}
            const {path, value: setting} = entry
            if (typeof path !== "string" || path.trim().length === 0) {return Attempts.err(`'${name}' entries need a non-empty 'path'`)}
            if (!isDefined(setting) && Object.hasOwn(entry, "value")) {
                settings.push({path: path.trim(), value: -Infinity})
                continue
            }
            if (typeof setting !== "number" && typeof setting !== "boolean" && typeof setting !== "string") {
                return Attempts.err(`'${name}' entry '${path}' needs a number, boolean, string or null (-Infinity) 'value'`)
            }
            if (typeof setting === "number" && !Number.isFinite(setting)) {return Attempts.err(`'${name}' entry '${path}' is not finite`)}
            settings.push({path: path.trim(), value: setting})
        }
        return Attempts.ok(settings)
    }

    export const parseSound = (value: JsonObject, name: string): Attempt<SoundSpec, string> => {
        const {device: deviceValue, preset: presetValue, code: codeValue, params: paramsValue} = value
        const device = optionalString(deviceValue, `${name}.device`)
        if (device.isFailure()) {return Attempts.err(device.failureReason())}
        const preset = optionalString(presetValue, `${name}.preset`)
        if (preset.isFailure()) {return Attempts.err(preset.failureReason())}
        const code = optionalString(codeValue, `${name}.code`)
        if (code.isFailure()) {return Attempts.err(code.failureReason())}
        const params = parseParams(paramsValue, `${name}.params`)
        if (params.isFailure()) {return Attempts.err(params.failureReason())}
        const deviceName = device.result()
        if (isDefined(deviceName) && UnsupportedInstruments.includes(deviceName)) {
            return Attempts.err(`'${name}.device' ${deviceName} cannot play a sound (no note-driven audio)`)
        }
        return Attempts.ok({device: deviceName, preset: preset.result(), code: code.result(), params: params.result()})
    }

    export const mergeSound = (base: SoundSpec, override: SoundSpec): SoundSpec => {
        if (isDefined(override.device) && override.device !== base.device) {return override}
        const overridden = new Set(override.params.map(({path}) => path))
        return {
            device: base.device,
            preset: override.preset ?? base.preset,
            code: override.code ?? base.code,
            params: [...base.params.filter(({path}) => !overridden.has(path)), ...override.params]
        }
    }

    export const mergeEffects = (base: ReadonlyArray<EffectSpec>, override: ReadonlyArray<EffectSpec>): ReadonlyArray<EffectSpec> => [
        ...base.map((effect, index) => {
            const other = override[index]
            if (!isDefined(other)) {return effect}
            const merged = mergeSound({...effect, preset: undefined}, {...other, preset: undefined})
            return {device: merged.device ?? other.device, code: merged.code, params: merged.params}
        }),
        ...override.slice(base.length)
    ]

    // two variations that set the same sound and chain render the same audio
    export const identicalPairs = (variations: ReadonlyArray<AuditionVariation>): ReadonlyArray<[string, string]> => {
        const keyOf = ({sound, effects}: AuditionVariation): string => JSON.stringify({sound, effects})
        return variations.flatMap((variation, index) => variations.slice(index + 1)
            .filter(other => keyOf(other) === keyOf(variation))
            .map((other): [string, string] => [variation.label, other.label]))
    }

    const parseVariations = (value: Optional<JsonValue>, base: SoundSpec,
                             effects: ReadonlyArray<EffectSpec>): Attempt<ReadonlyArray<AuditionVariation>, string> => {
        if (!isDefined(value)) {return Attempts.ok([{label: "base", sound: base, effects}])}
        if (!isArray(value) || value.length === 0) {return Attempts.err("'variations' must be a non-empty list")}
        if (value.length > MaxVariations) {return Attempts.err(`${value.length} variations; listen renders at most ${MaxVariations} per call`)}
        const variations: Array<AuditionVariation> = []
        for (const [index, entry] of value.entries()) {
            if (!isObject(entry)) {return Attempts.err(`'variations[${index}]' must be an object`)}
            const {label} = entry
            if (typeof label !== "string" || label.trim().length === 0) {return Attempts.err(`'variations[${index}].label' must be a non-empty string`)}
            if (variations.some(variation => variation.label === label.trim())) {return Attempts.err(`Duplicate variation label '${label}'`)}
            const sound = parseSound(entry, `variations[${index}]`)
            if (sound.isFailure()) {return Attempts.err(sound.failureReason())}
            const overrides = parseEffects(entry.effects, `variations[${index}].effects`)
            if (overrides.isFailure()) {return Attempts.err(overrides.failureReason())}
            variations.push({label: label.trim(), sound: mergeSound(base, sound.result()), effects: mergeEffects(effects, overrides.result())})
        }
        return Attempts.ok(variations)
    }

    export const parseEffects = (value: Optional<JsonValue>, name: string = "effects"): Attempt<ReadonlyArray<EffectSpec>, string> => {
        if (!isDefined(value)) {return Attempts.ok([])}
        if (!isArray(value)) {return Attempts.err(`'${name}' must be a list of {device, params?}`)}
        if (value.length > MaxEffects) {return Attempts.err(`${value.length} effects; at most ${MaxEffects}`)}
        const effects: Array<EffectSpec> = []
        for (const [index, entry] of value.entries()) {
            if (!isObject(entry)) {return Attempts.err(`'${name}[${index}]' must be an object`)}
            const {device, code, params: paramsValue} = entry
            if (typeof device !== "string" || device.length === 0) {return Attempts.err(`'${name}[${index}].device' must be an effect key`)}
            if (isDefined(code) && typeof code !== "string") {return Attempts.err(`'${name}[${index}].code' must be a string`)}
            const params = parseParams(paramsValue, `${name}[${index}].params`)
            if (params.isFailure()) {return Attempts.err(params.failureReason())}
            effects.push({device, code: typeof code === "string" ? code : undefined, params: params.result()})
        }
        return Attempts.ok(effects)
    }

    const parseNotes = (value: JsonValue): Attempt<ReadonlyArray<AuditionNote>, string> => {
        if (!isArray(value) || value.length === 0) {return Attempts.err("'notes' must be a non-empty list of {pitch, position, duration, velocity?}")}
        if (value.length > MaxNotes) {return Attempts.err(`${value.length} notes; at most ${MaxNotes}`)}
        const notes: Array<AuditionNote> = []
        for (const [index, entry] of value.entries()) {
            if (!isObject(entry)) {return Attempts.err(`'notes[${index}]' must be an object`)}
            const {pitch, position, duration, velocity} = entry
            if (typeof pitch !== "number" || !Number.isInteger(pitch) || pitch < 0 || pitch > 127) {
                return Attempts.err(`'notes[${index}].pitch' must be an integer 0..127`)
            }
            if (typeof position !== "number" || !Number.isFinite(position) || position < 0) {
                return Attempts.err(`'notes[${index}].position' must be a number >= 0 (16th steps)`)
            }
            if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
                return Attempts.err(`'notes[${index}].duration' must be a number > 0 (16th steps)`)
            }
            if (isDefined(velocity) && (typeof velocity !== "number" || velocity < 0 || velocity > 127)) {
                return Attempts.err(`'notes[${index}].velocity' must be a number 0..1 (or MIDI 1..127)`)
            }
            const level = typeof velocity === "number" ? (velocity > 1 ? velocity / 127 : velocity) : 0.8
            notes.push({pitch, position, duration, velocity: level})
        }
        return Attempts.ok(notes)
    }

    const MinorTriad: ReadonlyArray<int> = [0, 3, 7]
    const MinorSeventh: ReadonlyArray<int> = [0, 3, 7, 10]
    const ArpSteps: ReadonlyArray<int> = [0, 3, 7, 12, 15, 12, 7, 3]

    const repeat = (bars: int, perBar: int, create: (step: int, index: int) => ReadonlyArray<AuditionNote>): ReadonlyArray<AuditionNote> =>
        Array.from({length: bars * perBar}, (_value, index) => create(index * (16 / perBar), index)).flat()

    export const patternNotes = (pattern: AuditionPattern, root: int, bars: int): ReadonlyArray<AuditionNote> => {
        const note = (pitch: int, position: number, duration: number, velocity: number = 0.8): AuditionNote =>
            ({pitch: Math.max(0, Math.min(127, pitch)), position, duration, velocity})
        switch (pattern) {
            case "sustain":
                return [note(root, 0, Math.max(4, bars * 16 - 8))]
            case "quarters":
                return repeat(bars, 4, step => [note(root, step, 3)])
            case "8ths":
                return repeat(bars, 8, (step, index) => [note(root, step, 1.5, index % 2 === 0 ? 0.85 : 0.65)])
            case "16ths":
                return repeat(bars, 16, (step, index) => [note(root, step, 0.75, index % 4 === 0 ? 0.9 : index % 2 === 0 ? 0.7 : 0.55)])
            case "offbeats":
                return repeat(bars, 4, step => [note(root, step + 2, 1.5)])
            case "chord-stabs":
                return repeat(bars, 4, step => MinorTriad.map(interval => note(root + 12 + interval, step + 2, 1)))
            case "chords":
                return repeat(bars, 1, step => MinorSeventh.map(interval => note(root + 12 + interval, step, 15, 0.7)))
            case "arp":
                return repeat(bars, 16, (step, index) => [note(root + 12 + ArpSteps[index % ArpSteps.length], step, 0.9, index % 4 === 0 ? 0.85 : 0.65)])
        }
    }

    export const StepPpqn = 240

    /** Notes written in PPQN (as run_script positions are) do not fit the rendered 16th steps; read them as PPQN then. */
    export const fromPpqnIfNeeded = (notes: ReadonlyArray<AuditionNote>, barSteps: number): ReadonlyArray<AuditionNote> => {
        const outOfRange = notes.some(note => note.position >= barSteps)
        const ppqnLike = notes.every(note => note.position % 15 === 0 && note.duration % 15 === 0)
        const fits = notes.every(note => note.position / StepPpqn < barSteps)
        return outOfRange && ppqnLike && fits
            ? notes.map(note => ({...note, position: note.position / StepPpqn, duration: note.duration / StepPpqn})) : notes
    }

    const numberIn = (value: Optional<JsonValue>, name: string, fallback: number, min: number, max: number,
                      integer: boolean): Attempt<number, string> => {
        if (!isDefined(value)) {return Attempts.ok(fallback)}
        if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
            return Attempts.err(`'${name}' must be ${integer ? "an integer" : "a number"} ${min}..${max}`)
        }
        return Attempts.ok(value)
    }

    export const parseArguments = (args: JsonObject): Attempt<AuditionRequest, string> => {
        const {sound: soundValue, effects: effectsValue, notes: notesValue, pattern: patternValue, root: rootValue,
            bpm: bpmValue, soundBars: barsValue, variations: variationsValue} = args
        if (!isObject(soundValue)) {return Attempts.err("'sound' is required: {device?, preset?, code?, params?}")}
        const base = parseSound(soundValue, "sound")
        if (base.isFailure()) {return Attempts.err(base.failureReason())}
        const effects = parseEffects(effectsValue)
        if (effects.isFailure()) {return Attempts.err(effects.failureReason())}
        const variations = parseVariations(variationsValue, base.result(), effects.result())
        if (variations.isFailure()) {return Attempts.err(variations.failureReason())}
        const unspecified = variations.result().find(({sound}) => !isDefined(sound.device) && !isDefined(sound.preset))
        if (isDefined(unspecified)) {return Attempts.err(`Variation '${unspecified.label}' has neither a 'device' nor a 'preset'`)}
        const sampled = variations.result().find(({sound}) => isSample(sound.device) && (isDefined(sound.preset) || isDefined(sound.code)))
        if (isDefined(sampled)) {return Attempts.err(`Variation '${sampled.label}': a sample: sound takes no 'preset' or 'code' (params set its Nano)`)}
        const bpm = numberIn(bpmValue, "bpm", DefaultBpm, 30, 300, false)
        if (bpm.isFailure()) {return Attempts.err(bpm.failureReason())}
        const bars = numberIn(barsValue, "soundBars", DefaultBars, 1, MaxBars, true)
        if (bars.isFailure()) {return Attempts.err(bars.failureReason())}
        const root = numberIn(rootValue, "root", DefaultRoot, 0, 127, true)
        if (root.isFailure()) {return Attempts.err(root.failureReason())}
        if (isDefined(notesValue) && isDefined(patternValue)) {return Attempts.err("Pass either 'notes' or 'pattern', not both")}
        if (isDefined(patternValue) && !isPattern(patternValue)) {return Attempts.err(`'pattern' must be one of ${Patterns.join(", ")}`)}
        const pattern: Optional<AuditionPattern> = isDefined(notesValue) ? undefined
            : isDefined(patternValue) && isPattern(patternValue) ? patternValue : DefaultPattern
        const parsedNotes = isDefined(pattern) ? Attempts.ok(patternNotes(pattern, root.result(), bars.result())) : parseNotes(notesValue ?? null)
        if (parsedNotes.isFailure()) {return Attempts.err(parsedNotes.failureReason())}
        const notes = Attempts.ok(fromPpqnIfNeeded(parsedNotes.result(), bars.result() * 16))
        const barSteps = bars.result() * 16
        const late = notes.result().findIndex(note => note.position >= barSteps)
        if (late >= 0) {
            const position = notes.result()[late].position
            const ppqnHint = position >= 60 && position % 60 === 0 ? `; positions are 16th steps (1 = one 16th), ${position} looks like PPQN (divide by 240)` : ""
            return Attempts.err(`Note ${late} starts at step ${position}, after the ${bars.result()} rendered bar(s) (${barSteps} steps)${ppqnHint}`)
        }
        return Attempts.ok({effects: effects.result(), notes: notes.result(), pattern, bpm: bpm.result(), bars: bars.result(),
            variations: variations.result()})
    }
}

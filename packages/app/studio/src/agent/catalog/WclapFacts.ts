// What a plugin's parameters do not tell: note maps and behaviours, from the bundles' docs (open-webclap ports/openrb)
export namespace WclapFacts {
    const OpenRbDrums = (machine: "808" | "909"): ReadonlyArray<string> => [
        "Play (param 0) defaults to Pattern (1): the machine then runs its own 32 patterns on the transport (bank A holds " +
        `factory patterns) and sounds without any notes. Set it to Notes (0) to play only the notes of your regions: ` +
        "device.parameter(\"Play\").value = 0 (or await device.parameter(\"Play\").setText(\"Notes\")).",
        "Notes play the instruments in both modes, General MIDI drum keys: 35/36 BD, 38/40 SD, 41/43 LT, 45/47 MT, 48/50 HT, " +
        "37 RS, 39 CP, 42/44 closed hat, 46 open hat, 49/57 " + (machine === "808"
            ? "cymbal, 56 cowbell (the 808 has no ride)."
            : "crash, 51/59 ride (the 909 has no cowbell)."),
        machine === "909" ? "Velocity above 100 plays the strong (accented) hit." : "Velocity above 100 accents the hit.",
        "Levels and knobs are percent of the device's 0..127 knobs; Shuffle 0 keeps straight time; the engine runs at 44.1 kHz mono."
    ]

    const Facts: Readonly<Record<string, ReadonlyArray<string>>> = {
        "studio.opendaw.openrb.tr909": OpenRbDrums("909"),
        "studio.opendaw.openrb.tr808": OpenRbDrums("808"),
        "studio.opendaw.openrb.bass": [
            "Play (param 0) defaults to Pattern (1): the 303 plays its own patterns (bank A has eight factory patterns) on " +
            "the transport. Set it to Notes (0) to play your note regions.",
            "In Notes mode C2 (MIDI 36) is its lowest C at the middle tune; velocity above 100 accents; an overlapping (legato) " +
            "note slides. A new pattern starts at the next bar line.",
            "Tune is in semitones, the knobs in percent of the device's 0..127 range; Sound: 2.0 or Vintage."
        ],
        "studio.opendaw.openrb.pcf": ["Its 55 patterns follow the host's beat position while playing."],
        "studio.opendaw.openrb.delay": ["Steps of 16ths or 8th triplets at the host's tempo; Send is a send knob, the dry signal passes."],
        "studio.opendaw.openrb.distortion": ["Shape 0 is Clip, 1..32 the curves."],
        "studio.opendaw.openrb.compressor": ["Linked stereo, as on the original's master."]
    }

    export const of = (clapId: string): ReadonlyArray<string> => Facts[clapId] ?? []
}

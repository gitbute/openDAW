import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    export const webclap = String.raw`browse({kind:"instrument",source:"webclap"}) lists plugins. An instrument or effect id opens its bank, e.g. browse({kind:"preset",device:"wclap:org.surge-synth-team.surge-xt"}). Some plugins have no exposed bank.
For a folder, pass its returned path, e.g. browse({kind:"preset",device:"wclap:org.surge-synth-team.surge-xt",folder:"Plucks"}). When a page has nextCursor, repeat the same arguments with cursor set to nextCursor.
reference({device:id,search:"filter|cutoff"}) filters plugin controls. This swap example accepts only instrument bank entries, with their device and full preset path.
audition({bars:{from:1,to:2},swap:{unit:"Hook",variations:[{label:"pluck",device:entry.device,preset:entry.preset}]},hear:true})
An edit script can use the same id and preset path.
const project = await openDAW.getProject()
const synth = await openDAW.add("wclap:org.surge-synth-team.surge-xt", project)
await synth.loadPreset("Plucks/ACME")
const unit = synth.audioUnit
unit.label = "Hook"
For a default patch, await synth.ready() makes the parameters available. Library presets support const unit = (await openDAW.add("preset:<uuid>", project)).audioUnit or await openDAW.applyPreset(existingUnit,"preset:<uuid>"). reference({topic:"WclapDevice"}) lists the API.`

    const referenceAudio = String.raw`browse({kind:"sample",source:"user"}) lists imported samples. The reference argument takes a sample:<uuid> id.
hear({bars:{from:1,to:4},reference:id,referenceAt:30}) returns the project clip followed by the sample starting at 30 seconds (default 0), up to the length of the project clip. The louder clip is attenuated to match the quieter clip's integrated LUFS. Silent clips are excluded from matching.
analyze({bars:{from:1,to:4},reference:id,fields:["reference"]}) compares the rendered bars with the sample from its start (up to 600 seconds). Measurements include [mix, reference] pairs and balanceDb, the difference in relative level per octave (mix minus reference).`

    const probing = [
        "Plugin Doctor for an effect chain: plays exact test signals through 'effects' (the same format as audition effects:",
        "device key, optional Werkstatt code, params by path) in a throwaway sandbox and measures output against a dry render of the same signals.",
        "Tests (default all): frequency (-18 dBFS log sweep: gain per 1/3 octave, passband level, spread, interior peak and dip, -3 dB roll-off points and slopes);",
        "harmonics (sine, default 100 Hz, at -24/-12/-6/0 dBFS: THD %, residual noise after H10, character; from 0.01 % THD also H2..H10 in dB re H1 and odd vs even energy);",
        "transfer (1 kHz steps -48..+6 dBFS: output rms level per step, outPeakDb too when the crest factor changes, small-signal gain,",
        "compressionStartDb where gain drops 1 dB, ratioAtTop, output ceiling, gate); imd (SMPTE 60 Hz + 7 kHz at 4:1: IMD % and the strongest sidebands);",
        "dynamics (1 kHz tone -30/-6/-30 dBFS: gain reduction, attack and release as the time to 63 %, latency; releaseIncomplete: releaseMs is a lower bound);",
        "impulse (first arrival, wet onset = pre-delay or first echo, echo times and spacing, RT60 and EDT from the Schroeder decay, energy left over time).",
        "Levels are sine-peak dBFS at the chain input (0 dBFS = full-scale sine); gains are output vs input in dB; levels below -120 dB are null or left out.",
        `Up to 4 variations (effects overrides by index) are measured side by side; 'views' adds one plot per test.`,
        "The project stays unchanged."
    ].join(" ")

    const analysis = [
        "analyze renders the mix and optional stems offline, up to 64 bars and 240 seconds per call. The live project stays unchanged.",
        "Stems include effects, fader, pan and live mute/solo. A group includes its routed inputs.",
        "Stem LUFS is gated. A brief part can read louder during its active fraction (activeFraction) than over the entire mix.",
        "audition renders an isolated sound with optional effects and a built-in pattern or supplied notes.",
        "Up to four variations render side by side with the gain that matches each to the quietest.",
        "A swap renders changes to a unit in a copy of the project. A muted variation removes the unit from the mix.",
        "relate measures timing between channels. reference compares the mix with an imported sample.",
        "With detail=full, analysis includes loudness (LUFS, LRA, true peak, crest), lufsPerBar, spectrum regions and warnings.",
        "The mix adds rmsPerBar (unweighted) and lowRmsPerBar (30–120 Hz). K-weighted LUFS attenuates low frequencies.",
        "Project measurements include the 1/3-octave spectrum, stereo, timing, masking pairs, density and scriptLoad (real-time CPU of script devices).",
        "Dynamics include Compressor and Maximizer gain reduction and named sidechains. WebCLAP dynamics require an extra audio render.",
        "loudnessDiagnosis attributes limiter reduction or the loudest peaks to stems. renderSeconds is the offline render time.",
        "Sound warnings include unusually quiet output and octave differences from requested notes.",
        "Apparat and Werkstatt silence themselves on errors or NaN. Warnings identify the error.",
        "Sound descriptors cover notes, envelope, pitch, timbre, movement, space and dynamics per variation",
        "and for project stems listed by label or focused (up to 240 stem-seconds).",
        "Pitch centsOff is unreliable below confidence 0.7. For swept or percussive notes, pitch.tail gives the settled pitch.",
        "sustainDb is relative to the peak. Results include legends for descriptors, relations and reference readings."
    ].join(" ")

    export const get = (topic: string): Option<string> => {
        switch (topic) {
            case "reference-audio": return Option.wrap(referenceAudio)
            case "analysis": return Option.wrap(analysis)
            case "probing": return Option.wrap(probing)
            default: return Option.None
        }
    }
}

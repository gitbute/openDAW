import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    const production = String.raw`Work from the user's direction and the project. For references, identify the pulse, harmony, instrumentation, depth, density and energy curve. Compare short, level-matched excerpts when available. Research unfamiliar styles when possible. Say what evidence you used.

Decide what should stick after one listen. Try competing grooves, voicings or timbres before committing. A hook might be a rhythm or a sound. Choose a representative section or sketch a longer arc when contrast is the idea. Establish key and chords where useful. Shape velocities, lengths, rests, accents and microtiming. Give repeated phrases a reason to return. Let layers fuse behind one idea and leave room for an answer.

Search by role with browse, read descriptions and try presets before programming a complex synth from scratch. A short Apparat patch can precisely shape a kick. For an evolving pad, explore a synth such as Surge XT if available. Inspect parameter paths with reference, use plugin display values and verify by audition. Compare in the mix with swap. A mute variation can reveal a part masking the hook. Preserve user material.

Build the mix while writing. Route related layers through buses for shared dynamics and movement. Use returns for common depth and automate sends into transitions. Check kick and bass timing, pitch, sustain and phase before ducking. Choose sidechain attack and release for the groove. Check transients, stereo and mono compatibility, tonal balance, headroom and true peaks. Match perceived level when comparing. Loudness alone can bias a choice.

Render the phrase and its boundaries. Check the notes, routing, silence and warnings. With audio input judge feel, identity, fatigue and phrasing by ear. If the foundation fails, replace it before polishing. For a new direction present a convincing section for feedback. When developing the full track, shape entries, exits, tension, release and variation across sections. Recheck the whole arrangement in overlapping excerpts, including tails, before final mastering.`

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
        "Use it before trusting a chain on a part: how hard a saturator really distorts and whether it is odd or even, what a compressor or limiter",
        "does (threshold, ratio, attack, release, ceiling), a filter or EQ's real curve, a reverb's decay or a delay's echo spacing.",
        `Up to 4 variations (effects overrides by index) are measured side by side; 'views' adds one plot per test.`,
        "The project stays unchanged."
    ].join(" ")

    const analysis = [
        "Render audio offline and measure it; the live project is never changed.",
        `analyze: the requested bars (at most 64 bars, 240 s per call) as the mix plus stems.`,
        "Stems include effects, fader, pan and live mute/solo. A group includes its routed inputs.", "No need to solo units to hear them alone.",
        "Stem lufs is gated (only where the stem plays, activeFraction), so a part playing briefly reads louder than it sits in the mix.",
        "audition with 'sound': one instrument (stock, Apparat code, preset, wclap:<clapId> or a library sample:<uuid>) with optional effects plays a",
        `built-in pattern or your notes in a throwaway sandbox; up to 4 variations render side by side, each with the gain`,
        "that matches it to the quietest; sound calls run in parallel with other tools and subagents.",
        "Which to use: 'sound' to shape a sound in isolation before it goes into the project; 'swap' to compare changes of one unit",
        "inside the real mix or to mute it (the removal test); 'relate' for how two channels interact in time (a kick tail against",
        "the bass, ducking); 'reference' to compare the mix with an imported track; density to see how busy the arrangement is.",
        "With detail=full, analysis includes loudness (LUFS, LRA, true peak, crest), lufsPerBar, spectrum regions and warnings; the mix adds rmsPerBar",
        "(unweighted) and lowRmsPerBar (30-120 Hz): read build vs drop from those, K-weighted LUFS hides the low end. The project adds",
        "the 1/3-octave spectrum, stereo, timing, masking pairs, scriptLoad (real-time CPU of script devices), dynamics (gain reduction",
        "of every Compressor, a named sidechain = ducking, and Maximizer; WebCLAP dynamics measured from audio at the cost of one",
        "extra render), loudnessDiagnosis (which stem the limiter's reduction or the loudest peaks come from) and density.",
        "renderSeconds is the offline render time, a rough CPU figure for plugins; 'sound' hints when a preset plays octaves away",
        "from the notes or very quietly. A silent stem or variation that should play means its device threw or produced NaN",
        "(Apparat/Werkstatt silence themselves; the warning names the error) or it is muted.",
        "Sound descriptors (notes, envelope, pitch, timbre, movement, space, dynamics; the answer's legend explains each field)",
        `come per 'sound' variation and for the project stems listed by label or focused (up to 240 stem-seconds).`,
        "Trust pitch centsOff from confidence 0.7; swept or percussive notes report pitch.tail (the settled pitch); sustainDb is relative",
        "to the peak. Relations and reference readings also come with their legend."
    ].join(" ")

    export const get = (topic: string): Option<string> => {
        switch (topic) {
            case "production": return Option.wrap(production)
            case "analysis": return Option.wrap(analysis)
            case "probing": return Option.wrap(probing)
            default: return Option.None
        }
    }
}

import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    const production = String.raw`Start from the user's goal. For a chart brief, check current rankings for the relevant market, genre and date. Name the source and distinguish editorial playlists from rankings. Pick 3–5 relevant releases or follow the user's references. Find official audio or video links, including YouTube. Use available media tools to hear representative passages, especially the hook and the transition into it. A link, transcript or playback command alone supplies no sound. If a source fails try another. Identify any missing evidence and proceed with the best available references.

Before writing, describe the pulse and swing, kick and bass relationship, harmonic rhythm, hook contour, foreground layers, production space and energy change you want. Research comparable productions and techniques until you can explain how those parts work together. Derive an original musical idea. For a request like “16 bars of dance music”, give the strongest full-energy section at release quality unless directed otherwise. Make the user want another bar.

Listen as you build. GPT-6.3 Astra accepts MCP audio. In Codex code cells keep the media when handling every tool result.
for (const block of result.content) {
    if (block.type === "audio") audio(block)
    if (block.type === "image") image(block)
    if (block.type === "text") text(block.text)
}
Use hear({bars:{from:1,to:4}}) for a first pass. If you are unsure about audio support, try a short clip and check for an actual audio block. Check errors, silence and discarded blocks before concluding you cannot hear. Agents without audio input must use audition, analyze, probe, inspect and plots, and identify what remains unverified by ear.

Develop two genuinely different ideas for the defining groove or hook. Test the foundation alone and together, then add the foreground. Establish key and chords where useful. Give each part a purpose, register, rhythmic pocket and relationship to the hook. Shape note lengths, velocities, rests, accents and timing. Use contrast, call and response, fills and automation to make repetitions develop. Hear the phrase before arranging more bars. If it feels generic, rewrite it.

For each defining sound, choose the envelope, tone, motion and placement you want. Browse WebCLAP instruments such as Surge XT, stock and community devices, presets and samples. Read the device card and manual. For a complex synth compare suitable presets on the actual notes. Use reference({device:"wclap:org.surge-synth-team.surge-xt"}) for Surge XT and its preset names when available. Reach for Apparat for a precise sound such as a kick or custom oscillator. Check script load and crackle warnings. If a sample fails, test a replacement and preserve the working kit.

Use audition with sound, labeled variations, hear:true and a relevant view. With sound omit fields. Compare at matched loudness. Try the strongest options in context with audition swap and hear:true. Mute a doubtful part with hear's without option. Remove or rewrite anything that weakens the hook. For an effects chain use probe to check dynamics, filtering or harmonic distortion.

After each major edit, hear 4–8 bars in context, inspect the relevant stems and look at the rendered plots. Pinpoint a weakness, make a targeted edit and replay the same bars. Repeat until the change is convincing. Use analyze({bars:{from:1,to:4},views:["spectrogram","stereo"]}) to inspect frequency buildup, width and mono compatibility. The audio clip is mono. Use spectrum on individual notes for harmonics, scope for attacks and tails, movement for modulation and overlay for timing. For kick and bass use relate with the actual unit labels, band [30,120] and the overlay view. Check MIDI against the groove with inspect. Use reference({topic:"analysis"}) for details.

Mix while writing. Group related parts on buses, use shared returns for depth, and automate sends and transitions. Check low-end overlap, pitch and phase before ducking. Set sidechain recovery by groove. Check masking, transients, dynamics, headroom, loudness, true peaks and render warnings. Match playback levels against a reference. For a local imported reference use hear with reference:"sample:<uuid>" and referenceAt in seconds.

After the final edit hear the delivered section, including boundaries and tails. Cover long arrangements in overlapping passes. Recheck the plots, balance and warnings. Compare against the target. What makes this memorable? Where does it drag, sound cheap or lose impact? Fix the weakest point and listen again. Report what changed, which references you actually heard, what you measured and any unresolved limitations.`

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

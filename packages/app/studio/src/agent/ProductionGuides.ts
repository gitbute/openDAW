import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    const production = String.raw`For new music with a chart, genre or artist target, establish a listening reference before the first edit unless the user opts out. Use their track first. For a chart brief check current rankings for the right date and market. Distinguish editorial playlists from charts. Hear the hook and transition of at least one relevant release. Give the title, timestamp and two things you heard that will shape your original section.

If all you have is metadata, search results or a stalled preview, pause and ask “Can you send one YouTube link that nails the sound you want? A timestamp helps too.” Wait for the reply. If the supplied URL fails, ask for a short audio clip or permission to proceed without it. Never count finding a link as listening.

Use a media tool that returns audio. In local Codex, for accessible material use python -m yt_dlp in scratch space and ffmpeg to cut short 24 kHz mono WAV excerpts. Pass each clip to audio() as a data URL. Bound waits and keep downloads out of the song. For imported samples use referenceAt in hear to compare the same passage at matched level.

GPT-6.3 Astra can hear. In Codex code cells forward every MCP result's media.
for (const block of result.content) {
    if (block.type === "audio") audio(block)
    if (block.type === "image") image(block)
    if (block.type === "text") text(block.text)
}
Try hear({bars:{from:1,to:4}}). Check errors, silence and discarded blocks. Clients without audio input should compare reference and mix through measurements and plots and disclose what remains unverified by ear.

Decide the pulse, swing, kick and bass relationship, harmonic rhythm, hook contour, space and energy change. For a short dance brief build the strongest full-energy section unless directed otherwise. Test two distinct grooves or hooks. Give each part a register and rhythmic pocket. Shape note lengths, dynamics, rests and accents. Use contrast, call and response, fills and automation. Hear the phrase before extending it. Rewrite weak ideas.

Choose sounds by listening. Before coding a kit, try browse({kind:"sample",source:"stock",query:"kick"}) and audition real hits. If one source stalls, try another. Read device cards. Search full banks such as Surge XT with browse({kind:"preset",device:"wclap:org.surge-synth-team.surge-xt",query:"lead"}). Compare at least two plausible presets on the actual notes. Consider other WebCLAP, stock and community devices. Use Apparat for precise synthesis such as a custom kick. Avoid building everything from one template.

Use audition with sound, labeled variations, hear:true and a relevant view. Omit fields with sound. Compare at matched loudness. Try finalists in context with audition swap and hear:true. Test a doubtful part with hear's without option. Use probe for filtering, dynamics or distortion.

Mix as you write. For layered arrangements set up useful group buses early, e.g. drums for shared control and music for common movement. Route the units into them and verify with inspect. Use shared returns for space. Check low-end overlap, pitch and phase before ducking. Set sidechain recovery by groove. Automate section changes.

After each major edit hear 4–8 bars in context, check relevant stems and view the rendered plots. Use analyze({bars:{from:1,to:4},views:["spectrogram","stereo"]}) for buildup, width and mono compatibility. The listening clip is mono. Use spectrum for harmonics, scope for attacks and tails, movement for modulation and overlay for timing. For kick and bass use relate with unit labels, band [30,120] and overlay. See reference({topic:"analysis"}). Check masking, transients, dynamics, headroom, loudness, true peaks and warnings.

Compare against the reference at matched level. Identify the biggest audible gap, revise the music or sound and replay the same bars. Repeat until convincing. After the final edit hear the delivered section including boundaries and tails, in overlapping passes if long. Recheck plots and warnings. Report the reference you heard, how it changed the music, what you measured and any remaining weaknesses.`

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

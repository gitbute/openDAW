import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    const production = String.raw`For a style or chart brief, use the user's track first. Check current rankings for the relevant market when requested. Hear the actual target passage before drafting. If unavailable ask for one YouTube link or clip. Wait for the reply or a waiver. For extraction and omitted audio see reference({topic:"reference-audio"}). Name the passage and two audible details that will change your decisions.

Start with the strongest 2–4 bars. Map kick length, bass pitches and gaps, accents, timbre and space. Hear the low end separately. Develop a second groove or hook. Compare each to the same reference passage at similar loudness before extending to 16–32 bars.

List sources with browse({kind:"instrument"}) and pass a returned source to list instruments. Compare distinct engines on identical notes via audition({variations:[{label:"a",device:idA},{label:"b",device:idB}],hear:true}). Try real samples, community patches, WebCLAP banks such as Surge XT and precise synthesis with Apparat where appropriate. See reference({topic:"WebCLAP"}). Check every variation returned a usable take. Try a finalist with audition swap in context. Keep the best sound even if the same engine wins twice.

Mix as you write. Route related layers through useful buses. Try shared space, dynamics, saturation and automation where they serve the groove. Vary articulation, fills, transitions and energy. Verify routing with inspect.

After major changes hear the mix and key stems. Before delivery request analyze({bars:{from:1,to:4},stems:["Kick","Bass"],fields:["loudness","stems","masking"],views:["spectrogram","stereo"]}) with real labels. Inspect the plots. For low end add relate:[["Kick","Bass"]], band:[30,120] and overlay. For timbre try spectrum and scope. Replay the reference, identify the biggest gap, revise and recheck. After the final edit hear the whole section including the loop boundary. Report remaining gaps honestly.

Forward every block in Codex.
for (const block of result.content) {
    if (block.type === "audio") audio(block)
    if (block.type === "image") image(block)
    if (block.type === "text") text(block.text)
}`

    export const webclap = String.raw`browse({kind:"instrument",source:"webclap"}) lists plugins. An instrument or effect id opens its bank, e.g. browse({kind:"preset",device:"wclap:org.surge-synth-team.surge-xt"}). Some plugins have no exposed bank.
For a folder, pass its returned path, e.g. browse({kind:"preset",device:"wclap:org.surge-synth-team.surge-xt",folder:"Plucks"}). When a page has nextCursor, repeat the same arguments with cursor set to nextCursor.
reference({device:id,search:"filter|cutoff"}) filters plugin controls. A bank entry's device and full preset path work directly in audition({bars:{from:1,to:2},swap:{unit:"Hook",variations:[{label:"pluck",device:entry.device,preset:entry.preset}]},hear:true}).
The same id and preset path in edit
const project = await openDAW.getProject()
const synth = await openDAW.add("wclap:org.surge-synth-team.surge-xt", project)
await synth.loadPreset("Plucks/ACME")
const unit = synth.audioUnit
unit.label = "Hook"
For a default patch use await synth.ready() before accessing parameters. For a library preset use const unit = (await openDAW.add("preset:<uuid>", project)).audioUnit or await openDAW.applyPreset(existingUnit,"preset:<uuid>"). See reference({topic:"WclapDevice"}) for the API.`

    const referenceAudio = String.raw`Use the supplied track and timestamp. A different preview may miss the defining passage. For an imported sample use hear with reference and referenceAt for a level-matched comparison. For accessible external material use a client tool that returns sound. Keep media in scratch space and out of the song.
Local Codex with yt-dlp and ffmpeg can retrieve an accessible URL using python -m yt_dlp --no-playlist --js-runtimes node --socket-timeout 10 --retries 1 -f bestaudio -o "ref.%(ext)s" URL. Pass the URL as a single data argument. Use the actual file extension. Respect access limits.
Cut 8–12 seconds around the timestamp with ffmpeg -ss 254 -i ref.webm -t 12 -ac 1 -ar 24000 -c:a pcm_s16le ref.wav. For bass movement repeat with -af lowpass=f=150. In PowerShell read only the clip with [Convert]::ToBase64String([IO.File]::ReadAllBytes("ref.wav")). In a Codex cell use audio({type:"audio",mimeType:"audio/wav",data:result.output.trim()}). Keep base64 out of text. Check for truncation, pending shell sessions and omitted audio. Retry shorter excerpts individually.
If blocked, ask for a short clip or permission to work freely. Verify by hearing and identifying the groove, bass motion, articulation and transition before composing. Clients without audio input should analyze accessible audio and disclose that limit.`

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
            case "reference-audio": return Option.wrap(referenceAudio)
            case "analysis": return Option.wrap(analysis)
            case "probing": return Option.wrap(probing)
            default: return Option.None
        }
    }
}

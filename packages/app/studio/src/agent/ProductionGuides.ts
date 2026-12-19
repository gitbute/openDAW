import {Option} from "@opendaw/lib-std"

export namespace ProductionGuides {
    export const webclap = String.raw`browse_library({kind:"instrument",source:"webclap"}) lists published plugins. Use source:"user" for local ones.
browse_library({kind:"preset",device:id}) opens a bank and may download the plugin. A presetCount of "unknown" means the bank has yet to be read. Zero means the studio found no readable presets.
Use a returned folder path verbatim with browse_library({kind:"preset",device:id,folder:path}). Repeat the same arguments with cursor:nextCursor for the next page.
preview_sounds({bank:{device:id,folder:path},count:6,pattern:"arp",audio:true}) tries patches. Omit folder to sample across folders. Each tool has its own cursor.
compare_project_changes({bars:{from:1,to:2},trackId,sounds:[entry.sound],audio:true}) compares the selected patch on an existing part. Use the track ID from inspect_project.
Keep an eligible change with edit_project({candidateId:chosen.id,apply:true,editId:freshId}). Review any loss of device automation or modulation before applying.
Use get_studio_docs({device:id,search:"filter|cutoff"}) to find controls and their ranges. To adapt a patch, keep the exact device and preset from candidate.sound and set params to [{path,value}] using the returned path. Settings apply after the preset loads.
get_studio_docs({topic:"sounds"}) shows typed scripts.
For lower-level control use await plugin.ready() and await plugin.loadPreset(path) with the exact full path, such as "Plucks/ACME".`

    const sounds = String.raw`Copy an entry's sound as data. Keep params in order as an array of {path,value} settings. Never assemble code from catalogue strings.
preview_sounds({sound:entry.sound,notes:[{pitch:60,startStep:0,lengthSteps:4,velocity:0.8}]}) uses sixteenths from the phrase start. In edit_project code, multiply steps by PPQN.SemiQuaver to get ticks.
const project = await openDAW.getProject()
const sound = {device:"stock:Vaporisateur",params:[]}
const unit = await openDAW.addSound(project, sound, {label:"Hook"})
const region = unit.noteTracks[0].addRegion({position:0,duration:PPQN.Bar})
const startStep = 0, lengthSteps = 4
region.addEvent({pitch:60,position:startStep*PPQN.SemiQuaver,duration:lengthSteps*PPQN.SemiQuaver,velocity:0.8})
For a replacement use await unit.setSound(sound) on the existing instrument unit. For a WebCLAP patch use {device:"wclap:org.surge-synth-team.surge-xt",preset:"Plucks/ACME",params:[]} if listed.
A library preset uses {device:"preset:<uuid>",params:[]}. Stock counts cover stock presets only. Try apply:false before committing code with apply:true and a fresh editId.`

    const routing = String.raw`A group receives main outputs. An auxiliary return receives sends while the original signal continues through its main output. A sidechain feeds the compressor's detector.
Use the following script in edit_project or as code in compare_project_changes({bars:{from:1,to:4},changes:[{label:"Drum bus",code}]}). Adapt the labels to the project.
const project = await openDAW.getProject()
const missing = (label:string):never => {throw new Error(label)}
const kick = project.findInstrumentUnit("Kick") ?? missing("Kick")
const drums = project.addGroupUnit({label:"Drums"})
for (const label of ["Hat", "Clap"]) {
    const unit = project.findInstrumentUnit(label) ?? missing(label)
    unit.output = drums
}
const compressor = drums.addAudioEffect("Compressor")
compressor.sideChain = kick
const room = project.addAuxUnit({label:"Room"})
room.addAudioEffect("Reverb", {dry:-Infinity, wet:0})
drums.addSend(room, {amount:-12})`

    const referenceAudio = String.raw`browse_library({kind:"sample",source:"user"}) lists imported samples. The reference argument takes an imported sample:<uuid> id. Paths and URLs are invalid. The 24 kHz mono clips cannot verify stereo width or upper treble.
render_audio_clip({bars:{from:1,to:4},reference:id,referenceAt:30}) returns the project clip followed by the sample starting at 30 seconds (default 0), up to the length of the project clip. The louder clip is attenuated to match the quieter clip's integrated LUFS. Silent clips are excluded from matching.
analyze_mix({bars:{from:1,to:4},reference:id,fields:["reference"]}) compares the rendered bars with the sample from its start (up to 600 seconds). Measurements include [mix, reference] pairs and balanceDb, the difference in relative level per octave (mix minus reference).`

    const probing = [
        "test_effect plays exact test signals through 'effects' (the same format as preview_sounds effects,",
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
        "analyze_mix renders the mix and optional stems offline, up to 64 bars and 240 seconds per call. The live project stays unchanged.",
        "Stems include effects, fader, pan and live mute/solo. A group includes its routed inputs.",
        "Stem LUFS is gated. A brief part can read louder during its active fraction (activeFraction) than over the entire mix.",
        "preview_sounds renders an isolated sound with optional effects and a built-in pattern or supplied notes.",
        "Compare up to four specified sounds or six bank patches per call. Playback matches levels to the quietest audible candidate.",
        "compare_project_changes renders alternatives on copies of the same passage.",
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
            case "sounds": return Option.wrap(sounds)
            case "routing": return Option.wrap(routing)
            case "reference-audio": return Option.wrap(referenceAudio)
            case "analysis": return Option.wrap(analysis)
            case "probing": return Option.wrap(probing)
            default: return Option.None
        }
    }
}

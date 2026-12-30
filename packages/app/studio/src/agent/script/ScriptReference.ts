import {isDefined, isNull, Option} from "@opendaw/lib-std"
import declarations from "@opendaw/studio-scripting/api.declaration?raw"
import {DeclarationIndex, type Declaration} from "../catalog/Declarations"

export namespace ScriptReference {
    const index = new DeclarationIndex(declarations)
    const compact = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim()

    const signature = (owner: string, ...names: ReadonlyArray<string>): string => {
        const members = index.membersOf(owner).filter(member => names.includes(member.name))
        return `${owner} { ${members.map(member => member.text).join(" ")} }`
    }

    const alias = (name: string): string => compact(index.find(name).unwrap(name).text)

    export const Example = `const project = await openDAW.getProject()
project.bpm = 120
const sound = {device:"wclap:<id>",preset:"<full preset path>",params:[]}
const lead = await openDAW.addSound(project, sound, {label:"Lead"})
const step = PPQN.SemiQuaver
const phrase = lead.noteTracks[0].addRegion({duration:PPQN.Bar})
phrase.addEvent({position:3*step,duration:2*step,pitch:60,velocity:0.8})
const group = project.addGroupUnit({label:"Leads"})
lead.output = group
const kick = project.findInstrumentUnit("Kick")
if (kick) group.addAudioEffect("Compressor").sideChain = kick
const room = project.addAuxUnit({label:"Room"})
room.addAudioEffect("Reverb",{dry:-Infinity,wet:0})
const send = group.addSend(room,{amount:-18})
const lane = group.addValueTrack(send,"amount").addRegion({duration:PPQN.Bar})
lane.addEvents([{position:0,nativeValue:-18},{position:12*step,nativeValue:-9}])`

    export const Guide = [
        "Example for a new part. Replace the entire sound object with candidate.sound from preview_sounds. Adapt tempo and routing.",
        Example,
        "Positions and durations use PPQN ticks. In 4/4 Bar=3840, Quarter=960, SemiQuaver=240. Region notes start at relative 0. Velocity 0..1, levels in dB.",
        "Common signatures (subset). Use openDAW for Api. Narrow nullable results before use.",
        signature("Api", "addSound", "findAudioEffect"),
        signature("Project", "name", "duration", "loop", "output", "addMarker", "findInstrumentUnit", "addInstrumentUnit"),
        signature("LoopArea", "enabled", "from", "to"),
        alias("MarkerProps"),
        signature("AudioUnit", "label", "volume", "panning", "output", "noteTracks", "addAudioEffect"),
        signature("Send", "amount", "pan", "mode", "target"),
        signature("NoteTrack", "addRegion", "regions"),
        alias("NoteRegionProps"),
        signature("NoteRegion", "events", "addEvents", "clearEvents"),
        alias("NoteEventProps")
    ].join("\n")

    const hint = (declaration: Declaration, message: string): string => {
        if (declaration.kind !== "interface") {return compact(declaration.text).slice(0, 600)}
        const suggested = /Did you mean '([\w$]+)'/.exec(message)?.[1]
        const members = index.membersOf(declaration.name)
        const member = members.find(entry => entry.name === suggested)
        if (isDefined(member)) {return `${declaration.name}.${member.text}`}
        const names = new Set(members.map(entry => entry.name))
        const signatures = members.map(entry => entry.text).join(" ")
        return `${declaration.name} { ${signatures.length <= 600 ? signatures : [...names].join(", ")} }`
    }

    export const diagnostic = (message: string): Option<string> => {
        const match = /(?:on type|assignable to (?:parameter of )?type|in type|missing from type) '([A-Z][\w$]*)(?:<[^']+>)?'/.exec(message)
        if (isNull(match)) {return Option.None}
        return index.find(match[1]).map(declaration => hint(declaration, message))
    }
}

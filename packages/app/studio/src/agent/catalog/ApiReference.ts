import {isDefined, Option, Optional} from "@opendaw/lib-std"
import {Declaration, DeclarationIndex, DeclarationMember, Declarations, ResolvedMember} from "./Declarations"
import type {DeviceCatalog} from "./DeviceCatalog"

export type GuideChapter = {
    readonly order: number
    readonly slug: string
    readonly title: string
    readonly body: string
}

export namespace GuideChapter {
    export const parse = (fileName: string, markdown: string): GuideChapter => {
        const slug = fileName.replace(/^.*[\\/]/, "").replace(/\.md$/, "")
        const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown)
        const field = (key: string): Option<string> => Option.wrap(isDefined(front)
            ? new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front[1])?.[1]?.trim() : undefined)
        const order = field("order").mapOr(value => Number(value), Number.parseInt(slug, 10))
        const title = field("title").unwrapOrElse(() => slug)
        const body = Declarations.plainLinks(isDefined(front) ? markdown.slice(front[0].length) : markdown).trim()
        return {order, slug, title, body}
    }
}

const FullEntryPoints: ReadonlyArray<string> = ["Api", "Project"]

const MaxMemberMatches = 6

const editDistance = (first: string, second: string): number => {
    let previous = Array.from({length: second.length + 1}, (_, index) => index)
    for (let row = 1; row <= first.length; row++) {
        const current = [row]
        for (let column = 1; column <= second.length; column++) {
            const cost = first[row - 1] === second[column - 1] ? 0 : 1
            current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + cost)
        }
        previous = current
    }
    return previous[second.length]
}

const matchScore = (key: string, word: string): number => key === word ? 4 : key.startsWith(word) ? 3
    : key.includes(word) ? 2 : word.length > 3 && Math.abs(key.length - word.length) <= 2 && editDistance(key, word) <= 2 ? 1 : 0

const MaxMemberSummary = 90

const memberLine = ({name, type, doc, readonly, method}: DeclarationMember): string => {
    const summary = Declarations.plainLinks(Declarations.summaryOf(doc))
    const short = summary.length > MaxMemberSummary ? `${summary.slice(0, MaxMemberSummary - 1)}…` : summary
    const signature = method ? `${name}${type}` : `${readonly ? "readonly " : ""}${name}: ${type}`
    return `- ${signature}${short.length > 0 ? ` // ${short}` : ""}`
}

const EntryPoints: ReadonlyArray<string> = [
    ...FullEntryPoints, "AudioUnit", "InstrumentAudioUnit", "ScriptDevice", "NoteTrack", "NoteEventOwner",
    "AudioTrack", "ValueTrack", "TempoTrack", "Modulators", "Modulator"
]

export class ApiReference {
    static readonly MaxOutput = 12_000

    readonly #index: DeclarationIndex
    readonly #chapters: ReadonlyArray<GuideChapter>

    constructor(declarations: string, chapters: ReadonlyArray<GuideChapter>) {
        this.#index = new DeclarationIndex(declarations)
        this.#chapters = chapters.toSorted((left, right) => left.order - right.order)
    }

    get declarations(): DeclarationIndex {return this.#index}
    get chapters(): ReadonlyArray<GuideChapter> {return this.#chapters}

    overview(devices?: DeviceCatalog): string {
        const chapters = this.#chapters.map(chapter => `${chapter.order} ${chapter.title}`).join(" | ")
        const entries = EntryPoints.flatMap(name => this.#index.find(name).match({
            none: () => [],
            some: declaration => [`${declaration.name}: ${this.#headline(declaration)}`]
        }))
        return [
            'browse_library({kind:"instrument",source:"webclap"}) → browse_library({kind:"preset",device:id}) or browse_library({kind:"sample"})',
            "preview_sounds({bank:{device:id,folder:path},notes}) → candidates",
            "preview_sounds({sound:entry.sound}) → measurements, audio:true",
            ...(isDefined(devices) ? [devices.listing()] : []),
            "TypeScript (no imports) · const project = await openDAW.getProject()",
            "await openDAW.addSound(project, candidate.sound) or adapt {...candidate.sound,params:[{path,value}]}",
            "Topics · sounds, WebCLAP, routing, chapter, symbol, Type.member, members:Type",
            `Guide: ${chapters}`,
            "Entry points:",
            ...entries
        ].join("\n")
    }

    lookup(topic: string, devices?: DeviceCatalog): Option<string> {
        const query = topic.trim()
        if (query.length === 0 || /^(guide|api index)$/i.test(query)) {return Option.wrap(this.overview(devices))}
        const listing = /^members?[:\s]+([\w$]+)$|^([\w$]+)\.\*$/i.exec(query)
        if (isDefined(listing)) {return this.membersOf(listing[1] ?? listing[2]).map(text => ApiReference.cap(text))}
        const chapter = (): Option<string> =>
            this.#chapter(query).map(found => {
                const intro = found.order === 1 ? [
                    "For MCP, use edit_project on the open project. Skip the editor, newProject, openInStudio and dialog instructions below.",
                    "Example script for a 4/4 bar with one note. Each step is a sixteenth. The script takes PPQN ticks.",
                    "const project = await openDAW.getProject()",
                    'const unit = await openDAW.addSound(project, {device:"stock:Vaporisateur", params:[]}, {label:"Lead"})',
                    "const startStep = 0, lengthSteps = 4",
                    "unit.noteTracks[0].addRegion({position:0, duration:PPQN.Bar}).addEvent({pitch:60, velocity:0.8,",
                    "    position:startStep * PPQN.SemiQuaver, duration:lengthSteps * PPQN.SemiQuaver})",
                    "Check with apply:false. Commit with apply:true and a fresh editId.",
                    ""
                ].join("\n") : found.order === 9
                    ? "For edit_project use const project = await openDAW.getProject() and omit openInStudio(). " +
                    "See get_studio_docs({topic:\"routing\"}) for a group, send and sidechain, or topic \"sounds\" for a patch and notes.\n"
                    : ""
                return `Guide chapter ${found.order}: ${found.title}\n\n${intro}${found.body}`
            })
        const explicitChapter = /^(guide|chapter)\b|^\d+$/i.test(query)
        const first = explicitChapter ? chapter() : this.#symbol(query)
        return first.match({none: () => explicitChapter ? this.#symbol(query) : chapter(), some: text => Option.wrap(text)})
            .map(text => ApiReference.cap(text))
    }

    suggestions(topic: string): ReadonlyArray<string> {
        const words = topic.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 2)
        const member = topic.includes(".") ? words.at(-1) : undefined
        const candidates = this.#index.declarations.flatMap(declaration => [
            {name: declaration.name, key: declaration.name.toLowerCase(), type: true},
            ...declaration.members.map(member =>
                ({name: `${declaration.name}.${member.name}`, key: member.name.toLowerCase(), type: false}))
        ])
        return candidates
            .map(candidate => ({
                ...candidate, score: words.reduce((sum, word) => sum + matchScore(candidate.key, word), 0),
                member: isDefined(member) && !candidate.type ? matchScore(candidate.key, member) : 0
            }))
            .filter(({score}) => score > 0)
            .sort((first, second) => second.member - first.member || second.score - first.score
                || Number(second.type) - Number(first.type) || first.name.length - second.name.length)
            .map(({name}) => name)
            .filter((name, index, names) => names.indexOf(name) === index)
            .slice(0, 20)
    }

    /** Every property and method of a type with its inherited ones, one line each, grouped by the declaring type. */
    membersOf(name: string): Option<string> {
        return this.#index.find(name).match({
            none: () => this.#closestType(name).map(declaration =>
                `(no type '${name}'; the scripting API calls it ${declaration.name})\n${this.#listMembers(declaration)}`),
            some: declaration => Option.wrap(this.#listMembers(declaration))
        })
    }

    // runtime or studio names (AuxSendBox, AudioUnitImpl) for the API type they contain or extend (Send, AudioUnit)
    #closestType(name: string): Option<Declaration> {
        const stripped = name.replace(/(Box|Impl|Facade|Adapter)$/, "").toLowerCase()
        return Option.wrap(this.#index.declarations
            .filter(declaration => declaration.name.length >= 4)
            .filter(declaration => {
                const lower = declaration.name.toLowerCase()
                return stripped.endsWith(lower) || stripped.startsWith(lower)
            })
            .toSorted((left, right) => right.name.length - left.name.length)
            .at(0))
    }

    #listMembers(declaration: Declaration): string {
        const alternatives = this.#index.unionOf(declaration.name)
        if (alternatives.length > 0) {
            return `${declaration.name} is one of: ${alternatives.join(" | ")}. ` +
                `Members of each: get_studio_docs({topic:"members:${alternatives[0]}"})`
        }
        const seen = new Set<string>()
        const visited = new Set<string>()
        const sections: Array<string> = []
        const walk = (current: Declaration): void => {
            if (visited.has(current.name)) {return}
            visited.add(current.name)
            const fresh = current.members.filter(member => !seen.has(member.name))
            fresh.forEach(member => seen.add(member.name))
            if (fresh.length > 0) {
                const title = current === declaration ? "own" : `from ${current.name}`
                sections.push(`${title}:`, ...fresh.map(member => memberLine(member)))
            }
            current.parents.forEach(parent => this.#index.find(parent).ifSome(walk))
        }
        walk(declaration)
        const parents = declaration.parents.length > 0 ? ` (extends ${declaration.parents.join(", ")})` : ""
        const summary = Declarations.plainLinks(Declarations.summaryOf(declaration.doc))
        return [`${declaration.kind} ${declaration.name}${parents}${summary.length > 0 ? `: ${summary}` : ""}`,
            ...(sections.length > 0 ? sections : ["no members"])].join("\n")
    }

    static cap(text: string): string {
        if (text.length <= ApiReference.MaxOutput) {return text}
        return `${text.slice(0, ApiReference.MaxOutput)}\n… [truncated at ${ApiReference.MaxOutput} chars, narrow your topic]`
    }

    #headline(declaration: Declaration): string {
        const members = declaration.members.map(member => member.method ? `${member.name}()` : member.name)
            .filter((name, index, names) => names.indexOf(name) === index)
        const max = FullEntryPoints.includes(declaration.name) ? members.length : 8
        return members.length > max ? `${members.slice(0, max).join(",")},…` : members.join(",")
    }

    #chapter(query: string): Option<GuideChapter> {
        const lower = query.toLowerCase().replace(/^guide[:\s]*/, "").replace(/^chapter[:\s]*/, "")
        const number = /^\d+$/.test(lower) ? Number.parseInt(lower, 10) : NaN
        return Option.wrap(this.#chapters.find(chapter => chapter.order === number)
            ?? this.#chapters.find(chapter => chapter.slug.toLowerCase() === lower
                || chapter.slug.toLowerCase().replace(/^\d+-/, "") === lower || chapter.title.toLowerCase() === lower)
            ?? this.#chapters.find(chapter => chapter.title.toLowerCase().includes(lower) && lower.length > 3))
    }

    #symbol(query: string): Option<string> {
        const [owner, member] = query.split(".")
        if (isDefined(member)) {return this.#members(owner, this.#index.resolveMember(owner, member))}
        return this.#index.find(query).map(declaration => {
            const parents = declaration.parents.length > 0
                ? `\n// extends ${declaration.parents.join(", ")} (get_studio_docs({topic:"members:${declaration.name}"}) lists every member)` : ""
            return `${declaration.text}${parents}`
        }).match({
            none: () => this.#members(undefined, this.#index.membersNamed(query).slice(0, MaxMemberMatches)),
            some: text => Option.wrap(text)
        })
    }

    #members(owner: Optional<string>, resolved: ReadonlyArray<ResolvedMember>): Option<string> {
        if (resolved.length === 0) {return Option.None}
        return Option.wrap(resolved.map(({owner: declaring, member, via}) => {
            const same = (name: string): boolean => isDefined(owner) && name.toLowerCase() === owner.toLowerCase()
            const onOwner = !isDefined(owner) || via.some(same)
            const origin = !isDefined(owner) || same(declaring) ? ""
                : onOwner ? ` (inherited from ${declaring})` : ` (not on ${owner} itself; available on ${via.join(", ")})`
            const title = isDefined(owner) && onOwner ? `${via[0]}.${member.name}` : `${declaring}.${member.name}`
            const doc = member.doc.length > 0 ? `/** ${member.doc.replace(/\n/g, "\n * ")} */\n` : ""
            const overloads = this.#index.membersOf(declaring).filter(other => other.name === member.name).map(({text}) => text)
            return `// ${title}${origin}\n${doc}${(overloads.length > 1 ? overloads : [member.text]).join("\n")}`
        }).join("\n\n"))
    }
}

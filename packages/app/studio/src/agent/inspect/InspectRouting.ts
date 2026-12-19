import {isDefined, UUID} from "@opendaw/lib-std"
import type {AudioUnitBoxAdapter} from "@opendaw/studio-adapters"
import type {Project} from "@opendaw/studio-core"
import {AudioUnitType} from "@opendaw/studio-enums"
import {WclapPlugins} from "@/agent/catalog/WclapPlugins"
import {InspectUnits, UnitEntry} from "./InspectUnits"

export namespace InspectRouting {
    export const snapshot = (entries: ReadonlyArray<UnitEntry>) => {
        const inputs = new Map<string, Array<string>>()
        const sends = new Map<string, Array<string>>()
        const add = (routes: Map<string, Array<string>>, target: AudioUnitBoxAdapter, label: string): void => {
            const id = UUID.toString(target.uuid)
            const sources = routes.get(id) ?? []
            sources.push(label)
            routes.set(id, sources)
        }
        entries.forEach(({adapter, label}) => {
            adapter.output.adapter.ifSome(bus => add(inputs, bus.audioUnitBoxAdapter(), label))
            adapter.auxSends.adapters().forEach(send => send.optTargetBus.ifSome(bus => add(sends, bus.audioUnitBoxAdapter(), label)))
        })
        const master = entries.find(({adapter}) => adapter.isOutput)
        return {
            ...(isDefined(master) ? {master: {
                label: master.label, inputs: inputs.get(master.id) ?? [],
                chain: master.adapter.audioEffects.mapOr(effects => effects.adapters().map(effect =>
                    WclapPlugins.isPluginBox(effect.box) ? effect.box.label.getValue() : InspectUnits.deviceType(effect.box)), [])
            }} : {}),
            groups: entries.filter(({adapter}) => adapter.type === AudioUnitType.Bus)
                .map(({label, id}) => ({label, inputs: inputs.get(id) ?? []})),
            returns: entries.filter(({adapter}) => adapter.type === AudioUnitType.Aux)
                .map(({label, id}) => ({label, sendsFrom: sends.get(id) ?? []}))
        }
    }

    export const summary = (project: Project): string => {
        const {master, groups, returns} = snapshot(InspectUnits.list(project))
        const direct = master?.inputs ?? []
        const memberships = groups.map(group => `${group.label} ← [${group.inputs.join(", ")}]`)
        const sends = returns.map(bus => `${bus.label} (${bus.sendsFrom.length} ${bus.sendsFrom.length === 1 ? "send" : "sends"})`)
        return `Routing | direct to master (${direct.length}) [${direct.join(", ")}]`
            + ` | groups (${groups.length}) [${memberships.join(", ")}] | returns (${returns.length}) [${sends.join(", ")}]`
    }
}

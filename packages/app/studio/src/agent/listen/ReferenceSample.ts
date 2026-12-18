import {Attempt, Attempts, isAbsent, Optional, UUID} from "@opendaw/lib-std"
import type {JsonValue} from "@/agent/AgentTool"

export namespace ReferenceSample {
    export const parse = (value: Optional<JsonValue>): Attempt<Optional<UUID.String>, string> => {
        if (isAbsent(value)) {return Attempts.ok(undefined)}
        const uuid = typeof value === "string" ? value.trim().replace(/^sample:/i, "") : ""
        return UUID.validateString(uuid) ? Attempts.ok(uuid)
            : Attempts.err("'reference' must be an imported sample:<uuid> from browse_library (kind sample). Paths and URLs are unsupported.")
    }
}

import {isDefined, Optional} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {JsonObject, JsonPrimitive, JsonValue} from "@opendaw/studio-codex"
import {z} from "zod"

// Converts the JSON Schema subset our AgentTools use into zod, the input format of the Agent SDK's tool().
export namespace ClaudeToolSchema {
    const {isJsonObject} = CodexJson

    const numberAt = (schema: JsonObject, key: string): Optional<number> => {
        const value = schema[key]
        return typeof value === "number" ? value : undefined
    }

    const isPrimitive = (value: JsonValue): value is JsonPrimitive => !isJsonObject(value) && !Array.isArray(value)

    const literal = (value: JsonPrimitive): z.ZodType => value === null ? z.null() : z.literal(value)

    const enumOf = (values: ReadonlyArray<JsonValue>): z.ZodType => {
        const primitives = values.filter(isPrimitive)
        const strings = primitives.filter((value): value is string => typeof value === "string")
        if (strings.length > 0 && strings.length === primitives.length) {
            const [first, ...rest] = strings
            return z.enum([first, ...rest])
        }
        const [first, second, ...rest] = primitives
        if (!isDefined(first)) {return z.never()}
        if (!isDefined(second)) {return literal(first)}
        return z.union([literal(first), literal(second), ...rest.map(literal)])
    }

    const arrayOf = (schema: JsonObject): z.ZodType => {
        const items = schema.items
        let array = z.array(isJsonObject(items) ? toZod(items) : z.unknown())
        const min = numberAt(schema, "minItems"), max = numberAt(schema, "maxItems")
        if (isDefined(min)) {array = array.min(min)}
        if (isDefined(max)) {array = array.max(max)}
        return array
    }

    const numberOf = (schema: JsonObject, integer: boolean): z.ZodType => {
        let number = integer ? z.number().int() : z.number()
        const min = numberAt(schema, "minimum"), max = numberAt(schema, "maximum")
        if (isDefined(min)) {number = number.min(min)}
        if (isDefined(max)) {number = number.max(max)}
        return number
    }

    const stringOf = (schema: JsonObject): z.ZodType => {
        let string = z.string()
        const min = numberAt(schema, "minLength"), max = numberAt(schema, "maxLength")
        if (isDefined(min)) {string = string.min(min)}
        if (isDefined(max)) {string = string.max(max)}
        return string
    }

    const unionOf = (variants: ReadonlyArray<JsonValue>): z.ZodType => {
        const [first, second, ...rest] = variants.filter(isJsonObject).map(toZod)
        if (!isDefined(first)) {return z.unknown()}
        if (!isDefined(second)) {return first}
        return z.union([first, second, ...rest])
    }

    const objectOf = (schema: JsonObject): z.ZodType => {
        const shape = toShape(schema)
        return schema.additionalProperties === false ? z.strictObject(shape) : z.object(shape)
    }

    const typed = (schema: JsonObject, type: Optional<JsonValue>): z.ZodType => {
        if (Array.isArray(type)) {
            return unionOf(type.filter((entry): entry is string => typeof entry === "string").map(entry => ({...schema, type: entry})))
        }
        switch (type) {
            case "object": return objectOf(schema)
            case "array": return arrayOf(schema)
            case "string": return stringOf(schema)
            case "number": return numberOf(schema, false)
            case "integer": return numberOf(schema, true)
            case "boolean": return z.boolean()
            case "null": return z.null()
            default: return isJsonObject(schema.properties) ? objectOf(schema) : z.unknown()
        }
    }

    export const toZod = (schema: JsonObject): z.ZodType => {
        const converted = Array.isArray(schema.enum) ? enumOf(schema.enum)
            : Array.isArray(schema.anyOf) ? unionOf(schema.anyOf)
                : Array.isArray(schema.oneOf) ? unionOf(schema.oneOf)
                    : typed(schema, schema.type)
        return typeof schema.description === "string" ? converted.describe(schema.description) : converted
    }

    export const toShape = (schema: JsonObject): Record<string, z.ZodType> => {
        const properties = isJsonObject(schema.properties) ? schema.properties : {}
        const required = new Set(Array.isArray(schema.required)
            ? schema.required.filter((entry): entry is string => typeof entry === "string") : [])
        return Object.fromEntries(Object.entries(properties).map(([key, value]) => {
            const property = isJsonObject(value) ? toZod(value) : z.unknown()
            return [key, required.has(key) ? property : property.optional()]
        }))
    }
}

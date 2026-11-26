import {describe, expect, it} from "vitest"
import {z} from "zod"
import type {JsonObject} from "@opendaw/studio-codex"
import {ClaudeToolSchema} from "./ClaudeToolSchema"

const schema: JsonObject = {
    type: "object",
    properties: {
        unit: {type: "string", description: "Unit name"},
        kind: {type: "string", enum: ["instrument", "audio-effect"]},
        bars: {
            type: "object",
            properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1, maximum: 999}},
            required: ["from", "to"],
            additionalProperties: false
        },
        tags: {type: "array", items: {type: "string"}, minItems: 1, maxItems: 3},
        value: {anyOf: [{type: "number"}, {type: "string"}]},
        apply: {type: "boolean"},
        url: {type: "string", format: "uri"},
        nothing: {type: "null"}
    },
    required: ["unit"],
    additionalProperties: false
}

const objectOf = (json: JsonObject) => z.object(ClaudeToolSchema.toShape(json))

describe("ClaudeToolSchema", () => {
    it("keeps required and optional properties", () => {
        const parsed = objectOf(schema)
        expect(parsed.safeParse({unit: "Bass"}).success).toBe(true)
        expect(parsed.safeParse({}).success).toBe(false)
    })
    it("validates enums, integers, ranges and nested strict objects", () => {
        const parsed = objectOf(schema)
        expect(parsed.safeParse({unit: "x", kind: "instrument", bars: {from: 1, to: 8}}).success).toBe(true)
        expect(parsed.safeParse({unit: "x", kind: "drums"}).success).toBe(false)
        expect(parsed.safeParse({unit: "x", bars: {from: 0, to: 8}}).success).toBe(false)
        expect(parsed.safeParse({unit: "x", bars: {from: 1.5, to: 8}}).success).toBe(false)
        expect(parsed.safeParse({unit: "x", bars: {from: 1, to: 8, extra: true}}).success).toBe(false)
    })
    it("validates arrays, unions, booleans and null", () => {
        const parsed = objectOf(schema)
        expect(parsed.safeParse({unit: "x", tags: ["a"], value: 3, apply: true, nothing: null}).success).toBe(true)
        expect(parsed.safeParse({unit: "x", value: "loud"}).success).toBe(true)
        expect(parsed.safeParse({unit: "x", tags: []}).success).toBe(false)
        expect(parsed.safeParse({unit: "x", tags: ["a", "b", "c", "d"]}).success).toBe(false)
        expect(parsed.safeParse({unit: "x", value: false}).success).toBe(false)
    })
    it("round-trips to JSON schema with descriptions and constraints", () => {
        const json = z.toJSONSchema(objectOf(schema))
        expect(json.required).toEqual(["unit"])
        const properties = json.properties ?? {}
        expect(properties.unit).toMatchObject({type: "string", description: "Unit name"})
        expect(properties.kind).toMatchObject({enum: ["instrument", "audio-effect"]})
        expect(properties.tags).toMatchObject({type: "array", minItems: 1, maxItems: 3})
        expect(properties.bars).toMatchObject({required: ["from", "to"], additionalProperties: false})
    })
    it("handles mixed enums and type arrays", () => {
        const mixed = ClaudeToolSchema.toZod({enum: ["auto", 1, null]})
        expect(mixed.safeParse("auto").success).toBe(true)
        expect(mixed.safeParse(1).success).toBe(true)
        expect(mixed.safeParse(null).success).toBe(true)
        expect(mixed.safeParse(2).success).toBe(false)
        const nullable = ClaudeToolSchema.toZod({type: ["string", "null"]})
        expect(nullable.safeParse(null).success).toBe(true)
        expect(nullable.safeParse("x").success).toBe(true)
        expect(nullable.safeParse(1).success).toBe(false)
    })
})

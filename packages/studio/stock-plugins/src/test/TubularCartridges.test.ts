import {afterEach, describe, expect, it, vi} from "vitest"
import {TubularCartridges} from "../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"

describe("TubularCartridges", () => {
    afterEach(() => vi.unstubAllGlobals())

    it("retries a failed load and shares successful loads", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(new Response("offline", {status: 503}))
            .mockResolvedValueOnce(Response.json({cartridges: []}))
        vi.stubGlobal("fetch", fetch)
        const failed = TubularCartridges.load()
        expect(TubularCartridges.load()).toBe(failed)
        await expect(failed).rejects.toThrow("503")
        expect(TubularCartridges.loaded().isEmpty()).toBe(true)
        const recovered = TubularCartridges.load()
        expect(await recovered).toEqual([])
        expect(TubularCartridges.load()).toBe(recovered)
        expect(fetch).toHaveBeenCalledTimes(2)
    })
})

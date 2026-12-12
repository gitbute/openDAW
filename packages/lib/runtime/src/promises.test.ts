import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {RuntimeNotifier} from "@opendaw/lib-std"
import {Promises} from "./promises"

describe("Promises.retry", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {vi.useRealTimers()})
    const failingTwice = async (): Promise<number> => {
        let attempts = 0
        const retried = Promises.retry(async () => {
            attempts++
            throw new Error("offline")
        }).catch(() => attempts)
        await vi.runAllTimersAsync()
        return retried
    }
    // the default option was one shared instance whose count never reset, after three failures in total
    // every later call retried forever
    it("gives every call its own three attempts", async () => {
        expect(await failingTwice()).toBe(3)
        expect(await failingTwice()).toBe(3)
        expect(await failingTwice()).toBe(3)
    })
})

// #574: without a notifier nobody can cancel, so a failing attempt must not be retried forever
describe("Promises.approvedRetry without a RuntimeNotifier", () => {
    it("makes one attempt and rethrows its error", async () => {
        expect(RuntimeNotifier.installed).toBe(false)
        let attempts = 0
        const failure = new Error("upload failed")
        const retried = Promises.approvedRetry(async () => {
            attempts++
            throw failure
        }, () => ({message: "Retry?"}))
        await expect(retried).rejects.toBe(failure)
        expect(attempts).toBe(1)
    })
})

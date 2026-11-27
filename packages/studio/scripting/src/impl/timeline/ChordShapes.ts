import {int, panic} from "@opendaw/lib-std"
import {ChordShapeName} from "../../Api"

export namespace ChordShapes {
    export const Intervals: Readonly<Record<ChordShapeName, ReadonlyArray<int>>> = {
        "maj": [0, 4, 7], "m": [0, 3, 7], "dim": [0, 3, 6], "aug": [0, 4, 8], "sus2": [0, 2, 7], "sus4": [0, 5, 7], "5": [0, 7],
        "6": [0, 4, 7, 9], "m6": [0, 3, 7, 9], "7": [0, 4, 7, 10], "maj7": [0, 4, 7, 11], "m7": [0, 3, 7, 10],
        "mMaj7": [0, 3, 7, 11], "m7b5": [0, 3, 6, 10], "dim7": [0, 3, 6, 9], "7sus4": [0, 5, 7, 10], "7#5": [0, 4, 8, 10],
        "7b5": [0, 4, 6, 10], "add9": [0, 4, 7, 14], "madd9": [0, 3, 7, 14], "6/9": [0, 4, 7, 9, 14], "9": [0, 4, 7, 10, 14],
        "maj9": [0, 4, 7, 11, 14], "m9": [0, 3, 7, 10, 14], "7b9": [0, 4, 7, 10, 13], "7#9": [0, 4, 7, 10, 15],
        "9sus4": [0, 5, 7, 10, 14], "11": [0, 7, 10, 14, 17], "m11": [0, 3, 7, 10, 14, 17], "13": [0, 4, 7, 10, 14, 21],
        "maj7#11": [0, 4, 7, 11, 18]
    }

    export const Names: ReadonlyArray<string> = Object.keys(Intervals)

    const isName = (value: string): value is ChordShapeName => Object.hasOwn(Intervals, value)

    export const maskOf = (name: ChordShapeName): int =>
        Intervals[name].reduce((mask, interval) => mask | (1 << (interval % 12)), 0)

    // a name becomes its mask, a number passes through for the box to validate
    export const resolve = (shape: unknown): unknown => {
        if (typeof shape !== "string") {return shape}
        const trimmed = shape.trim()
        return isName(trimmed) ? maskOf(trimmed)
            : panic(new RangeError(`shape: unknown chord '${shape}', expected a 12-bit mask or one of ${Names.join(", ")}`))
    }
}

---
title: The Project Tree
group: Guide
order: 3
---

# The Project Tree

## Audio units

A unit is a mixer channel. There are four kinds, `kind` tells them apart:

* `instrument` units host an {@link Instrument | instrument} and are created with
  `project.addInstrumentUnit(key, props, instrumentProps)`.
* `auxiliary` units are send effect buses (`project.addAuxUnit()`).
* `group` units are sub mixes (`project.addGroupUnit()`).
* `output` is the master, there is exactly one (`project.output`).

Every unit has `volume`, `panning`, `mute`, `solo`, `output` (where it is routed), a MIDI effect chain, an audio
effect chain and tracks. Instrument, aux and group units can add sends.

```ts
const drums = project.addInstrumentUnit("Playfield", {label: "Drums"})
const bus = project.addGroupUnit({label: "Drum Bus", color: "hsl(20, 60%, 50%)"})
drums.output = bus
bus.addAudioEffect("Compressor", {threshold: -18, ratio: 4})
```

`project.findAudioUnit(label)` looks a unit up by its label and returns the union {@link AnyAudioUnit}: only
members every unit kind shares are available until you narrow it (`unit.kind === "instrument"`). The typed
lookups return the precise type, or null when the label is missing or belongs to another kind:

```ts
const lead = project.findInstrumentUnit("Lead", "Vaporisateur")  // InstrumentAudioUnit<"Vaporisateur">
if (lead !== null) {lead.instrument.cutoff = 1800}
const reverb = project.findAuxUnit("Reverb")                      // AuxAudioUnit
const drums = project.findGroupUnit("Drums")                      // GroupAudioUnit
if (drums !== null && reverb !== null) {drums.addSend(reverb, {amount: -12})}
const bass = project.findAudioUnit("Bass", "instrument")          // same as findInstrumentUnit("Bass")
```

`project.findByUuid(uuid)` finds any unit, device, track, region or note by its `uuid`, or returns null.

## Instruments

`addInstrumentUnit` creates the unit together with one default track that matches the instrument: a note track
for synths and samplers, an audio track for Tape. `unit.setInstrument(key)` swaps the instrument and keeps
tracks and effects. It returns the new instrument typed by `key`; keep using that return value, because the
static type of `unit.instrument` does not change. `unit.hasInstrument(key)` narrows `unit.instrument`:

```ts
const apparat = unit.setInstrument("Apparat")
apparat.code = "..."
if (unit.hasInstrument("Vaporisateur")) {unit.instrument.cutoff = 900}
```

Available keys are the properties of {@link Instruments}.

## Devices scripts cannot edit yet

A project can hold devices without script support: Modular and placeholders for unknown devices. They appear as
{@link UnsupportedInstrument}, {@link UnsupportedMIDIEffect} and {@link UnsupportedAudioEffect} (`key` is `"Noop"`,
`"Modular"` or `"Unknown"`). Label, enabled, minimized, move and remove work, the parameters are not exposed.
WebCLAP plugins ({@link WclapInstrument}, {@link WclapEffect}, {@link WclapMIDIEffect}, created with `openDAW.add`)
and {@link Korpus} are full devices. The unit and its tracks work as usual,
and `setInstrument(key)` replaces such an instrument with a supported one.

## Effects

`addMIDIEffect(key, props, index)` and `addAudioEffect(key, props, index)` append to the chain or insert at
`index`. `effect.move(index)` reorders, `effect.enabled = false` bypasses, `effect.remove()` deletes.

Composite effects (`Composite`, `StereoSplit`, `FrequencySplit`) have `entries`, each with its own audio effect
chain. `Composite` entries are added with `addEntry()`, the other two have fixed entries.

Sidechain capable effects (`Compressor`, `Gate`, `Vocoder`) take any unit, instrument, effect, Playfield slot or
composite entry as `sideChain`.

## Tracks, regions and clips

A track holds regions on the arrangement and clips in the launcher. `track.type` is `"notes"`, `"audio"` or
`"value"`.

* {@link NoteTrack}: `addRegion()` and `addClip()` hold {@link NoteEvent}s.
* {@link AudioTrack}: `addRegion(sample)` and `addClip(sample)` play a {@link Sample}.
* {@link ValueTrack}: automation of one parameter, created with `unit.addValueTrack(target, "path")`.

Regions cannot overlap on a track, `addRegion` throws if they would. Regions loop their content every
`loopDuration`, so a two bar region with `loopDuration: PPQN.Bar` plays its first bar twice.

Pass `mirror` to a note or value region to share the events of another region or clip (a linked copy).

## Sends

```ts
const reverb = project.addAuxUnit({label: "Reverb"})
reverb.addAudioEffect("Reverb", {decay: 0.8})
synth.addSend(reverb, {amount: -12, mode: "post"})
```

## Global timeline

* `project.markers` and `addMarker({position, label})` for arrangement markers. `position` is absolute PPQN
  (`0` = bar 1, `PPQN.Bar * 16` = bar 17), negative positions clamp to 0.
* `project.tempoTrack` for tempo changes (enable it, then `addEvent({position, bpm})`).
* `project.signatureTrack` for time signature changes.
* `project.loop` for the transport loop, `project.duration` for the project length.
* `project.groove` for the global shuffle.
* `project.keyTrack` for the key (`root` 0-11 with 0 = C, `scale` as a 12-bit mask) and key changes
  (`addEvent({position, root, scale})`), `project.chordTrack` for chords as steps of that key.

The scale mask has bit i (value 2^i) set for every note i semitones above the root, so it is the sum of 2^interval
over the scale's intervals:

| Scale            | Intervals            | Mask |
|------------------|----------------------|------|
| Major            | 0 2 4 5 7 9 11       | 2741 |
| Natural Minor    | 0 2 3 5 7 8 10       | 1453 |
| Harmonic Minor   | 0 2 3 5 7 8 11       | 2477 |
| Melodic Minor    | 0 2 3 5 7 9 11       | 2733 |
| Dorian           | 0 2 3 5 7 9 10       | 1709 |
| Phrygian         | 0 1 3 5 7 8 10       | 1451 |
| Lydian           | 0 2 4 6 7 9 11       | 2773 |
| Mixolydian       | 0 2 4 5 7 9 10       | 1717 |
| Locrian          | 0 1 3 5 6 8 10       | 1387 |
| Pentatonic Major | 0 2 4 7 9            | 661  |
| Pentatonic Minor | 0 3 5 7 10           | 1193 |
| Blues            | 0 3 5 6 7 10         | 1257 |

```ts
const mask = (...intervals: Array<number>) => intervals.reduce((bits, interval) => bits | (1 << interval), 0)
project.keyTrack.root = 9                          // A minor
project.keyTrack.scale = mask(0, 2, 3, 5, 7, 8, 10) // 1453
```

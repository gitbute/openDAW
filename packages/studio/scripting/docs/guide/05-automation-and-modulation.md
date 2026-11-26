---
title: Automation and Modulation
group: Guide
order: 5
---

# Automation and Modulation

## Automation tracks

`unit.addValueTrack(target, path)` creates a lane for a parameter of the unit itself, its instrument, any of its
effects, sends or Playfield slots. A parameter has at most one lane per unit, `unit.valueTrack(target, path)`
finds it.

A point takes its value either as `nativeValue`, in the parameter's own unit (Hz, dB, seconds, ...), or as
`value`, normalized 0.0 to 1.0 over the parameter's range. Prefer `nativeValue`: the conversion uses the
parameter's real curve (see {@link ParameterInfo}). Reading `event.nativeValue` converts back. Two points at the
same position form a step.

`nativeValue` works for every automatable parameter: floats in their unit (Hz, dB, ms, ...), integer parameters and
choices kept as an index (LFO `shape` 0-4, `rateSync`, Crusher `bits`) as that integer, booleans (`mute`, `solo`)
as 0 or 1 (0.5 and above is on), script device `@param`s in their declared unit. Choices set by name, such as the
Waveshaper `equation`, and a device's `enabled` cannot be automated.

Filter sweep in Hz:

```ts
const eq = bus.addAudioEffect("Revamp", {highPass: {enabled: true}})
const sweep = bus.addValueTrack(eq, "highPass.frequency").addRegion({duration: PPQN.Bar * 8})
sweep.addEvents([
    {position: 0, nativeValue: 20},
    {position: PPQN.Bar * 7, nativeValue: 1200, interpolation: Interpolation.Curve(0.7)},
    {position: PPQN.Bar * 8, nativeValue: 20}
])
```

Normalized values still work, `lane.parameterInfo` converts between both:

```ts
const lane = synth.addValueTrack(synth.instrument, "cutoff")
const region = lane.addRegion({duration: PPQN.Bar * 4})
region.addEvents([
    {position: 0, value: 0.1},
    {position: PPQN.Bar * 4, value: lane.parameterInfo.toNormalized(8000)}
])
```

Automation can also live in clips (`lane.addClip()`).

## Mixer automation: volume, pan, mute, sends

Every unit's fader is automatable, including aux (return), group (bus) and output units, and so are send levels.
No gain effect is needed to ride a bus or a return:

```ts
const reverb = project.findAuxUnit("Reverb") ?? project.addAuxUnit({label: "Reverb"})
reverb.addValueTrack(reverb, "volume").addRegion({duration: PPQN.Bar * 8}).addEvents([
    {position: 0, nativeValue: -24},          // dB
    {position: PPQN.Bar * 8, nativeValue: -6}
])
const send = synth.addSend(reverb, {amount: -18})
synth.addValueTrack(send, "amount").addRegion({duration: PPQN.Bar * 4}).addEvents([
    {position: 0, nativeValue: -30},
    {position: PPQN.Bar * 4, nativeValue: -9}
])
synth.addValueTrack(synth, "panning")
synth.addValueTrack(synth, "mute").addRegion().addEvent({position: 0, nativeValue: 1})  // 1 = muted
```

The lane lives on any unit (typically the one it controls): `unit.addValueTrack(target, path)`.

## Modulators

`project.addModulator(kind, props)` creates an LFO, Steps, Macro or Random modulator. `modulator.assign(target,
path, depth)` connects it to a parameter and returns a {@link Modulation} whose `depth`
and `enabled` can be changed later.

```ts
const lfo = project.addModulator("LFO", {label: "Wobble", rateSync: 8, shape: 0})
lfo.assign(synth.instrument, "cutoff", 0.4)
lfo.assign(synth.instrument.lfo, "rate", -0.2)

const steps = project.addModulator("Steps", {count: 8})
steps.setSteps([1, 0, 0.5, 0, 1, 0, 0.5, 0.25])
steps.assign(drums.instrument.slots[0], "pitch", 0.5)
```

Modulator parameters and assignment depths can be automated as well: `modulator.addValueTrack(modulator,
"rateAbsolute")` or `modulator.addValueTrack(modulation, "depth")`.

`rateSync` picks a cycle length from a fixed list (1 = 8 bars ... 12 = 1/32, see {@link LfoModulator.rateSync}).
Triplets are in the list: 7 = 1/6 (quarter triplet), 9 = 1/12 (8th triplet), 11 = 1/24 (16th triplet). Dotted
rates are not; run the modulator free with `rateSync: 0` and compute the rate from the tempo:

```ts
const beats = 0.75 // dotted 8th; dotted quarter 1.5, dotted 16th 0.375
const lfo = project.addModulator("LFO", {rateSync: 0, rateAbsolute: project.bpm / 60 / beats})
```

A free rate does not follow tempo changes.

## Tempo

```ts
project.tempoTrack.enabled = true
project.tempoTrack.addEvent({position: 0, bpm: 120})
project.tempoTrack.addEvent({position: PPQN.Bar * 16, bpm: 128, interpolation: Interpolation.Linear})
```

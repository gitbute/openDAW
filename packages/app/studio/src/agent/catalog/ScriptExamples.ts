import {ScriptDsp} from "@opendaw/studio-adapters"
import SimpleSine from "./examples/apparat/simple-sine.js?raw"
import GrainSynth from "./examples/apparat/grain-synth.js?raw"
import TB303 from "./examples/apparat/tb-303.js?raw"
import Deminix from "./examples/apparat/deminix.js?raw"
import HardClipper from "./examples/werkstatt/hard-clipper.js?raw"
import RingModulator from "./examples/werkstatt/ring-modulator.js?raw"
import SimpleDelay from "./examples/werkstatt/simple-delay.js?raw"
import BiquadLowpass from "./examples/werkstatt/biquad-lowpass.js?raw"
import Alienator from "./examples/werkstatt/alienator.js?raw"
import Beautifier from "./examples/werkstatt/beautifier.js?raw"
import ChordGenerator from "./examples/spielwerk/chord-generator.js?raw"
import Velocity from "./examples/spielwerk/velocity.js?raw"
import Pitch from "./examples/spielwerk/pitch.js?raw"
import RandomHumanizer from "./examples/spielwerk/random-humanizer.js?raw"
import ProbabilityGate from "./examples/spielwerk/probability-gate.js?raw"
import EchoNoteDelay from "./examples/spielwerk/echo-note-delay.js?raw"
import PitchRangeFilter from "./examples/spielwerk/pitch-range-filter.js?raw"
import TB303Sequencer from "./examples/spielwerk/tb-303-sequencer.js?raw"

export type ScriptExample = Readonly<{ name: string, code: string }>

const libraryExamples = (device: string): ReadonlyArray<ScriptExample> => ScriptDsp.examples
    .filter(example => example.device === device)
    .map(example => ({name: example.name, code: ScriptDsp.link(example.code)}))

export const ApparatExamples: ReadonlyArray<ScriptExample> = [
    {name: "Simple Sine Synth", code: SimpleSine},
    {name: "Grain Synthesizer", code: GrainSynth},
    {name: "TB-303 Bass Line", code: TB303},
    {name: "Deminix Random Synth", code: Deminix},
    ...libraryExamples("Apparat")
]

export const WerkstattExamples: ReadonlyArray<ScriptExample> = [
    {name: "Hard Clipper", code: HardClipper},
    {name: "Ring Modulator", code: RingModulator},
    {name: "Simple Delay", code: SimpleDelay},
    {name: "Biquad Lowpass", code: BiquadLowpass},
    {name: "Alienator", code: Alienator},
    {name: "Beautifier", code: Beautifier},
    ...libraryExamples("Werkstatt")
]

export const SpielwerkExamples: ReadonlyArray<ScriptExample> = [
    {name: "Chord Generator", code: ChordGenerator},
    {name: "Velocity", code: Velocity},
    {name: "Pitch", code: Pitch},
    {name: "Random Humanizer", code: RandomHumanizer},
    {name: "Probability Gate", code: ProbabilityGate},
    {name: "Echo / Note Delay", code: EchoNoteDelay},
    {name: "Pitch Range Filter", code: PitchRangeFilter},
    {name: "303 Sequencer", code: TB303Sequencer}
]

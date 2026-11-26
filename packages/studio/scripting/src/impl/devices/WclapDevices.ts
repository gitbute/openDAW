import {WclapDeviceBox, WclapInstrumentBox, WclapMidiEffectBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {asInstanceOf, float, isDefined, panic} from "@opendaw/lib-std"
import {WclapParameter} from "../../Api"
import {Context} from "../Context"
import {Facade} from "../Common"

export type WclapHostBox = WclapDeviceBox | WclapInstrumentBox | WclapMidiEffectBox

// CLAP_PARAM_IS_HIDDEN | CLAP_PARAM_IS_READONLY, set by the studio on parameters the plugin no longer offers
const NotAutomatable = (1 << 2) | (1 << 3)

export class WclapParameterImpl extends Facade<WclapParameterBox> implements WclapParameter {
    static wrap(context: Context, box: WclapParameterBox): WclapParameterImpl {
        return context.facade(box, () => new WclapParameterImpl(context, box))
    }

    declare value: float

    private constructor(context: Context, box: WclapParameterBox) {
        super(context, box)
        this.bind({value: box.value})
    }

    get label(): string {return this.box.label.getValue()}
    get min(): float {return this.box.min.getValue()}
    get max(): float {return this.box.max.getValue()}
    get defaultValue(): float {return this.box.defaultValue.getValue()}
}

export class WclapSupport {
    readonly #context: Context
    readonly #box: WclapHostBox

    constructor(context: Context, box: WclapHostBox) {
        this.#context = context
        this.#box = box
    }

    get clapId(): string {return this.#box.clapId.getValue()}
    get url(): string {return this.#box.url.getValue()}

    get parameters(): ReadonlyArray<WclapParameterImpl> {
        return this.#box.parameters.pointerHub.incoming()
            .map(({box}) => asInstanceOf(box, WclapParameterBox))
            .filter(box => (box.flags.getValue() & NotAutomatable) === 0)
            .map(box => WclapParameterImpl.wrap(this.#context, box))
    }

    parameter(label: string): WclapParameterImpl {
        const parameters = this.parameters
        const lower = String(label).toLowerCase()
        const found = parameters.find(parameter => parameter.label === label)
            ?? parameters.find(parameter => parameter.label.toLowerCase() === lower)
        if (isDefined(found)) {return found}
        return panic(new RangeError(parameters.length === 0
            ? `'${this.clapId}' has not reported parameters yet: the studio loads the plugin after the script applied`
            : `No parameter '${label}'. Available: ${parameters.map(parameter => parameter.label).join(", ")}`))
    }
}

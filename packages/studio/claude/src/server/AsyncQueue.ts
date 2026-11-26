import {isDefined, Optional} from "@opendaw/lib-std"

// An AsyncIterable fed by push(), the streaming input of a query().
export class AsyncQueue<T> implements AsyncIterable<T> {
    readonly #items: Array<T> = []
    #waiting: Optional<(result: IteratorResult<T, undefined>) => void>
    #closed = false

    get closed(): boolean {return this.#closed}

    push(item: T): void {
        if (this.#closed) {return}
        const waiting = this.#waiting
        if (isDefined(waiting)) {
            this.#waiting = undefined
            waiting({value: item, done: false})
        } else {
            this.#items.push(item)
        }
    }

    close(): void {
        this.#closed = true
        const waiting = this.#waiting
        this.#waiting = undefined
        waiting?.({value: undefined, done: true})
    }

    [Symbol.asyncIterator](): AsyncIterator<T, undefined> {
        return {
            next: () => {
                const item = this.#items.shift()
                if (isDefined(item)) {return Promise.resolve({value: item, done: false})}
                if (this.#closed) {return Promise.resolve({value: undefined, done: true})}
                return new Promise(resolve => {this.#waiting = resolve})
            }
        }
    }
}

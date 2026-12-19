import {createHash, randomBytes} from "node:crypto"
import {existsSync, readFileSync, renameSync, writeFileSync} from "node:fs"

const hashOf = token => createHash("sha256").update(token).digest("hex")

// Stores only token hashes, a token is shown once to the studio that receives it
export class TokenStore {
    #entries = new Map()
    #file
    #ttl
    #now

    constructor({file, ttl, now = Date.now}) {
        this.#file = file
        this.#ttl = ttl
        this.#now = now
        if (file !== null && existsSync(file)) {
            const stored = Object.entries(JSON.parse(readFileSync(file, "utf8")))
            for (const [hash, entry] of stored) {
                this.#entries.set(hash, {created: entry.created, expires: entry.expires})
            }
            if (stored.some(([, entry]) => Object.hasOwn(entry, "tools") || Object.hasOwn(entry, "instructions"))) {this.#save()}
        }
        this.#purge()
    }

    issue() {
        const token = randomBytes(32).toString("base64url")
        const created = this.#now()
        const entry = {created, expires: created + this.#ttl}
        this.#entries.set(hashOf(token), entry)
        this.#save()
        return {token, hash: hashOf(token), expires: entry.expires}
    }

    // the hash of a valid token, null for unknown or expired ones
    resolve(token) {
        if (typeof token !== "string" || token.length === 0) {return null}
        const hash = hashOf(token)
        const entry = this.#entries.get(hash)
        if (entry === undefined) {return null}
        if (entry.expires <= this.#now()) {
            this.#entries.delete(hash)
            this.#save()
            return null
        }
        return hash
    }

    expires(hash) {return this.#entries.get(hash)?.expires ?? 0}

    revoke(hash) {
        if (this.#entries.delete(hash)) {this.#save()}
    }

    #purge() {
        const now = this.#now()
        let changed = false
        for (const [hash, entry] of this.#entries) {
            if (entry.expires <= now) {
                this.#entries.delete(hash)
                changed = true
            }
        }
        if (changed) {this.#save()}
    }

    #save() {
        if (this.#file === null) {return}
        const temp = `${this.#file}.tmp`
        writeFileSync(temp, JSON.stringify(Object.fromEntries(this.#entries)))
        renameSync(temp, this.#file)
    }
}

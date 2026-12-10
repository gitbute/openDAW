// a self-hosted dev server reached by IP proxies the hosts, their CORS rules only allow the official origins
export namespace OpenDAWHosts {
    const proxied: boolean = import.meta.env.SELF_HOSTED
    export const Assets: string = proxied ? `${location.origin}/opendaw-assets` : "https://assets.opendaw.studio"
    export const Api: string = proxied ? `${location.origin}/opendaw-api` : "https://api.opendaw.studio"
}

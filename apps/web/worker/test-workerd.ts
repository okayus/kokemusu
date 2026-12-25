// `cloudflare:workers` for the unit tests, which run in Node: as much of workerd
// as @cloudflare/workers-oauth-provider 1.5 looks for when it loads.

// The flag of wrangler.jsonc, without which the library fetches no Client ID.
Object.assign(globalThis, {
  Cloudflare: { compatibilityFlags: { global_fetch_strictly_public: true } },
});

/** Only ever the right-hand side of an `instanceof`: a handler of ours is a plain object. */
export function WorkerEntrypoint() {}

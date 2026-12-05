# Exceptions

The few unusual choices in najwa, and why. Anything this file does not list is standard: write what an experienced Hono and Workers developer expects.

## The code is written with Effect

Every module in `src/` uses [Effect](https://effect.website): `Effect` for work that can fail, a `Data.TaggedError` for each failure, `Option` for an absent value, `Schema` for outside data, `Config` for the Worker's settings, `Redacted` for the bot token and the keys, and `Console` to log. The owner asked for it, for the strictest code.

- The ordinary way for a Hono Worker is plain TypeScript with typed return values or thrown `HTTPException`s.
- Hono stays the router, and its middleware still does CORS and bearer auth. An Effect runs only at the edge: `Effect.runSync` reads the settings once per request, and `Effect.runPromise` runs each route.
- Each route maps its tagged errors to the statuses the README lists, with `Effect.catchTags`, so a route never throws. An error no route expects reaches `app.onError`, which answers `500`.
- A setting set to an empty string counts as unset, so `SEND_KEY=""` turns `/send` off.
- The pause between parts is `Effect.sleep`, and the tests move a `TestClock` instead of waiting.
- Effect makes the Worker about 212 KiB gzipped (`wrangler deploy --dry-run`), most of it Effect's runtime, `Schema`, and `Config`. The free plan allows 3 MB.

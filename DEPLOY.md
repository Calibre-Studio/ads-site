# ads.calibrestudio.co

Already live at **https://ads.calibrestudio.co**. Static site (`index.html`, `vercel.json`, `api/`). No build step. A push to `main` deploys the existing Vercel project.

## Environment variables

Set on the Vercel project. These are the only names `api/` reads. `index.html` and `middleware.js` read none.

- `HL_TOKEN` — `api/lead.js` (required to accept a lead) and `api/hl-booking.js` (contact lookup).
- `HL_LOCATION_ID` — `api/lead.js` only. If unset, that function uses its hard-coded location id.
- `OAI_PIXEL_ID` — `api/lead.js`, `api/hl-booking.js`, `api/calendly-webhook.js`. If unset, `api/lead.js` uses the public pixel id already in `index.html`; the other two send an empty id.
- `OAI_CONVERSION_KEY` — `api/lead.js`, `api/hl-booking.js`, `api/calendly-webhook.js`. `api/lead.js` reads this name only, and skips the Conversions API call when it is unset.
- `OAI_CAPI_KEY` — alias of `OAI_CONVERSION_KEY` in `api/hl-booking.js` and `api/calendly-webhook.js` only. `api/lead.js` does not read it.
- `HL_BOOKING_KEY` — optional, `api/hl-booking.js` only. When unset, that webhook accepts a POST only if the contact id resolves in HighLevel.

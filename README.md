# portfolio

My career portfolio website.

Plain HTML, CSS and JavaScript with no build step, so it deploys as-is on Cloudflare Pages.

## Run locally

```sh
cd public
python3 -m http.server 8000
# then open http://localhost:8000
```

## Deploy on Cloudflare

The site deploys as a Cloudflare Worker that serves the static files in `public/`, configured in
`wrangler.jsonc`. In the Cloudflare dashboard, connect this repository with:

- Build command: (leave empty)
- Deploy command: `npx wrangler deploy`

Every push to `main` then redeploys the site.

## Editing content

All copy lives in `public/index.html`. Anything wrapped in `<mark class="ph">…</mark>` is placeholder
text and shows with a dotted gold underline. Replace the text and remove the `mark` tags as real
details are added, then delete the `.draft-bar` element at the top of the page.

Each career card has a `data-tone` (`emerald`, `oxblood`, `sapphire` or `cognac`) that sets its
colour, and a `data-pattern` (`rosette`, `spiro`, `wave` or `rings`) that sets its engraved
background pattern. To add a role, copy an `<article class="exp">` block and give its
`aria-controls` and detail `id` a new number.

The colour theme lives in the tokens at the top of `public/styles.css`.

## Projects

The Projects section on the home page and each project page are built from `public/projects/data.js`.
Each project opens at `/projects/?p=<slug>`, where its elevation draws itself as the page background:
grid lines first, then the outline from the ground up, the structure floor by floor, the windows and
façade details, and finally dimensions and annotations. Visitors can replay it, and anyone who has
asked their device to reduce motion sees the finished drawing straight away.

To add a project:

1. Copy the Mansard Riyadh entry in `public/projects/data.js`, give it a new `slug`, and update the text.
   Text in `[square brackets]` shows as a placeholder with a dotted underline.
2. Describe its façade under `facade` (all sizes in metres):
   - `blocks`: one per building mass, each with `x` (left edge), `bays` (structural grid widths, left to
     right), `levels` (ground up) and a `roof`. Mark the main block with `main: true`.
   - Level `type` is one of `colonnade` (tall ground floor with piers and shopfronts; `entranceBays`
     picks the bays with the entrance canopy), `punched` (windows in a solid wall; `perBay`, `winW`),
     `curtain` (glazed wall; `module` sets the mullion spacing), `balcony` (glazing behind projecting
     balconies) or `screen` (windows behind a lattice screen).
   - Roof `type` is `mansard` (`h`, `inset`, `dormersPerBay`), `parapet` (`h`) or `flat`.
   - Optional `palms`, leader `notes` (`x`, `y`, `dx`, `dy`, optional `elbowX`, `text`) and a `titleBlock`.
3. Run `node tools/render-elevations.js` to write the card thumbnail and the no-JavaScript fallback
   into `public/assets/projects/`, and commit them.
4. Optionally set `photo` to an image under `public/assets/projects/`; the page fades to it once the
   drawing completes, and shows a button to switch between drawing and photograph.

## Private hospitality tracker

`/tracker/` is a private daily briefing on hotel openings, signings, deals, brand and market news across
the GCC and Asia. It is not linked from the site, is marked `noindex`, and only opens for the owner.

How it is protected:

- **Cloudflare Access** sits in front of `/tracker` and asks for a one-time PIN sent to the owner's email.
- **The Worker (`src/worker.js`) checks again.** Every request to `/tracker/*` must carry a valid Access
  token for the email in `TRACKER_EMAIL`. Anything else gets the normal 404 page, so the tracker stays
  hidden even if Access is switched off or misconfigured.
- **The news itself is not in this repository.** Each day's edition is stored in Workers KV and served
  only through the Worker, so the public repo holds the page design but none of the content.

Worker settings (Cloudflare dashboard, Worker > Settings > Variables and Secrets):

| Name | Type | Value |
|---|---|---|
| `TEAM_DOMAIN` | Text | `https://<team>.cloudflareaccess.com` |
| `POLICY_AUD` | Text | The Access application's AUD tag |
| `TRACKER_EMAIL` | Text | The one email allowed to view the tracker |
| `TRACKER_INGEST_TOKEN` | Secret | A long random string (32+ characters) used by the daily update |

`wrangler deploy` creates the `TRACKER_KV` namespace on first deploy, and `keep_vars` keeps the dashboard
values above in place on every deploy.

### Daily editions

A scheduled job researches the day's news and publishes it with:

```sh
TRACKER_URL=https://<site> TRACKER_INGEST_TOKEN=<token> node tools/tracker-push.mjs edition.json
```

Each edition is a JSON object:

```jsonc
{
  "edition": "2026-12-09",                 // YYYY-MM-DD, one per day; re-sending a day replaces it
  "generated_at": "2026-12-09T03:00:00Z",
  "summary": ["Three to five one-sentence takeaways"],
  "watch": ["Upcoming dates worth tracking"],   // optional
  "items": [{
    "id": "voco-madinah-east",
    "date": "2026-12-02",                  // when the news broke
    "category": "pipeline",                // opening | pipeline | deal | brand | market | people
    "region": "GCC",                       // GCC | Asia
    "country": "Saudi Arabia", "city": "Madinah",
    "title": "IHG signs voco Madinah East",
    "summary": "One or two factual sentences.",
    "why": "Optional: why it matters.",
    "brand": "voco (IHG)", "company": "Adilla Company (owner)",
    "keys": 236, "value": "", "opening": "Mid-2029",
    "importance": 2,                       // 1 to 3; 3 shows a Key badge and sorts first
    "source": { "name": "IHG press release", "url": "https://…" }   // https only
  }]
}
```

Editions are kept for about 13 months and can be browsed with the arrows on the page.

Run the Worker's tests with `node --test tools/tracker-worker.test.mjs`.

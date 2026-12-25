# Public Lands Tracker

The maintained tracker is a static Leaflet application at https://garrettgcraig.com/wilderness. This repository owns its UI, JavaScript, boundary files and deployment. No R process, Shiny hosting, database or build step is required for visitors.

## Local development

From this repository root, run `python3 -m http.server 8000`, then open http://localhost:8000/wilderness.html. Run `node --test tests/lands-data.test.cjs tests/lands-sync.test.mjs` and `node --check assets/js/lands-tracker.js` before publishing. The static server does not run the sync function; `node tests/lands-dev-server.mjs` serves the site with an in-memory sync API at http://localhost:8788/wilderness.html.

The page loads `assets/css/lands-tracker.css`, `assets/js/lands-tracker.js` and the pure CSV helpers in `assets/js/lands-data.js`. Leaflet 1.9.4 and its license are vendored under `assets/vendor/leaflet`, so a third-party script CDN outage does not prevent startup.

## Basemaps

The Street default uses https://tile.openstreetmap.org with visible OpenStreetMap attribution. Topo and Satellite retain the existing Esri services. Change the `baseLayers` configuration in `lands-tracker.js` to change providers. CARTO's unauthenticated endpoint now returns API-key notices, so it is no longer used.

OpenStreetMap tiles are best-effort and subject to https://operations.osmfoundation.org/policies/tiles/. Keep normal browser caching and referrers. Do not add prefetching, bulk downloads or offline tile caches. If traffic grows, use a contracted provider or self-hosted tiles. Repeated tile errors show a notice directing visitors to another basemap; boundaries and visits remain usable.

## Visit storage and backups

Visits are always kept in the visitor's browser under the existing `lands_visited_wilderness`, `lands_visited_nps`, `lands_visited_national_forest` and `lands_visited_refuge` localStorage keys. If browser storage fails, the page explicitly asks the visitor to export before closing.

### Server sync

"Sync across devices" in the sidebar keeps visits on the server so they survive cleared browser data and show up on other devices. Turning it on makes a random 26-character sync code (130 bits) in the browser; there are no accounts. The code is the only credential, so anyone holding it can read and change that visit list. "Copy link for another device" copies `/wilderness#sync=<code>`; the code sits in the URL fragment, which browsers never send to servers or put in referrers.

- Server: `netlify/functions/lands-sync.mjs` at `/api/lands-sync`, logic in `netlify/lib/lands-sync.mjs`. Lists live in the `lands-visits` Netlify Blobs store under SHA-256 of the code, so the store never holds codes. A list is `{ visits: { wilderness: [...], nps: [...], national_forest: [...], refuge: [...] }, updated }`.
- Clients send changes as operations (`{ type, key, on }`), and the server applies them with an ETag compare-and-set, so two devices editing at once both keep their changes.
- Client: `assets/js/lands-sync.js`. Unsent operations queue in localStorage (`lands_sync_pending`) and send when the server is reachable, so the tracker works offline. On load, and when the tab becomes visible again, the server copy replaces the browser copy, with queued changes reapplied on top. Joining an existing code adds this browser's visits to it.
- Limits: 10,000 keys per layer per code, keys up to 200 characters, 1 MB requests, and 10 new codes per IP per day (`lands-visits-limits` store).
- To recover a list after losing every device, there is no lookup by person; keep the code or a CSV export. A list can be read in the Netlify UI (Blobs > `lands-visits`) if needed.

CSV export stays available as an offline backup and for moving visits without sync.

CSV export includes the layer type, persistent key and descriptive columns. Export includes saved keys absent from loaded boundaries, so a partial data outage does not silently strip backups. Import merges with existing visits, reports added/already-saved/unmatched rows, rejects malformed CSV, and is unavailable until all boundary layers load. It supports old Shiny `name`/`wid` exports, old static exports and current exports, including quoted multiline fields and UTF-8 BOMs.

`lands-wid-names.js` maps IDs from the legacy Shiny GeoJSON to names. Old `wilderness_visited_wids` browser storage is migrated once, retaining the original backup. Clear visits explicitly removes the old migration source so cleared visits do not reappear. Boundaries absent from the current snapshot cannot be mapped into the current tracker; unmatched CSV rows are reported.

### Containing areas

When a visitor marks a unit that lies wholly inside a single other unit (a wilderness inside one national forest, a wilderness inside a park, a small park inside a forest), the tracker marks that unit too and shows a short notice on the map, then keeps walking up (Lava Beds Wilderness marks Lava Beds National Monument, which marks Modoc National Forest). A unit spread across several units, such as John Muir Wilderness in Inyo and Sierra, opens a dialog asking which of them to mark, with every box unchecked, since the visitor may have entered only one. Clicks, search selects, CSV imports and the legacy migration all follow these rules; an import gathers its questions into one dialog. Visits arriving from sync are left alone, because the other device already applied the rules. Unmarking the smaller unit opens a dialog asking whether to unmark its visited containing units as well, with one checkbox per unit. A containing unit is left out of that question while another visited unit still lies inside it. Unmarking a containing unit directly never asks.

The relationships are precomputed in `data/lands-containment.json` by `scripts/build_lands_containment.py` (needs `shapely` and `pyproj`). Rerun it after refreshing any boundary file. A unit counts as contained when at least 96% of it lies within 1 km of the overlapping units and at least 90% lies inside them with no buffer, which absorbs the 500 to 600 m simplification in the bundled boundaries. A neighbor is named as a container only when it holds most of the unit or a real interior share of it, so simplified edges that spill a sliver over a neighbor do not count. A wilderness is never treated as containing a park or forest. Refuges only contain wilderness areas; a few island wilderness areas whose simplified outlines miss their refuge are listed by hand in `REFUGES_OF`. Each unit lists only its nearest containers; the browser follows them upward. If the file fails to load, the tracker works as before without automatic marks.

Map layers stack in fixed panes (forests at the bottom, then refuges, then parks, then wilderness), so the smaller unit stays clickable where they overlap.

NPS polygons sharing a unit code are one tracked unit: all constituent boundaries update together and their acreage is summed. Existing NPS code keys remain valid. Wilderness and forest keys retain their existing names.

## Boundary refresh

The national forest and NPS files were rebuilt in November 2026 by `scripts/rebuild_lands_boundaries.py` from complete downloads of the USFS administrative forest layer and the NPS boundary layer (the script's docstring has the download queries). The earlier R output had kept only one part of many multi-part forests and left 127 small NPS units with empty geometry. The rebuild keeps every property and key, drops forest parcels and holes under 1 km² (NPS: 0.02 km²), simplifies at 600 m (NPS: 300 m), and measures NPS acreage from the downloaded boundary. Rerun `scripts/build_lands_containment.py` after any boundary change.

In December 2026 every unit was compared with the live NPS and wilderness.net layers. No unit was absent from the files, but 20 small wilderness areas had empty geometry (their outlines were erased by the 500 m simplification), so they were counted and searchable yet never drawn. `rebuild_lands_boundaries.py --wilderness` restored them, and a test now fails if any unit has no boundary. NPS acreage and multi-state labels were refreshed in the same pass, and Chiricahua (a national park since October 2026) and Salem Maritime (a national historical park) were renamed. The Desert Shield and Desert Storm Memorial in Washington, DC, became a park unit in October 2026, but NPS has not published a boundary for it yet.

wilderness.net counts 806 wilderness areas and the tracker shows 801, because five pairs that share a name (Black Canyon, Coyote Mountains, Granite Mountain, Hells Canyon and Red Mountain, each in two states) are one unit here. Visit keys are names, so splitting them needs a migration.

Units whose largest part is under 3 km across also get a dot on the map until the outline is big enough to see (`updateDots` in `lands-tracker.js`).

### Wildlife refuges

`data/refuges.geojson` holds 547 national wildlife refuges, built by `scripts/build_refuges.py` from the U.S. Fish and Wildlife Service layer of land it holds an interest in (the docstring has the query). It leaves out waterfowl production areas, conservation areas, fish hatcheries, marine national monuments, and easements on private land, except for refuges that are mostly easement. States are computed from the outlines. Keys are refuge names. Some refuges, or parts of them, are closed to visitors.

R is retained as a preparation tool in `data/build_layers.R`, using `sf`, `dplyr` and `esri2sf`. From `data/`, run `Rscript build_layers.R`. The script skips existing GeoJSON files; archive a file before regenerating its layer. Review changes in names, codes, geometry and totals before committing. Counts reflect the bundled snapshot, not a promise of real-time nationwide coverage.

## Publishing and recovery

Publish through this website's existing deployment from `main`; the public route remains `/wilderness`. The old `garrettgcraig/wilderness-tracker` repository is a legacy reference and directs visitors here. Revert the repair commit to roll back UI changes; visit keys have not changed. Keep CSV backups before clearing or refreshing browser storage.

// The History tab: how the mouth cycle works, satellite views, and every breach, closure and
// overtopping event since the 2018–19 season (events.json, from scripts/build_devereux_events.py).

import { esc, COLORS, css, OBS, PRED, chart, legend, fullW, wide } from "../shared.js";
import { SHOW_FT, stageRowsToShown, eventsToShown } from "../datum.js";

const app = document.getElementById("app");

// ------------------------------------------------------------- events: breaches, closures, overtopping
let EVENTS = null; // events.json, from the Python project (scripts/build_devereux_events.py)
let evFilter = "all";
let evAll = false; // show every row (else the newest 12)
const EV_FILTERS = { all: "All", first: "Season's first breaches", later: "Later breaches", closure: "Closures", overtopping: "Overtopping", summer: "Summer overtopping" };
const evDate = (iso) => new Date(iso + ":00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const evTime = (iso) => new Date(iso + ":00Z").toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
const ft2 = (v) => (v == null ? "" : `${v.toFixed(1)} ft`);

function eventRows() {
  const ev = (EVENTS?.events || []).filter((e) => evFilter === "all" || (evFilter === "summer" ? e.type === "overtopping" && e.summer : evFilter === "first" || evFilter === "later" ? e.cat === evFilter : e.type === evFilter));
  const rows = ev.slice().reverse();
  const more = document.getElementById("ev-more");
  if (more) { more.hidden = evAll || rows.length <= 12; more.textContent = `Show all ${rows.length}`; }
  return rows.slice(0, evAll ? undefined : 12).map((e) => {
    const sameDay = e.start.slice(0, 10) === e.end.slice(0, 10);
    const when = e.type === "overtopping" && !sameDay ? `${evDate(e.start)} to ${evDate(e.end).replace(/, \d{4}$/, "")}` : evDate(e.start);
    const what = { breach: e.cat === "first" ? "Season's first breach" : "Later breach", closure: "Closure", overtopping: e.summer ? "Overtopping (summer)" : "Overtopping", pulse: "Tide pulse" }[e.type] ?? e.type;
    const detail = e.type === "breach" ? (e.peak_level_ft != null ? `peaked at ${ft2(e.peak_level_ft)}` : e.live ? "from the live sensor" : "no hourly level record") + (e.closedDays != null ? `, after ${e.closedDays} days closed` : "")
      : e.type === "closure" ? `level ${ft2(e.peak_level_ft)}`
      : `+${(e.total_rise_ft ?? 0).toFixed(2)} ft; tide ${ft2(e.tide_high_ft)}${e.surge_ft != null ? `, ${e.surge_ft >= 0 ? "+" : ""}${e.surge_ft.toFixed(1)} ft vs predicted` : ""}`;
    return `<tr class="ev-${e.type}"><td>${esc(when)}</td><td><span class="ev-tag ev-${e.type}${e.cat ? " ev-" + e.cat : ""}">${esc(what)}</span>${e.provisional ? ` <span class="ev-prov" title="Found in or moved by the level record; awaiting review">provisional</span>` : ""}</td><td>${esc(detail)}</td><td class="ev-note">${esc(e.note)}</td></tr>`;
  }).join("");
}

function exampleChart(x, w, h = 190) {
  const H = (iso) => Date.parse(iso + ":00Z") / 3600000; // local clock hours
  const pts = x.hourly.map(([t, lv, o, p]) => ({ h: H(t), lv, o, p }));
  const ys = pts.flatMap((q) => [q.lv, q.o]).filter((v) => v != null);
  const xs = pts.map((q) => q.h);
  const mids = []; for (let h = Math.ceil(xs[0] / 24) * 24; h <= xs.at(-1); h += 24) mids.push(h);
  return chart({
    width: w ?? (wide() ? Math.round((fullW() - 40) / 2) : fullW()), height: h,
    yMin: Math.floor(Math.min(...ys) - 0.3), yMax: Math.ceil(Math.max(...ys) + 0.3), yFmt: (v) => v.toFixed(0), yLabel: "water level, ft NAVD88",
    bands: [{ x0: H(x.start), x1: H(x.end) + 1, color: COLORS.ochre, opacity: 0.16 }],
    series: [
      { type: "line", color: PRED(), width: 1.2, dash: "3 3", points: pts.map((q) => ({ x: q.h, y: q.p })) },
      { type: "line", color: OBS(), width: 1.4, opacity: 0.85, points: pts.map((q) => ({ x: q.h, y: q.o })) },
      { type: "line", color: css("--color-text"), width: 2.2, points: pts.map((q) => ({ x: q.h, y: q.lv })) },
    ],
    xTicks: mids, xFmt: (h) => new Date(h * 3600000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }),
  });
}

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-evmore]")) { evAll = true; document.getElementById("ev-rows").innerHTML = eventRows(); return; }
  const b = e.target.closest("[data-evf]");
  if (!b) return;
  evFilter = b.dataset.evf;
  document.querySelectorAll("[data-evf]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  document.getElementById("ev-rows").innerHTML = eventRows();
});

// ------------------------------------------------------------- Nov 25, 2026 overtopping, on video
// Hand-added (overtopping-2026-11-25.json; videos in media/overtopping-2026-11-25/): hourly level and tide around the event,
// and its row for the event table, merged in below if a rebuild of events.json leaves it out.
const OT = "/devereux/media/overtopping-2026-11-25/";
let OT_EVENT = null;
const OT_VIDEOS = [
  { file: "IMG_7788.mp4", poster: "IMG_7788-poster.jpg", time: "8:50 AM", alt: "Video: thin sheets of white water running far up the beach toward the slough, with the dunes and the Santa Ynez Mountains behind.", caption: "8:50 AM. Waves run up the beach toward the slough near the top of the high tide." },
  { file: "IMG_7792.mp4", poster: "IMG_7792-poster.jpg", time: "8:53 AM", alt: "Video: foamy wave wash spilling over the sand berm into the calm slough, with driftwood floating in the slough.", caption: "8:53 AM. Wave wash spills over the berm into the slough." },
];
// slough level alone, on a tight axis so the 0.2 ft step shows
function otLevelChart(x) {
  const H = (iso) => Date.parse(iso + ":00Z") / 3600000;
  const pts = x.hourly.map(([t, lv]) => ({ x: H(t), y: lv })).filter((q) => q.y != null);
  const mids = []; for (let h = Math.ceil(pts[0].x / 24) * 24; h <= pts.at(-1).x; h += 24) mids.push(h);
  return chart({
    width: wide() ? Math.round((fullW() - 40) / 2) : fullW(), height: 190, left: 44,
    yMin: 8.1, yMax: 8.5, yFmt: (v) => v.toFixed(1), yLabel: "slough level, ft NAVD88",
    bands: [{ x0: H(x.start), x1: H(x.end) + 1, color: COLORS.ochre, opacity: 0.16 }],
    series: [{ type: "line", color: css("--color-text"), width: 2.2, points: pts }],
    xTicks: mids, xFmt: (h) => new Date(h * 3600000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }),
  });
}
function overtopHtml() {
  if (!OT_EVENT) return "";
  return `
  <div class="ot-feature" id="overtopping-2026-11-25">
    <h3>On video: waves over the berm, November 25, 2026</h3>
    <p class="intro">On the morning of November 25 one of the year's highest tides came in higher than predicted, and waves running up on top of it spilled over the closed berm into the slough. The Santa Barbara tide gauge peaked at ${OT_EVENT.tide_high_ft.toFixed(1)} ft around 9 AM, about ${OT_EVENT.surge_ft.toFixed(1)} ft above the prediction. With no rain, the slough rose about ${OT_EVENT.total_rise_ft.toFixed(1)} ft, from 8.16 to 8.36 ft, between 8 and 10:30 AM, then held there. The mouth stayed closed: overtopping adds water to the slough but doesn't cut a channel the way a breach does.</p>
    <div class="ot-videos">${OT_VIDEOS.map((v) => `
      <figure class="ot-video">
        <video src="${OT}${v.file}" poster="${OT}${v.poster}" controls muted playsinline preload="none" aria-label="${esc(v.alt)}"></video>
        <figcaption>${esc(v.caption)}</figcaption>
      </figure>`).join("")}</div>
    <div class="ev-examples">
      <figure class="ev-example">
        ${legend([[css("--color-text"), "slough level", "line"], [COLORS.ochre, "overtopping", "vband", 0.3]])}
        ${otLevelChart(OT_EVENT)}
        <figcaption><strong>The slough, zoomed in.</strong> A flat line for two days, then a 0.2 ft step up in the two and a half hours around high tide.</figcaption>
      </figure>
      <figure class="ev-example">
        ${legend([[css("--color-text"), "slough level", "line"], [OBS(), "tide, observed (NOAA Santa Barbara)", "line"], [PRED(), "tide, predicted", "dash"]])}
        ${exampleChart(OT_EVENT)}
        <figcaption><strong>The tide.</strong> Each morning's high tide ran about a foot over the prediction, and on November 25 it came within about 0.3 ft of the slough's own level.</figcaption>
      </figure>
    </div>
    <p class="note">Hourly slough level from the live sensor and NOAA 9411340 tide (highest reading each hour), in ft NAVD88, Pacific time. Videos start muted. The Breach Watch model doesn't use tides, but the water the waves added stays in the slough, so the forecast starts from the higher level.</p>
  </div>`;
}

// ------------------------------------------------------------- satellite frames
// The clearest image of each stage of the cycle. Sentinel-2 L2A true color (10 m) for the
// stages only a frequent satellite catches; USDA NAIP aerial photos (0.6 m, flown in late spring
// or summer every two years) where one fits. Levels are the re-leveled daily means.
const SAT = "/devereux/media/satellite/";
const FRAMES = [
  { key: "dry", label: "Dry", date: "July 13, 2016", src: "NAIP aerial photo, 0.6 m", text: "Midsummer in a drought year. The lower slough has dried to a salt flat, with water left only in the channels. (The north arms look different because they were restored from 2017 to 2019.)" },
  { key: "filling", label: "Filling", date: "October 27, 2025", src: "Sentinel-2, 10 m", text: "First storms, 5.6 ft. Early rain pools in the lower slough while the berm holds." },
  { key: "full", label: "Full", date: "February 6, 2020", src: "Sentinel-2, 10 m", text: "Full, 9.4 ft, after 323 days closed. It breached five weeks later. (Every day before the November 2025 breach was cloudy, so this frame comes from 2020.)" },
  { key: "tidal", label: "Tidal", date: "November 26, 2025", src: "Sentinel-2, 10 m", text: "Open, 11 days after the November 15 breach. The slough drains to about 4 ft and rises and falls with the tide." },
  { key: "reclosed", label: "Closed again", date: "May 21, 2020", src: "NAIP aerial photo, 0.6 m", text: "Closed again, 6.3 ft. Waves rebuilt the berm about seven weeks earlier, after the March 16 breach, and the lower slough is holding water again." },
  { key: "now", label: "Latest", date: "November 11, 2026", src: "Sentinel-2, 10 m", text: "The most recent clear image, 6.3 ft. Water fills the lower slough; the north arms are still mostly dry." },
];
let frameIdx = FRAMES.length - 1;
function setFrame(i) {
  frameIdx = (i + FRAMES.length) % FRAMES.length;
  document.querySelectorAll(".frames .stage img").forEach((im, k) => im.classList.toggle("on", k === frameIdx));
  document.querySelectorAll(".frames .strip button, ol.stages button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.frame) === frameIdx)));
  const f = FRAMES[frameIdx], cap = document.getElementById("frame-cap");
  if (cap) cap.innerHTML = `<span class="when">${esc(f.date)} · ${esc(f.src)}</span>${esc(f.text)}`;
}
const framesHtml = () => `
  <figure class="frames" aria-label="The slough from orbit through one cycle">
    <div class="stage">${FRAMES.map((f, k) => `<img src="${SAT}${f.key}.jpg" alt="Overhead view of Devereux Slough, ${esc(f.date)}: ${esc(f.text)}" class="${k === frameIdx ? "on" : ""}" ${k === frameIdx ? "" : `loading="lazy"`} decoding="async" width="1056" height="960" />`).join("")}</div>
    <div class="strip" role="group" aria-label="Stages of the cycle">${FRAMES.map((f, k) => `<button type="button" data-frame="${k}" aria-pressed="${k === frameIdx}"><img src="${SAT}${f.key}-thumb.jpg" alt="" loading="lazy" />${esc(f.label)}</button>`).join("")}</div>
    <figcaption id="frame-cap"><span class="when">${esc(FRAMES[frameIdx].date)} · ${esc(FRAMES[frameIdx].src)}</span>${esc(FRAMES[frameIdx].text)}</figcaption>
  </figure>`;
document.addEventListener("click", (e) => { const b = e.target.closest("[data-frame]"); if (b) setFrame(Number(b.dataset.frame)); });
document.addEventListener("keydown", (e) => {
  if (!e.target.closest?.(".frames .strip")) return;
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    setFrame(frameIdx + (e.key === "ArrowRight" ? 1 : -1));
    document.querySelector(`[data-frame="${frameIdx}"]`)?.focus();
  }
});

// ------------------------------------------------------------- breach gallery (Nov 15, 2025)
const MEDIA = "/devereux/media/breach-2025-11-15/";
const GALLERY = [
  { file: "IMG_3006.jpg", thumb: "IMG_3006-thumb.jpg", time: "3:54 PM", alt: "Sands Beach and the dunes above the slough mouth under storm haze, with surf and the Ellwood bluffs beyond.", caption: "3:54 PM. Storm haze over Sands Beach and the dunes above the slough mouth." },
  { file: "IMG_3007.mp4", thumb: "IMG_3007-poster-thumb.jpg", poster: "IMG_3007-poster.jpg", video: "0:11", time: "3:59 PM", alt: "Video: the sand berm, with the ocean on the left and the brimming slough on the right.", caption: "3:59 PM. The berm, with the ocean on the left and the full slough on the right." },
  { file: "IMG_3008.jpg", thumb: "IMG_3008-thumb.jpg", time: "4:00 PM", alt: "The beach at the mouth strewn with kelp, slough water pooling on the sand, people gathering in the distance.", caption: "4:00 PM. Slough water pooling across the beach as people start to gather." },
  { file: "IMG_3009.jpg", thumb: "IMG_3009-thumb.jpg", time: "4:00 PM", alt: "Wider view of the kelp-strewn beach and the dunes, with small groups of people near the water.", caption: "4:00 PM. Waiting on the berm." },
  { file: "GGC_1901.jpg", thumb: "GGC_1901-thumb.jpg", time: "4:11 PM", alt: "Two snowy egrets standing in shallow water at the slough's edge.", caption: "4:11 PM. Snowy egrets working the edge of the swollen slough." },
  { file: "GGC_1910.jpg", thumb: "GGC_1910-thumb.jpg", time: "4:15 PM", alt: "A small pale sandpiper, likely a sanderling, probing wet sand and pebbles.", caption: "4:15 PM. A small sandpiper (likely a sanderling) feeding in the wet sand." },
  { file: "GGC_1911.jpg", thumb: "GGC_1911-thumb.jpg", time: "4:15 PM", alt: "Close view of the same sandpiper with its bill in the sand.", caption: "4:15 PM. The same bird, head down." },
  { file: "IMG_3012.jpg", thumb: "IMG_3012-thumb.jpg", time: "4:36 PM", alt: "Four people in rain jackets standing on the berm beside a thin channel of water running toward the ocean.", caption: "4:36 PM. The first trickle cuts across the berm." },
  { file: "IMG_1627.mp4", thumb: "IMG_1627-poster-thumb.jpg", poster: "IMG_1627-poster.jpg", video: "0:33", time: "4:43 PM", alt: "Video: water spreading in a sheet across the beach toward the surf while two people watch.", caption: "4:43 PM. Slough water sheeting across the beach to the surf." },
  { file: "IMG_3013.mp4", thumb: "IMG_3013-poster-thumb.jpg", poster: "IMG_3013-poster.jpg", video: "1:05", time: "4:43 PM", alt: "Video: a shallow stream crossing the wide beach, with people standing along it.", caption: "4:43 PM. The outflow finds its path across the sand." },
  { file: "IMG_1631.jpg", thumb: "IMG_1631-thumb.jpg", time: "5:11 PM", alt: "A group of people on the berm at dusk beside the widening channel.", caption: "5:11 PM. Dusk, and the channel is widening." },
  { file: "IMG_3015.jpg", thumb: "IMG_3015-thumb.jpg", time: "5:28 PM", alt: "Silhouettes of three people watching dark water rush past against a fading sky.", caption: "5:28 PM. Watching the slough drain in the last light." },
  { file: "IMG_3019.mp4", thumb: "IMG_3019-poster-thumb.jpg", poster: "IMG_3019-poster.jpg", video: "0:14", time: "5:41 PM", alt: "Video after dark: fast, churning water rushing through the breach channel.", caption: "5:41 PM. Full flow through the breach after dark." },
  { file: "IMG_3022.jpg", thumb: "IMG_3022-thumb.jpg", time: "5:45 PM", alt: "Two people silhouetted on the bank of a deep channel cut through the berm, water pouring out under a glowing overcast sky.", caption: "5:45 PM. The channel cut through the berm." },
  { file: "IMG_2389.mp4", thumb: "IMG_2389-poster-thumb.jpg", poster: "IMG_2389-poster.jpg", video: "0:15", time: "6:04 PM", alt: "Video at night: standing waves in the breach channel as the slough empties into the ocean.", caption: "6:04 PM. Standing waves as the slough empties into the sea." },
];

let lbIndex = 0;
function showLightbox(i) {
  const dlg = document.getElementById("lightbox");
  lbIndex = (i + GALLERY.length) % GALLERY.length;
  const g = GALLERY[lbIndex];
  const media = document.getElementById("lb-media");
  media.querySelector("video")?.pause();
  media.innerHTML = g.video
    ? `<video src="${MEDIA}${g.file}" poster="${MEDIA}${g.poster}" controls muted playsinline autoplay preload="metadata" aria-label="${esc(g.alt)}"></video>`
    : `<img src="${MEDIA}${g.file}" alt="${esc(g.alt)}" />`;
  document.getElementById("lb-caption").textContent = `${g.caption} (${lbIndex + 1} of ${GALLERY.length})`;
  if (!dlg.open) dlg.showModal();
}
function initGallery() {
  const dlg = document.getElementById("lightbox");
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-gallery]");
    if (t) showLightbox(Number(t.dataset.gallery));
  });
  document.getElementById("lb-prev").onclick = () => showLightbox(lbIndex - 1);
  document.getElementById("lb-next").onclick = () => showLightbox(lbIndex + 1);
  document.getElementById("lb-close").onclick = () => dlg.close();
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); }); // click on backdrop
  dlg.addEventListener("close", () => { document.getElementById("lb-media").innerHTML = ""; });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") showLightbox(lbIndex - 1);
    if (e.key === "ArrowRight") showLightbox(lbIndex + 1);
  });
}

// ------------------------------------------------------------- seasons
// Water year: October through September, named for the year it ends in.
// ------------------------------------------------------------- watershed map
// Devereux Creek watershed outline and creeks: USGS NHDPlus (NLDI basin and upstream
// flowlines for the slough's outlet reach, COMID 17596217), simplified to ~10 m. Points are
// [lon, lat] * 1e5, delta-encoded.
const WS_RING = "-11988063,3441095 31,117 -37,34 100,48 -42,250 -148,98 -215,77 -154,0 -360,297 -310,120 -924,142 -500,357 97,205 7,143 -134,104 71,182 73,57 122,51 124,139 252,121 -8,26 31,7 -8,26 32,6 -8,26 79,28 49,108 165,4 0,160 48,21 56,186 152,165 234,96 -31,236 51,202 159,98 81,230 -73,153 24,133 108,73 182,-197 149,-368 172,-47 105,-162 203,-129 -40,-86 -136,-69 -67,-149 119,-233 160,-113 125,-283 154,-24 115,-82 237,-269 44,-89 90,-62 106,-144 415,-94 107,-89 -45,-216 -3,-368 -69,-175 -231,-401 -97,-124 272,-109 168,-104 -4,-93 -176,-73 -393,27 -125,-15 105,-232 -278,-33 -104,9 -267,-167 -126,27 -48,88 56,56 -69,66";
const WS_SLOUGH = "-11987352,3441715 -427,-584 -164,-102 -99,-33";
const WS_CREEKS = [
  "-11987821,3442031 -17,-53 17,-25 124,-16 180,-2 143,-133 19,-39 3,-48",
  "-11989001,3442351 111,18 91,-38 196,-44 30,-25 31,-53 47,-39 83,-57 124,-59 22,-3 99,48 53,-6 69,-28 224,-34",
  "-11988842,3445475 39,-32 58,-103 17,-107 -33,-117 3,-163 -17,-64 -3,-151 72,-176 0,-133 -49,-116 -50,-172 11,-69 80,-68 -16,-108 -28,-62 8,-43 28,-44 5,-66 17,-14 99,-25 119,-48 91,-85 45,-68 5,-48 -19,-110 33,-58 268,-254 130,-45 22,-16 33,-60 91,-73 3,-32 -108,-151 -36,-92 111,-235 -8,-236",
  "-11990305,3443122 53,-114 0,-44 -63,-185 0,-78 30,-46 260,-252 49,-2 61,21 91,0 116,23 72,-16 83,-60 69,-30 83,-11 229,0 169,14 2,9",
  "-11989794,3443500 25,-103 31,-51 240,-256 88,-62 14,-25 3,-238 30,-39 92,-57 168,-224 102,-94",
];
// decoded as Leaflet [lat, lon] pairs
const wsDecode = (str) => { let x = 0, y = 0; return str.split(" ").map((t) => { const [a, b] = t.split(",").map(Number); x += a; y += b; return [y / 1e5, x / 1e5]; }); };
const LEAFLET = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/";
let wsMapEl = null, wsMap = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = LEAFLET + "leaflet.min.css"; document.head.append(css);
  return new Promise((ok, fail) => { const js = document.createElement("script"); js.src = LEAFLET + "leaflet.min.js"; js.onload = ok; js.onerror = fail; document.head.append(js); });
}
// The map lives outside render(): each render leaves a slot and the same map element moves in,
// so re-rendering (resize, theme) doesn't rebuild the map.
function mountWatershedMap() {
  const slot = document.getElementById("ws-map-slot");
  if (!slot) return;
  if (wsMapEl) { slot.replaceWith(wsMapEl); wsMap?.invalidateSize(); return; }
  wsMapEl = document.createElement("div"); wsMapEl.id = "ws-map"; wsMapEl.className = "ws-map";
  wsMapEl.setAttribute("role", "img"); wsMapEl.setAttribute("aria-label", "Satellite map of the Devereux Creek watershed, outlined from the foothills down to the slough mouth at Sands Beach");
  slot.replaceWith(wsMapEl);
  loadLeaflet().then(() => {
    const L = window.L;
    wsMap = L.map(wsMapEl, { scrollWheelZoom: false, attributionControl: true, zoomSnap: 0.25 });
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18, attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics; watershed and creeks: USGS NHDPlus" }).addTo(wsMap);
    const ring = L.polygon(wsDecode(WS_RING), { color: "#E0B656", weight: 2.5, fillColor: "#E0B656", fillOpacity: 0.08 }).addTo(wsMap);
    for (const c of WS_CREEKS) L.polyline(wsDecode(c), { color: "#8FD0FF", weight: 2, opacity: 0.9 }).addTo(wsMap);
    const slough = wsDecode(WS_SLOUGH);
    L.polyline(slough, { color: "#8FD0FF", weight: 4, opacity: 0.95 }).addTo(wsMap);
    const label = (ll, text, dir = "right") => L.circleMarker(ll, { radius: 5, color: "#1B2530", weight: 1.5, fillColor: "#F3EBDD", fillOpacity: 1 })
      .bindTooltip(text, { permanent: true, direction: dir, className: "ws-label" }).addTo(wsMap);
    label(slough.at(-1), "Slough mouth, Sands Beach", "left");
    label(slough[0], "Upper slough, North Campus Open Space", "top");
    wsMap.fitBounds(ring.getBounds(), { padding: [16, 16] });
  }).catch(() => { wsMapEl.innerHTML = `<p class="note">The map couldn't load.</p>`; });
}

const LOGGED_FROM = "2018-10-01";
const wyOf = (iso) => +iso.slice(0, 4) + (+iso.slice(5, 7) >= 10 ? 1 : 0);
const median = (a) => { const b = a.slice().sort((x, y) => x - y), n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null; };
const daysBetween = (a, b) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400000);

// Tag each breach as the season's first or a later one, and note how long the berm held.
function classify(events) {
  const seen = new Set();
  let lastClose = null;
  for (const e of events) {
    if (e.type === "closure") lastClose = e.start;
    if (e.type !== "breach") continue;
    const wy = wyOf(e.start);
    e.cat = seen.has(wy) ? "later" : "first";
    seen.add(wy);
    e.closedDays = lastClose ? daysBetween(lastClose, e.start) : null;
    lastClose = null;
  }
}

// One row per water year: when the berm was closed (shaded), breaches, closures and overtopping.
function seasonTimeline(events) {
  const mouth = events.filter((e) => e.type === "breach" || e.type === "closure");
  const first = wyOf(events[0].start), last = wyOf(new Date().toISOString().slice(0, 10));
  const years = []; for (let y = last; y >= first; y--) years.push(y);
  const W = fullW(), rowH = 30, m = { l: 64, r: 12, t: 26, b: 8 }, H = m.t + years.length * rowH + m.b;
  const X = (d) => m.l + (d / 365) * (W - m.l - m.r);
  const doy = (iso, wy) => (Date.parse(iso.slice(0, 10)) - Date.UTC(wy - 1, 9, 1)) / 86400000;
  const today = new Date().toISOString().slice(0, 10);
  // closed spans: closed from the start of the record until the first breach, then by the log
  const spans = []; let state = "closed", from = `${first - 1}-10-01`;
  for (const e of mouth) {
    const s = e.type === "breach" ? "open" : "closed";
    if (s !== state) { if (state === "closed") spans.push([from, e.start]); state = s; from = e.start; }
  }
  if (state === "closed") spans.push([from, today]);
  const breachC = css("--breach"), muted = css("--color-muted"), skyC = document.body.classList.contains("dark-mode") ? COLORS.mist : COLORS.sky;
  let g = "";
  const months = ["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep"];
  months.forEach((mo, k) => {
    const x = X(doy(`${2001 + (k < 3 ? -1 : 0)}-${String(((k + 9) % 12) + 1).padStart(2, "0")}-01`, 2001));
    g += `<line class="grid" x1="${x}" x2="${x}" y1="${m.t - 4}" y2="${H - m.b}"/>${W > 560 || k % 2 === 0 ? `<text x="${x + 3}" y="${m.t - 10}">${mo}</text>` : ""}`;
  });
  years.forEach((wy, i) => {
    const y = m.t + i * rowH + rowH / 2;
    g += `<text x="${m.l - 8}" y="${y + 4}" text-anchor="end">${wy - 1}–${String(wy).slice(2)}</text>`;
    const a = `${wy - 1}-10-01`, b = `${wy}-10-01`;
    for (const [s0, s1] of spans) {
      const lo = s0 > a ? s0 : a, hi = (s1 < b ? s1 : b) > today ? today : (s1 < b ? s1 : b);
      if (lo >= hi) continue;
      g += `<rect x="${X(doy(lo, wy)).toFixed(1)}" y="${y - 5}" width="${Math.max(1, X(doy(hi, wy)) - X(doy(lo, wy))).toFixed(1)}" height="10" rx="2" fill="${muted}" opacity="0.22"/>`;
    }
    for (const e of events.filter((e) => wyOf(e.start) === wy)) {
      const x = X(doy(e.start, wy)).toFixed(1);
      const t = `<title>${esc(evDate(e.start))}: ${esc(e.type === "breach" ? (e.cat === "first" ? "season's first breach" : "later breach") : e.type)}${e.peak_level_ft != null && e.type === "breach" ? `, ${e.peak_level_ft.toFixed(1)} ft` : ""}${e.provisional ? " (provisional)" : ""}</title>`;
      if (e.type === "breach" && e.cat === "first") g += `<circle cx="${x}" cy="${y}" r="7" fill="${breachC}">${t}</circle>`;
      else if (e.type === "breach") g += `<circle cx="${x}" cy="${y}" r="5.5" fill="var(--color-bg)" stroke="${breachC}" stroke-width="2.2">${t}</circle>`;
      else if (e.type === "closure") g += `<line x1="${x}" x2="${x}" y1="${y - 7}" y2="${y + 7}" stroke="${muted}" stroke-width="2.4">${t}</line>`;
      else g += `<path d="M${x},${y - 7} l-4.5,-8 h9Z" fill="${skyC}">${t}</path>`;
    }
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mouth events by water year">${g}</svg>`;
}

// Legend for the season timeline, drawn with the same marks as the chart
function timelineLegend() {
  const breachC = css("--breach"), muted = css("--color-muted"), skyC = document.body.classList.contains("dark-mode") ? COLORS.mist : COLORS.sky;
  const sw = (inner, w = 18) => `<svg width="${w}" height="16" viewBox="0 0 ${w} 16" aria-hidden="true">${inner}</svg>`;
  const items = [
    [sw(`<circle cx="9" cy="8" r="6" fill="${breachC}"/>`), "season's first breach"],
    [sw(`<circle cx="9" cy="8" r="5" fill="none" stroke="${breachC}" stroke-width="2.2"/>`), "later breach"],
    [sw(`<line x1="9" x2="9" y1="1" y2="15" stroke="${muted}" stroke-width="2.4"/>`), "closure"],
    [sw(`<path d="M9,13 l-4.5,-8 h9Z" fill="${skyC}"/>`), "overtopping"],
    [sw(`<rect x="1" y="3" width="24" height="10" rx="2" fill="${muted}" opacity="0.22"/>`, 26), "mouth closed"],
  ];
  return `<div class="legend tl-legend">${items.map(([m, l]) => `<span>${m}${esc(l)}</span>`).join("")}</div>`;
}

// ------------------------------------------------------------- days open to the tide
// Reviewed mouth record by water year (devereux-breach, CCBER mouth log with Garrett's
// corrections; the breach day counts as open). Seasons after the last row are computed
// live from the event record. partial: level logging covered only part of the year.
const MOUTH_YEARS = [
  { wy: 2019, open: 73, closed: 292, openings: 1, longest: 73, span: "Jan 7 to Mar 20" },
  { wy: 2020, open: 17, closed: 349, openings: 2, longest: 10 },
  { wy: 2021, open: 18, closed: 347, openings: 1, longest: 18, partial: true },
  { wy: 2022, open: 24, closed: 341, openings: 1, longest: 24 },
  { wy: 2023, open: 46, closed: 319, openings: 4, longest: 35, span: "Dec 31 to Feb 3", partial: true },
  { wy: 2024, open: 40, closed: 322, leaky: 4, openings: 4, longest: 19, partial: true },
  { wy: 2025, open: 21, closed: 344, openings: 2, longest: 18 },
  { wy: 2026, open: 99, closed: 266, openings: 2, longest: 83, span: "Nov 15 to Feb 5" },
];
const isoAdd = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400000).toISOString().slice(0, 10);
// the season in progress, from breaches and closures since Oct 1, through yesterday
function currentMouthYear(ev) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Los_Angeles" });
  const wy = +today.slice(0, 4) + (+today.slice(5, 7) >= 10 ? 1 : 0);
  if (wy <= MOUTH_YEARS.at(-1).wy) return null;
  const start = `${wy - 1}-10-01`, end = isoAdd(today, -1);
  if (end < start) return null;
  const all = [...ev].filter((e) => e.type === "breach" || e.type === "closure").sort((a, b) => a.start.localeCompare(b.start));
  const before = all.filter((e) => e.start.slice(0, 10) < start).at(-1);
  let open = before?.type === "breach" ? start : null, nOpen = 0, openings = 0, longest = 0;
  for (const e of all.filter((e) => e.start.slice(0, 10) >= start && e.start.slice(0, 10) <= end)) {
    const d = e.start.slice(0, 10);
    if (e.type === "breach" && !open) { open = d; openings++; }
    if (e.type === "closure" && open) { const k = daysBetween(open, d); nOpen += k; longest = Math.max(longest, k); open = null; }
  }
  if (open) { const k = daysBetween(open, end) + 1; nOpen += k; longest = Math.max(longest, k); }
  const total = daysBetween(start, end) + 1;
  return { wy, open: nOpen, closed: total - nOpen, openings, longest, current: true, through: end };
}
function mouthYearsHtml(ev) {
  const cur = currentMouthYear(ev), rows = cur ? [...MOUTH_YEARS, cur] : MOUTH_YEARS;
  const max = Math.max(...rows.map((r) => r.open)), med = median(MOUTH_YEARS.map((r) => r.open));
  const sd = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const wyLabel = (r) => `${r.wy - 1}–${String(r.wy).slice(2)}${r.partial ? "*" : ""}${r.current ? ` <span class="muted sub">so far, to ${sd(r.through)}</span>` : ""}`;
  return `
    <p class="intro">Most of the year the berm keeps the slough closed. After a breach it is open to the ocean and rises and falls with the tide until waves seal it again. A typical year has about ${Math.round(med / 5) * 5} of these tidal days; the longest stretches came in 2018–19 and 2025–26, when the mouth stayed open for more than two months.</p>
    <div class="table-scroll"><table class="days mouth-years">
      <thead><tr><th>Water year</th><th>Tidal days</th><th></th><th>Closed days</th><th>Openings</th><th>Longest open</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.current ? "today" : ""}"><td>${wyLabel(r)}</td><td>${r.open}</td><td class="mbar"><span style="width:${max ? (100 * r.open) / max : 0}%"></span></td><td>${r.closed}${r.leaky ? "†" : ""}</td><td>${r.openings}</td><td>${r.openings ? `${r.longest} days${r.span ? ` <span class="muted sub">${r.span}</span>` : ""}` : "none"}</td></tr>`).join("")}</tbody>
    </table></div>
    <p class="note">Water years run October 1 to September 30. A breach day counts as open. Every opening on record began with a rain breach, and nearly all tidal days fall between November and April. From CCBER's mouth log with corrections checked against the level record; the season in progress is counted from the events below. * Level logging covered only part of that year, so the mouth record leans more on CCBER's log. † Plus 4 days in February 2024 when king tides seeped through a closed berm.</p>`;
}

// ------------------------------------------------------------- days at each water level
// Daily mean level (stage-history.json, the re-leveled record the Outlook uses), counted into
// 1-ft bins per water year. Days with no reading get their own column.
let STAGE = null;
const LEVEL_BINS = [[-Infinity, 4, "below 4"], [4, 5, "4–5"], [5, 6, "5–6"], [6, 7, "6–7"], [7, 8, "7–8"], [8, 9, "8–9"], [9, Infinity, "9 and up"]];
function levelDays() {
  if (!STAGE?.stage?.length) return null;
  const through = STAGE.stage.at(-1)[0];
  const byWy = new Map();
  for (const [d, ft] of STAGE.stage) {
    if (d < LOGGED_FROM || ft == null) continue;
    const wy = wyOf(d);
    if (!byWy.has(wy)) byWy.set(wy, new Array(LEVEL_BINS.length).fill(0));
    byWy.get(wy)[LEVEL_BINS.findIndex(([lo, hi]) => ft >= lo && ft < hi)]++;
  }
  const rows = [...byWy.keys()].sort((a, b) => b - a).map((wy) => {
    const end = `${wy}-09-30` < through ? `${wy}-09-30` : through;
    const total = daysBetween(`${wy - 1}-10-01`, end) + 1;
    const bins = byWy.get(wy);
    return { wy, bins, missing: Math.max(0, total - bins.reduce((a, b) => a + b, 0)), current: end === through && through < `${wy}-09-30`, through };
  });
  return { rows, max: Math.max(...rows.flatMap((r) => r.bins)) };
}
function levelDaysHtml() {
  const L = levelDays();
  if (!L) return `<p class="note">The level record didn't load.</p>`;
  const dark = document.body.classList.contains("dark-mode");
  const hue = dark ? COLORS.mist : COLORS.sky;
  const sd = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const cell = (n, wy, label) => {
    const f = n / L.max;
    const bg = n ? `color-mix(in srgb, ${hue} ${Math.round(8 + 82 * Math.sqrt(f))}%, transparent)` : "transparent";
    const ink = n && Math.sqrt(f) > 0.6 ? (dark ? "#0E1A24" : "#fff") : "var(--color-text)";
    return `<td class="lvd" style="background:${bg};color:${n ? ink : "var(--color-muted)"}" title="${wy - 1}–${String(wy).slice(2)}: ${n} days ${label === "below 4" || label === "9 and up" ? label : "at " + label} ft">${n || "·"}</td>`;
  };
  return `
    <p class="intro">How many days the slough spent at each water level in each water year, from the daily mean level. Most years it sits between 4 and 7 ft. Twice it held at 9 ft or more behind a tall berm for weeks before breaking: 70 days from Christmas 2019 to March 2020, and a month from late December 2023 to January 2024.</p>
    <div class="table-scroll"><table class="days level-days">
      <thead><tr><th>Water year</th>${LEVEL_BINS.map(([, , l]) => `<th>${l}${l === "below 4" ? " ft" : ""}</th>`).join("")}<th>No reading</th></tr></thead>
      <tbody>${L.rows.map((r) => `<tr class="${r.current ? "today" : ""}"><td>${r.wy - 1}–${String(r.wy).slice(2)}${r.current ? ` <span class="muted sub">so far, to ${sd(r.through)}</span>` : ""}</td>${r.bins.map((n, k) => cell(n, r.wy, LEVEL_BINS[k][2])).join("")}<td class="lvd muted">${r.missing || "·"}</td></tr>`).join("")}</tbody>
    </table></div>
    <p class="note">Bins are 1 ft of daily mean water level, ft NAVD88; the stronger the color, the more days. The breach level is usually between about 9.5 and 10.5 ft. Levels come from CCBER's loggers and the live sensor, put on one datum and shown as the UC Davis sensor reports them, as on the Outlook. Days with no logger or sensor reading are counted under No reading.</p>`;
}

// ------------------------------------------------------------- render
function render() {
  const ev = EVENTS.events;
  const n = (f) => ev.filter(f).length;
  const firsts = ev.filter((e) => e.cat === "first"), laters = ev.filter((e) => e.cat === "later");
  const pk = (a) => a.map((e) => e.peak_level_ft).filter((v) => v != null);
  const mf = median(pk(firsts)), ml = median(pk(laters));
  const rng = (a) => (a.length ? `${Math.min(...a).toFixed(1)} to ${Math.max(...a).toFixed(1)} ft` : "");
  const cd = (a) => { const m = median(a.map((e) => e.closedDays).filter((v) => v != null)); return m == null ? m : Math.round(m); };
  const no = n((e) => e.type === "overtopping"), ns = n((e) => e.type === "overtopping" && e.summer);
  const nu = n((e) => e.type !== "overtopping" && e.logged === false && !e.live);
  const breachC = css("--breach"), skyC = document.body.classList.contains("dark-mode") ? COLORS.mist : COLORS.sky;
  const cards = [
    ["first", "Season's first breaches", firsts.length, mf != null ? `median peak ${mf.toFixed(1)} ft (${rng(pk(firsts))}), after a median ${cd(firsts)} days closed` : ""],
    ["later", "Later breaches", laters.length, ml != null ? `median peak ${ml.toFixed(1)} ft (${rng(pk(laters))}), after a median ${cd(laters)} days closed` : ""],
    ["closure", "Closures", n((e) => e.type === "closure"), "waves rebuild the berm and seal the mouth"],
    ["overtopping", "Overtopping", no, `big high tides washing over the closed berm, ${ns} of them in May through October`],
  ];
  app.innerHTML = `
  <section class="page-intro">
    <h1>How the slough opens and closes</h1>
    <figure class="pano-fig">
      <div class="pano-wrap">
        <img src="/devereux/media/panorama/slough-panorama-2048.webp" srcset="/devereux/media/panorama/slough-panorama-1200.webp 1200w, /devereux/media/panorama/slough-panorama-2048.webp 2048w" sizes="(max-width: 1200px) 100vw, 1104px" width="2048" height="634" alt="Panorama looking north from the dunes at Sands Beach: surf on the Pacific Ocean at left, the sand berm closing the mouth in the middle, Devereux Slough behind it at right, and the Santa Ynez Mountains beyond" />
        <span class="pano-tag" style="left: 13%; top: 62%" aria-hidden="true">Pacific Ocean</span>
        <span class="pano-tag" style="left: 44%; top: 73%" aria-hidden="true">Sand berm<span class="pano-x"> (mouth closed)</span></span>
        <span class="pano-tag" style="left: 72%; top: 79%" aria-hidden="true">Devereux Slough</span>
        <span class="pano-tag" style="left: 63%; top: 13%" aria-hidden="true">Santa Ynez Mountains</span>
      </div>
      <figcaption>Looking north from the dunes at Sands Beach on November 25, 2026, around a high El Ni&ntilde;o king tide, when waves can wash over the berm (see <a href="#overtopping">Overtopping, up close</a>). The berm holds the slough back from the surf. Photo: Garrett Craig</figcaption>
    </figure>
    <div class="prose">
      <p>Devereux Slough is a small coastal lagoon at Coal Oil Point that drains a watershed of 3.62 square miles (<a href="https://www.ncos.ccber.ucsb.edu/sites/default/files/docs/Final_Restoration_Plan_NCOS_2016_1221.pdf">CCBER</a>). For most of the year a sand berm, built by waves, cuts it off from the ocean. While the mouth is closed, the slough gains water from rain, runoff and the occasional high tide washing over the berm, and loses it slowly to evaporation and seepage.</p>
      <p>Once the mouth closes in spring, waves keep piling sand onto the berm through summer and fall, so by the first big winter storm it stands well above the water. That is why <strong>the season's first breach</strong> usually needs a full slough: since 2019 it has broken at a median ${mf?.toFixed(1)} ft. When water tops the berm it cuts a channel, and the slough drains to about 4 ft within hours and then rises and falls with the tide.</p>
      <p>Waves usually close the mouth again within days to weeks, but the new berm starts out low. <strong>Later breaches</strong> in the same season have come at a median ${ml?.toFixed(1)} ft, often after only a few weeks closed. A young berm can fail with a lot less water behind it, so the Breach Watch model counts how long the berm has been building since the last closure, and the Outlook's breach-level line starts low after each closure and rises over about two months.</p>
      <p><strong>Overtopping</strong> happens when the biggest high tides, with waves running up on top of them, wash over a closed berm and raise the slough by a few hundredths of a foot to about half a foot. It is mostly a winter event, but it shows up in summer when sea level runs high, as it did through 2026. The Breach Watch model doesn't use tides.</p>
    </div>
  </section>

  <section class="block" id="watershed">
    <h2>The watershed and the restored upper slough</h2>
    <div class="ws-split">
      <div id="ws-map-slot" class="ws-map"></div>
      <div class="ws-text">
        <p>Rain on the 3.62-square-mile Devereux Creek watershed, outlined in gold, drains down Devereux Creek and its branches (blue) into the slough. Much of it is neighborhoods and roads in western Goleta, so runoff reaches the slough within hours of heavy rain.</p>
        <p>The slough once reached much farther north. In the mid-1960s its upper half was filled with about 350,000 cubic yards of soil to build the Ocean Meadows Golf Course, taking out roughly half of the slough's estuarine habitat. The course flooded in winter storms.</p>
        <p>In 2013 the Trust for Public Land bought the 63-acre course with grant money and gave it to UC Santa Barbara. Starting in 2017, UCSB's Cheadle Center for Biodiversity and Ecological Restoration (CCBER) led the restoration: crews dug out nearly all of that fill, lowered the floodplain by almost two feet, and used the soil to build a mesa for native grassland on the site's southwest side. About 40 acres of coastal wetland came back, doubling the slough's wetland area, and trails opened to the public in October 2018. Today the 136-acre North Campus Open Space is managed by CCBER and joins the lower slough and Coal Oil Point Reserve.</p>
        <p class="note">Sources: <a href="https://www.fws.gov/story/2019-06/birdies-bird-habitat">U.S. Fish and Wildlife Service</a>, <a href="https://news.ucsb.edu/2017/017916/multi-benefit-project">UCSB News</a>, <a href="https://esassoc.com/projects/upper-devereux-slough-restoration/">ESA</a>, <a href="https://en.wikipedia.org/wiki/North_Campus_Open_Space">Wikipedia</a>; watershed area from <a href="https://www.ncos.ccber.ucsb.edu/sites/default/files/docs/Final_Restoration_Plan_NCOS_2016_1221.pdf">CCBER's 2016 NCOS restoration plan</a>. The map's outline and creeks are from USGS NHDPlus and are approximate.</p>
      </div>
    </div>
  </section>

  <section class="block" id="satellite">
    <h2>The cycle from space</h2>
    <div class="sat-split">
      ${framesHtml()}
      <ol class="stages">${FRAMES.map((f, k) => `<li><button type="button" data-frame="${k}" aria-pressed="${k === frameIdx}"><strong>${esc(f.label)}</strong> <span class="when">${esc(f.date)}</span><span class="txt">${esc(f.text)}</span></button></li>`).join("")}</ol>
    </div>
  </section>

  <section class="block" id="seasons">
    <h2>Every season since 2018</h2>
    <div class="ev-cards">${cards.map(([k, l, c, d]) => `<button type="button" class="ev-card ev-${k}" data-evf="${k}"><span class="ev-card-n">${c}</span><span class="ev-card-l">${esc(l)}</span><span class="ev-card-d">${esc(d)}</span></button>`).join("")}</div>
    ${timelineLegend()}
    <div class="table-scroll">${seasonTimeline(ev)}</div>
    <p class="note">Water years run October to September. Seasons start with 2018–19, when level logging began on October 1, 2018.${nu ? ` ${nu} events were found in the level record rather than CCBER's log, and each was reviewed against it.` : ""}</p>
  </section>

  <section class="block" id="tidal-days">
    <h2>Days open to the tide, by year</h2>
    ${mouthYearsHtml(ev)}
  </section>

  <section class="block" id="level-days">
    <h2>Days at each water level, by year</h2>
    ${levelDaysHtml()}
  </section>

  <section class="block" id="overtopping">
    <h2>Overtopping, up close</h2>
    ${overtopHtml()}
    ${OT_EVENT ? `<h3>Earlier overtopping in the record</h3>` : ""}
    ${legend([[css("--color-text"), "slough level", "line"], [OBS(), "tide, observed (NOAA Santa Barbara)", "line"], [PRED(), "tide, predicted", "dash"], [COLORS.ochre, "overtopping event", "vband", 0.3]])}
    <div class="ev-examples">${EVENTS.examples.map((x) => `
      <figure class="ev-example">
        ${exampleChart(x)}
        <figcaption><strong>${esc(x.title)}.</strong> ${esc(x.text)}</figcaption>
      </figure>`).join("")}</div>
    <p class="note">Hourly slough level and NOAA 9411340 tide, both in ft NAVD88 on the same axis, Pacific time. Tides and surge are shown for context; the breach model doesn't use them.</p>
  </section>

  <section class="block" id="events">
    <h2>All events</h2>
    <div class="controls" role="group" aria-label="Event filter">${Object.entries(EV_FILTERS).map(([k, l]) => `<button type="button" data-evf="${k}" aria-pressed="${k === evFilter}">${l}</button>`).join("")}</div>
    <div class="ev-table-wrap"><table class="days ev-table"><thead><tr><th>When</th><th>Event</th><th>Details</th><th>Note</th></tr></thead><tbody id="ev-rows"></tbody></table></div>
    <p><button type="button" class="ev-more" id="ev-more" data-evmore>Show all</button></p>
  </section>

  <section class="block" id="gallery">
    <h2>The November 15, 2025 breach</h2>
    <p class="intro">A 5-inch storm raised the slough from 5.9 to about 9.6 ft over two and a half days. Late on the afternoon of November 15 water began running over the berm and cut a channel, and by dark the slough was pouring into the ocean; the live sensor shows it dropping almost 5 ft in six hours. Photos and muted video from that afternoon and evening, in order.</p>
    <div class="gallery">${GALLERY.map((g, i) => `<button type="button" data-gallery="${i}" aria-label="${esc(g.alt)}"><span class="ph"><img src="${MEDIA}${g.thumb}" alt="" loading="lazy" decoding="async" />${g.video ? `<span class="play" aria-hidden="true"><svg viewBox="0 0 10 12"><path d="M0 0L10 6L0 12Z"/></svg></span>` : ""}</span>${esc(g.time)}${g.video ? `, video ${g.video}` : ""}</button>`).join("")}</div>
  </section>`;
  document.getElementById("ev-rows").innerHTML = eventRows();
  mountWatershedMap();
}
// the cards double as filters: jump to the table
document.addEventListener("click", (e) => {
  const c = e.target.closest(".ev-card");
  if (c) document.getElementById("events")?.scrollIntoView({ behavior: "smooth" });
});

let lastW = 0;
addEventListener("resize", () => {
  clearTimeout(window.__rz);
  window.__rz = setTimeout(() => { if (EVENTS && Math.abs(fullW() - lastW) > 40) { lastW = fullW(); render(); } }, 200);
});
// The static record (events.json, stage-history.json) ends at its last export. Openings and
// closings since then, and daily levels since then, come from the live status (the Outlook's
// own record: the live sensor and CCBER's mouth log), so a new breach shows here right away.
const liveP = fetch("/devereux/api/status", { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const pacificMinute = (ms) => new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Los_Angeles", hour12: false }).slice(0, 16).replace(" ", "T");
function liveMouthEvents(s, events) {
  const last = events.filter((e) => e.type === "breach" || e.type === "closure").at(-1);
  const hourly = s?.stage?.sensor_hourly || [];
  const out = [];
  for (const e of (s?.mouth?.recent_events || []).slice().reverse()) {
    if (!last || e.date <= last.start.slice(0, 10)) continue;
    const type = e.state === "open" ? "breach" : "closure";
    if ((out.at(-1)?.type ?? last.type) === type) continue;
    const t = e.time ? Date.parse(e.time) : null;
    const start = t != null ? pacificMinute(t) : `${e.date}T00:00`;
    // the breach peak: the highest hourly level in the 12 hours up to the breach time
    const near = t == null ? [] : hourly.filter((h) => h.t >= t - 12 * 3600000 && h.t <= t + 3600000).map((h) => h.ft);
    const peak = near.length ? Math.max(...near) : null;
    const sensor = e.source === "live water-level sensor";
    out.push({ type, start, end: start, peak_level_ft: type === "breach" ? peak : null, logged: !sensor, provisional: sensor, live: true, summer: false,
      note: type === "breach" ? `${sensor ? "Found by the live water-level sensor" : "Logged breach"}${peak != null ? `; peak ${peak.toFixed(2)} ft` : ""}` : sensor ? "Mouth closed (live water-level sensor)" : "Mouth closed (CCBER log)" });
  }
  return out;
}
const otP = fetch("/devereux/overtopping-2026-11-25.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
const stageP = fetch("/devereux/stage-history.json").then((r) => (r.ok ? r.json() : null))
  .then((s) => (s?.stage ? { ...s, stage: stageRowsToShown(s.stage) } : s)).catch(() => null);
fetch("/devereux/events.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(async (j) => {
  eventsToShown(j);
  STAGE = await stageP;
  const live = await liveP;
  // daily levels after the static record (already on the shown datum, like stageRowsToShown's)
  if (STAGE?.stage?.length && live?.stage?.sensor_daily) {
    const end = STAGE.stage.at(-1)[0];
    for (const r of live.stage.sensor_daily) if (r.date > end) STAGE.stage.push([r.date, r.ft, r.ft, "L"]);
  }
  OT_EVENT = await otP;
  if (OT_EVENT) { // slough level in column 1; tides stay as NOAA reports them
    OT_EVENT.hourly = OT_EVENT.hourly.map(([t, lv, ...rest]) => [t, lv == null ? lv : lv + SHOW_FT, ...rest]);
    if (OT_EVENT.event?.peak_level_ft != null) OT_EVENT.event.peak_level_ft += SHOW_FT;
  }
  if (OT_EVENT?.event && !j.events.some((e) => e.type === "overtopping" && e.start.slice(0, 10) === OT_EVENT.event.start.slice(0, 10))) {
    j.events.push(OT_EVENT.event); j.events.sort((a, b) => a.start.localeCompare(b.start));
  }
  if (live) { j.events.push(...liveMouthEvents(live, j.events)); j.events.sort((a, b) => a.start.localeCompare(b.start)); }
  EVENTS = j; classify(EVENTS.events);
  // level logging starts Oct 1, 2018 (water year 2019): earlier seasons have no measured
  // levels, so they're left out (classify ran on the full log so berm ages stay right)
  EVENTS.events = EVENTS.events.filter((e) => e.start >= LOGGED_FROM); lastW = fullW(); render(); initGallery();
  new MutationObserver(() => render()).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}).catch((e) => { app.innerHTML = `<div class="loading">Couldn't load the event record (${esc(e.message)}).</div>`; });

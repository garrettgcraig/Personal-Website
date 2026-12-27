#!/usr/bin/env python3
"""
build_trail_log.py — Static site generator for the "Trail Log" section.

Reads Markdown trail-log entries (with YAML frontmatter + custom directives),
converts each into a static HTML page at the repo root, and regenerates the
JSON manifest the index page reads.

DEPENDENCIES:
    pip install markdown pyyaml

USAGE (run from anywhere; paths resolve relative to the repo root):
    python scripts/build_trail_log.py

INPUTS:
    trail-log/entries/*.md   (files starting with "_" are ignored, e.g. _template.md)

OUTPUTS:
    trail-<slug>.html        (one per entry, at repo root)
    data/trail-log.json      (manifest, sorted newest date first)
    data/trail-routes.json   (simplified routes for the map on trail-log.html)
    trail-log.html           (only the cards, filters and latest-trip link)

CUSTOM DIRECTIVE SYNTAX (see trail-log/entries/_template.md for examples):
    Block-level (each on its own line, blank line before & after):
        [[map:trail-log/gpx/day1.gpx]]
        [[photo:path/img.jpg|Optional caption]]
        [[gallery:a.jpg|b.jpg|c.jpg]]
        [[photos:a.jpg|Caption|1024x683||b.jpg|Caption|683x1024]]
    Inline (may appear mid-sentence):
        [[inat:123456|Pacific Chorus Frog]]

LEAFLET CHOICE (documented per contract):
    We ALWAYS emit trail-map.js on every generated entry page (harmless if the
    entry has no maps). We only emit the Leaflet CSS/JS (leaflet.css,
    leaflet.js, leaflet-gpx) when the entry actually contains a [[map:...]]
    directive, to keep map-free entries lean.
"""

import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from seo_meta import ORIGIN, DEFAULT_IMAGE, seo_block  # noqa: E402
import analytics  # noqa: E402
import site_chrome  # noqa: E402
import gear  # noqa: E402
import trail_nav  # noqa: E402
from datetime import date, datetime

try:
    import markdown
    import yaml
except ImportError as exc:  # pragma: no cover - guidance for the user
    sys.stderr.write(
        "Missing dependency: %s\nInstall with: pip install markdown pyyaml\n" % exc
    )
    sys.exit(1)


# --------------------------------------------------------------------------
# Path setup — resolve everything relative to the repo root (parent of scripts/)
# so the script works regardless of the current working directory.
# --------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
ENTRIES_DIR = os.path.join(REPO_ROOT, "trail-log", "entries")
DATA_DIR = os.path.join(REPO_ROOT, "data")
MANIFEST_PATH = os.path.join(DATA_DIR, "trail-log.json")
ROUTES_PATH = os.path.join(DATA_DIR, "trail-routes.json")
INDEX_PATH = os.path.join(REPO_ROOT, "trail-log.html")


# --------------------------------------------------------------------------
# Shared markup copied VERBATIM from research.html (per the shared contract).
# --------------------------------------------------------------------------

# Dark-mode toggle button (inline SVGs copied exactly from research.html).
DARK_MODE_TOGGLE = '''\t\t<!-- Dark mode toggle -->
\t\t<button id="dark-mode-toggle" aria-label="Switch to dark mode">
\t\t\t<span class="dm-toggle-moon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z"/></svg></span>
\t\t\t<span class="dm-toggle-sun"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.25a.75.75 0 01.75.75v2.25a.75.75 0 01-1.5 0V3a.75.75 0 01.75-.75zM7.5 12a4.5 4.5 0 119 0 4.5 4.5 0 01-9 0zM18.894 6.166a.75.75 0 00-1.06-1.06l-1.591 1.59a.75.75 0 101.06 1.061l1.591-1.59zM21.75 12a.75.75 0 01-.75.75h-2.25a.75.75 0 010-1.5H21a.75.75 0 01.75.75zM17.834 18.894a.75.75 0 001.06-1.06l-1.59-1.591a.75.75 0 10-1.061 1.06l1.59 1.591zM12 18a.75.75 0 01.75.75V21a.75.75 0 01-1.5 0v-2.25A.75.75 0 0112 18zM7.758 17.303a.75.75 0 00-1.061-1.06l-1.591 1.59a.75.75 0 001.06 1.061l1.591-1.59zM6 12a.75.75 0 01-.75.75H3a.75.75 0 010-1.5h2.25A.75.75 0 016 12zM6.697 7.757a.75.75 0 001.06-1.06l-1.59-1.591a.75.75 0 00-1.061 1.06l1.59 1.591z"/></svg></span>
\t\t</button>'''

# Shared footer block (exact text from the contract).
FOOTER = '''\t\t\t<footer class="wrapper style1 align-center">
\t\t\t\t<div class="inner">
\t\t\t\t\t<ul class="icons">
\t\t\t\t\t\t<li><a href="https://www.instagram.com/gorths.gorp/" class="icon brands style2 fa-instagram"><span class="label">Instagram</span></a></li>
\t\t\t\t\t\t<li><a href="https://www.linkedin.com/in/garrettgcraig/" class="icon brands style2 fa-linkedin-in"><span class="label">LinkedIn</span></a></li>
\t\t\t\t\t\t<li><a href="https://github.com/garrettgcraig" class="icon brands style2 fa-github"><span class="label">GitHub</span></a></li>
\t\t\t\t\t\t<li><a href="mailto:garrettgcraig@gmail.com" class="icon style2 fa-envelope"><span class="label">Email</span></a></li>
\t\t\t\t\t</ul>
\t\t\t\t\t<p>&copy; Garrett Craig. All rights reserved.</p>
\t\t\t\t</div>
\t\t\t</footer>'''

# Standard script block (order copied from research.html).
SCRIPT_BLOCK = '''\t\t\t<script src="assets/js/jquery.min.js"></script>
\t\t\t<script src="assets/js/jquery.scrollex.min.js"></script>
\t\t\t<script src="assets/js/jquery.scrolly.min.js"></script>
\t\t\t<script src="assets/js/browser.min.js"></script>
\t\t\t<script src="assets/js/breakpoints.min.js"></script>
\t\t\t<script src="assets/js/util.js"></script>'''

# Bump to cache-bust the locally-served assets we edit (trail-map.js / trail-log.css).
ASSET_VERSION = "20"

# Leaflet head <link>s — only emitted when the entry has a map.
# Includes Leaflet core + markercluster (used to spiderfy overlapping iNat pins).
LEAFLET_CSS = (
    '\t\t<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />\n'
    '\t\t<link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css" />\n'
    '\t\t<link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.Default.css" />'
)

# Leaflet JS — emitted right before main.js. The leaflet-gpx CDN URL used:
LEAFLET_JS = '''\t\t\t<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
\t\t\t<script src="https://cdn.jsdelivr.net/npm/leaflet-gpx@1.7.0/gpx.min.js"></script>
\t\t\t<script src="https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js"></script>
\t\t\t<script src="assets/js/trail-map.js?v=%s"></script>''' % ASSET_VERSION

# trail-map.js only (always included on entry pages).
TRAIL_MAP_JS = '\t\t\t<script src="assets/js/trail-map.js?v=%s"></script>' % ASSET_VERSION


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

def html_escape(text):
    """Escape a string for safe use inside an HTML attribute or text node."""
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def slugify(name):
    """Derive a URL slug from a markdown filename.

    Strips a leading ISO-ish date prefix (e.g. "2025-08-" or "2025-08-15-"),
    lowercases, and hyphenates non-alphanumeric runs.
    """
    base = os.path.splitext(os.path.basename(name))[0]
    # Strip a leading date prefix like 2025-08-15- or 2025-08-
    base = re.sub(r"^\d{4}-\d{2}(?:-\d{2})?-", "", base)
    base = base.lower()
    base = re.sub(r"[^a-z0-9]+", "-", base)
    return base.strip("-")


def format_date(value):
    """Format a date (string or date object) human-readably, e.g. 'August 15, 2025'."""
    if isinstance(value, (datetime, date)):
        dt = value
    else:
        dt = datetime.strptime(str(value).strip(), "%Y-%m-%d").date()
    # %-d is platform-specific; strip leading zero manually for portability.
    return "%s %d, %d" % (dt.strftime("%B"), dt.day, dt.year)


def iso_date(value):
    """Return an ISO 'YYYY-MM-DD' string from a date object or string."""
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m-%d")
    return str(value).strip()


def parse_frontmatter(raw):
    """Split a markdown file into (frontmatter dict, body string).

    Frontmatter is a YAML block delimited by '---' lines at the very top.
    """
    if not raw.startswith("---"):
        raise ValueError("Entry is missing the leading '---' frontmatter block.")
    # Match the first frontmatter block: ---\n ... \n---\n
    match = re.match(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", raw, re.DOTALL)
    if not match:
        raise ValueError("Could not parse frontmatter (no closing '---').")
    meta = yaml.safe_load(match.group(1)) or {}
    body = match.group(2)
    return meta, body


# --------------------------------------------------------------------------
# Custom directive preprocessing.
#
# We convert directives to raw HTML BEFORE handing the body to the markdown
# library. Block directives are surrounded by blank lines so the markdown
# package treats them as block-level raw HTML and leaves them untouched.
# The inline [[inat:...]] directive is converted to an inline <a>.
# --------------------------------------------------------------------------

# Block directives must be on their own line. re.MULTILINE so ^...$ work per line.
MAP_RE = re.compile(r"^[ \t]*\[\[map:([^\]]+)\]\][ \t]*$", re.MULTILINE)
PHOTO_RE = re.compile(r"^[ \t]*\[\[photo:([^\]]+)\]\][ \t]*$", re.MULTILINE)
GALLERY_RE = re.compile(r"^[ \t]*\[\[gallery:([^\]]+)\]\][ \t]*$", re.MULTILINE)
PHOTOS_RE = re.compile(r"^[ \t]*\[\[photos:([^\]]+)\]\][ \t]*$", re.MULTILINE)
# Inline directive can appear anywhere.
OBSERVATIONS_RE = re.compile(r"^[ \t]*\[\[observations:([^\]]+)\]\][ \t]*$", re.MULTILINE)
DAYMAP_RE = re.compile(r"^[ \t]*\[\[daymap:([^\]]+)\]\][ \t]*$", re.MULTILINE)
INAT_RE = re.compile(r"\[\[inat:(\d+)\|([^\]]+)\]\]")


def _map_sub(match):
    # Body may be "gpx" or "gpx|inat:data/file.json" (optional iNat overlay).
    raw = match.group(1).strip()
    inat = ""
    if "|inat:" in raw:
        gpx_part, inat_part = raw.split("|inat:", 1)
        gpx = gpx_part.strip()
        inat = inat_part.strip()
    else:
        gpx = raw
    attrs = 'data-gpx="%s"' % html_escape(gpx)
    if inat:
        attrs += ' data-inat="%s"' % html_escape(inat)
    # Blank lines around the block ensure markdown treats it as raw HTML.
    return '\n<div class="trail-map" %s></div>\n' % attrs


def _photo_sub(match):
    parts = match.group(1).split("|", 1)
    src = parts[0].strip()
    caption = parts[1].strip() if len(parts) > 1 else ""
    if caption:
        return (
            '\n<figure class="trail-photo">'
            '<img src="%s" alt="%s" loading="lazy" />'
            "<figcaption>%s</figcaption></figure>\n"
            % (html_escape(src), html_escape(caption), html_escape(caption))
        )
    # No caption: empty alt, no <figcaption>.
    return (
        '\n<figure class="trail-photo">'
        '<img src="%s" alt="" loading="lazy" /></figure>\n' % html_escape(src)
    )


def _gallery_sub(match):
    srcs = [s.strip() for s in match.group(1).split("|") if s.strip()]
    imgs = "".join(
        '<img src="%s" loading="lazy" />' % html_escape(s) for s in srcs
    )
    return '\n<div class="trail-gallery">%s</div>\n' % imgs


def _photos_sub(match):
    """A justified row of captioned photos. Each figure's flex-grow is its
    aspect ratio, so every photo in the row renders uncropped at one height."""
    figures = ""
    total = 0
    for raw in match.group(1).split("||"):
        try:
            src, caption, size = (part.strip() for part in raw.split("|"))
            width, height = (int(n) for n in size.split("x"))
        except ValueError:
            raise ValueError("[[photos:]] items need src|caption|WIDTHxHEIGHT, got %r" % raw)
        total += width / height
        figures += (
            '<figure style="--ratio:%.3f"><img src="%s" alt="%s" width="%d" height="%d" loading="lazy" />'
            "<figcaption>%s</figcaption></figure>"
            % (width / height, html_escape(src), html_escape(caption), width, height, html_escape(caption))
        )
    return '\n<div class="trail-photo-row" style="--ratios:%.3f">%s</div>\n' % (total, figures)


def _inat_sub(match):
    obs_id = match.group(1).strip()
    label = match.group(2).strip()
    return (
        '<a href="https://www.inaturalist.org/observations/%s" '
        'target="_blank" rel="noopener">%s</a>'
        % (html_escape(obs_id), html_escape(label))
    )


def _daymap_sub(match):
    parts = match.group(1).split("|")
    attrs = 'data-route="%s"' % html_escape(parts[0].strip())
    for part in parts[1:]:
        key, _, value = part.partition(":")
        if key.strip() in ("inat", "day"):
            attrs += ' data-%s="%s"' % (key.strip(), html_escape(value.strip()))
    return '\n<div class="trail-map trail-day-map" %s aria-label="Daily trail route map"></div>\n' % attrs


def preprocess_directives(body):
    """Convert all custom directives to raw HTML. Returns (body, has_map)."""
    has_map = bool(MAP_RE.search(body) or OBSERVATIONS_RE.search(body) or DAYMAP_RE.search(body))
    body = OBSERVATIONS_RE.sub(lambda m: '\n<div class="trail-map trail-observation-map" data-inat="%s" aria-label="Daily iNaturalist observation map"></div>\n' % html_escape(m.group(1).strip()), body)
    body = DAYMAP_RE.sub(_daymap_sub, body)
    body = MAP_RE.sub(_map_sub, body)
    body = PHOTO_RE.sub(_photo_sub, body)
    body = GALLERY_RE.sub(_gallery_sub, body)
    body = PHOTOS_RE.sub(_photos_sub, body)
    body = INAT_RE.sub(_inat_sub, body)
    return body, has_map


# --------------------------------------------------------------------------
# Page assembly
# --------------------------------------------------------------------------

def build_page(meta, body_html, has_map, markdown_url="", page_name="",
               meta_line=None, extra_head=None, back=("trail-log.html", "Back to Trail Log"),
               trip_bar="", trip_links=""):
    """Assemble the full HTML document string for an entry (or a gear page,
    which passes its own meta_line, JSON-LD and back link). Trip pages pass
    trip_bar and trip_links, which take the place of the back link."""
    title = html_escape(meta["title"])
    if meta_line is None:
        meta_line = "%s &middot; %s" % (
            html_escape(format_date(meta["date"])),
            html_escape(meta["location"]),
        )

    cover = meta.get("cover", "")
    page_url = ORIGIN + "/" + page_name[:-5] if page_name else ORIGIN + "/trail-log"
    image_url = gear.absolute_url(cover, ORIGIN) if cover else DEFAULT_IMAGE
    if extra_head is None:
        extra_head = gear.json_ld(gear.blog_posting_ld(meta, page_url, image_url))
    seo_tags = seo_block(
        "%s - Trail Log" % meta["title"],
        meta["summary"],
        page_url,
        image_url,
    ).replace("%", "%%")

    # Conditionally include the Leaflet stylesheet in <head>.
    leaflet_css_line = ("\n" + LEAFLET_CSS) if has_map else ""

    head = (
        "<!DOCTYPE HTML>\n"
        '<html class="trail-log-page">\n'
        "\t<head>\n"
        "\t\t<title>%s - Trail Log - Garrett G. Craig</title>\n"
        '\t\t<meta charset="utf-8" />\n'
        '\t\t<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no" />\n'
        + seo_tags + "\n"
        '\t\t<link rel="stylesheet" href="assets/css/main.css" />\n'
        '\t\t<link rel="stylesheet" href="assets/css/darkmode.css" />\n'
        '\t\t<link rel="stylesheet" href="assets/css/trail-log.css?v=' + ASSET_VERSION + '" />%s\n'
        '\t\t<link rel="icon" type="image/svg+xml" href="favicon.svg" />\n'
        '\t\t<noscript><link rel="stylesheet" href="assets/css/noscript.css" /></noscript>\n'
        '\t\t<script src="assets/js/darkmode.js"></script>\n'
        "\t</head>\n"
    ) % (title, leaflet_css_line)

    if extra_head:
        head = head.replace("\t</head>", extra_head + "\t</head>")
    if markdown_url:
        head = head.replace("\t</head>", '\t\t<link rel="alternate" type="text/markdown" href="%s" />\n\t</head>' % html_escape(markdown_url))

    # Scripts: standard block, then (if map) leaflet+gpx+trail-map, else
    # just trail-map.js, then main.js last.
    if has_map:
        scripts = SCRIPT_BLOCK + "\n" + LEAFLET_JS + "\n" + '\t\t\t<script src="assets/js/main.js"></script>'
    else:
        scripts = SCRIPT_BLOCK + "\n" + TRAIL_MAP_JS + "\n" + '\t\t\t<script src="assets/js/main.js"></script>'

    page = (
        head
        + '\t<body class="is-preload">\n\n'
        + DARK_MODE_TOGGLE
        + "\n\n"
        + '\t\t<div id="wrapper" class="divided">\n\n'
        + '\t\t\t<section class="wrapper style1">\n'
        + '\t\t\t\t<div class="inner">\n'
        + '\t\t\t\t\t<header class="trail-entry-header">\n'
        + "\t\t\t\t\t\t<h1>%s</h1>\n" % title
        + '\t\t\t\t\t\t<p class="trail-meta">%s</p>\n' % meta_line
        + "\t\t\t\t\t</header>\n"
        + '\t\t\t\t\t<article class="trail-entry">\n'
        + body_html
        + "\n\t\t\t\t\t</article>\n"
        + (trip_links or (
            '\t\t\t\t\t<ul class="actions" style="margin-top:3rem;">\n'
            '\t\t\t\t\t\t<li><a href="%s" class="button">&larr; %s</a></li>\n'
            "\t\t\t\t\t</ul>\n" % back))
        + "\t\t\t\t</div>\n"
        + "\t\t\t</section>\n\n"
        + FOOTER
        + "\n\n"
        + "\t\t</div>\n\n"
        + scripts
        + "\n\n"
        + "\t</body>\n"
        + "</html>\n"
    )
    page = site_chrome.replace_or_insert(
        page, site_chrome.CSS_START, site_chrome.CSS_END, site_chrome.css_links(),
        r'((?:[^\n]*<link rel="stylesheet" href="assets/css/(?:main|darkmode|trail-log)\.css[^"]*" />\n)+)')
    page = site_chrome.replace_or_insert(
        page, site_chrome.NAV_START, site_chrome.NAV_END, site_chrome.nav_html("trail-log.html"),
        r'(<body[^>]*>\n)')
    # After site.css, whose link and button colors it overrides.
    page = page.replace(site_chrome.CSS_END, site_chrome.CSS_END + '\n\t\t<link rel="stylesheet" href="assets/css/trail-nav.css?v=%s" />' % ASSET_VERSION, 1)
    if trip_bar:
        page = page.replace(site_chrome.NAV_END + "\n", site_chrome.NAV_END + "\n" + trip_bar, 1)
        page = page.replace('\t\t\t<script src="assets/js/main.js">', '\t\t\t<script src="assets/js/trip-bar.js?v=%s"></script>\n\t\t\t<script src="assets/js/main.js">' % ASSET_VERSION, 1)
    return analytics.add_tag(page)


# --------------------------------------------------------------------------
# Gear pages: gear.html (index), gear-<id>.html, disclosure.html
# --------------------------------------------------------------------------

GEAR_SUMMARY = (
    "The backpacking gear I carry, with weights, the trips each piece went on, "
    "and what worked and what didn't."
)


def write_page(name, page):
    with open(os.path.join(REPO_ROOT, name), "w", encoding="utf-8") as out:
        out.write(page)
    print("  built %-45s -> %s" % ("(gear)", name))


def build_gear_pages(catalog, gear_entries):
    """Write the disclosure page always; the gear index and item pages only
    when the catalog has items. Stale gear-*.html files are removed."""
    meta = {"title": "Affiliate disclosure", "summary": "How affiliate links work on garrettgcraig.com.", "date": date.today()}
    write_page("disclosure.html", build_page(
        meta, gear.DISCLOSURE_BODY, False, page_name="disclosure.html",
        meta_line="Last updated December 26, 2026", extra_head="",
        back=("gear.html" if catalog else "trail-log.html", "Back to Gear" if catalog else "Back to Trail Log")))

    wanted = {"gear-%s.html" % gid for gid, item in catalog.items() if item.get("page")}
    for stale in os.listdir(REPO_ROOT):
        if re.fullmatch(r"gear-[a-z0-9-]+\.html", stale) and stale not in wanted:
            os.remove(os.path.join(REPO_ROOT, stale))
    if not catalog:
        if os.path.exists(os.path.join(REPO_ROOT, "gear.html")):
            os.remove(os.path.join(REPO_ROOT, "gear.html"))
        return

    trips = gear.trips_by_gear(gear_entries)
    tabs = (
        '<ul class="dh-tabs gear-tabs">'
        '<li><a href="trail-log.html">Trips</a></li>'
        '<li><a href="day-hikes.html">Day hikes</a></li>'
        '<li><a href="gear.html" aria-current="page">Gear</a></li></ul>\n'
    )
    body = gear.gear_index_body(catalog, trips)
    if gear.needs_disclosure(body):
        body = gear.disclosure_line(body) + "\n" + body
    body = tabs + body
    index_meta = {"title": "Gear", "summary": GEAR_SUMMARY, "date": date.today()}
    write_page("gear.html", build_page(
        index_meta, body, False, page_name="gear.html",
        meta_line="What I carry, and the trips it went on",
        extra_head=gear.json_ld(gear.item_list_ld(catalog, ORIGIN))))

    for gid, item in catalog.items():
        if not item.get("page"):
            continue
        name = gear.page_name(item)
        body = gear.gear_page_body(item, trips.get(gid, []), format_date, catalog)
        if gear.needs_disclosure(body):
            body = gear.disclosure_line(body) + "\n" + body
        item_meta = {
            "title": item.get("page_title") or "%s review" % gear.full_name(item),
            "summary": gear.plain(item.get("description") or item["verdict"]),
            "cover": item.get("photo", ""),
            "date": date.today(),
        }
        category = gear.CATEGORY_LABELS[item["category"]]
        count = len(trips.get(gid, []))
        line = " &middot; ".join(["%s" % category, "carried on %d trip%s" % (count, "" if count == 1 else "s")] + gear.meta_bits(item))
        write_page(name, build_page(
            item_meta, body, False, page_name=name, meta_line=line,
            extra_head=gear.json_ld(gear.product_ld(item, ORIGIN + "/" + name[:-5], ORIGIN)),
            back=("gear.html", "Back to Gear")))


# --------------------------------------------------------------------------
# Main build
# --------------------------------------------------------------------------

def build():
    if not os.path.isdir(ENTRIES_DIR):
        sys.stderr.write("Entries directory not found: %s\n" % ENTRIES_DIR)
        sys.exit(1)

    md = markdown.Markdown(extensions=["extra", "sane_lists"])
    catalog = gear.load_catalog()

    entries = []
    gear_entries = []
    pages = {}
    lines_by_slug = {}
    files = sorted(
        f
        for f in os.listdir(ENTRIES_DIR)
        if f.endswith(".md") and not f.startswith("_")
    )

    for fname in files:
        path = os.path.join(ENTRIES_DIR, fname)
        with open(path, "r", encoding="utf-8") as fh:
            raw = fh.read()

        try:
            meta, body = parse_frontmatter(raw)
        except ValueError as exc:
            sys.stderr.write("Skipping %s: %s\n" % (fname, exc))
            continue

        # Required frontmatter keys.
        for key in ("title", "date", "location", "summary"):
            if key not in meta:
                sys.stderr.write(
                    "Skipping %s: missing required frontmatter '%s'\n" % (fname, key)
                )
                meta = None
                break
        if meta is None:
            continue

        slug = slugify(fname)
        carried = gear.entry_gear(meta, catalog, fname)
        gear_entries.append((meta, slug, carried))
        lines_by_slug[slug] = trail_nav.read_lines(body, REPO_ROOT)
        days, miles = trail_nav.trip_stats(meta, body, lines_by_slug[slug])
        body = gear.inline_sub(body, catalog, fname)
        body, has_map = preprocess_directives(body)

        md.reset()
        body_html = gear.mark_affiliate_links(md.convert(body)) + gear.pack_list(carried)
        body_html, day_list = trail_nav.add_day_ids(body_html)
        if gear.needs_disclosure(body_html):
            body_html = gear.disclosure_line(body_html) + "\n" + body_html

        out_name = "trail-%s.html" % slug
        # Written after the sort below, once each trip's neighbors are known.
        pages[slug] = (meta, body_html, has_map, "trail-%s.md" % slug, out_name,
                       trail_nav.day_bar(day_list, bool(carried)))
        entries.append(
            {
                "slug": slug,
                "title": meta["title"],
                "date": iso_date(meta["date"]),
                "location": meta["location"],
                "summary": meta["summary"],
                "cover": meta.get("cover", ""),
                "tags": meta.get("tags", []) or [],
                "url": out_name,
                "region": meta.get("region", ""),
                "days": days,
                "miles": miles,
            }
        )

    # Sort newest date first.
    entries.sort(key=lambda e: e["date"], reverse=True)

    for i, entry in enumerate(entries):
        *page_args, trip_bar = pages[entry["slug"]]
        links = trail_nav.trip_links(
            entries[i - 1] if i else None,
            entries[i + 1] if i + 1 < len(entries) else None)
        with open(os.path.join(REPO_ROOT, entry["url"]), "w", encoding="utf-8") as out:
            out.write(build_page(*page_args, trip_bar=trip_bar, trip_links=links))
        print("  built %-45s -> %s" % (entry["slug"], entry["url"]))

    build_gear_pages(catalog, gear_entries)

    os.makedirs(DATA_DIR, exist_ok=True)
    with open(MANIFEST_PATH, "w", encoding="utf-8") as fh:
        json.dump({"entries": entries}, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    with open(ROUTES_PATH, "w", encoding="utf-8") as fh:
        fh.write(trail_nav.route_data(entries, lines_by_slug))
    with open(INDEX_PATH, encoding="utf-8") as fh:
        index = fh.read()
    with open(INDEX_PATH, "w", encoding="utf-8") as fh:
        fh.write(trail_nav.fill_index(index, entries))

    print(
        "\nTrail Log build complete: %d entr%s -> %s"
        % (len(entries), "y" if len(entries) == 1 else "ies",
           os.path.relpath(MANIFEST_PATH, REPO_ROOT))
    )

    # Keep crawler discovery and readable journals in sync when entries change.
    from build_search_discovery import build as build_search_files
    build_search_files()


if __name__ == "__main__":
    build()

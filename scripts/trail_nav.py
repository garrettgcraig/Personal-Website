"""Navigation for the Trail Log: the photo cards, region filters and map data
on trail-log.html, plus the day bar and next/previous links on trip pages.
build_trail_log.py calls this; it isn't run on its own.
"""
import html
import json
import math
import os
import re
from datetime import date, datetime

DAY_HEADING_RE = re.compile(r'<h2>(Day (\d+)\b.*?)</h2>', re.S)
SUMMARY_MILES_RE = re.compile(r'about (\d+(?:\.\d+)?) miles')
DAY_MILES_RE = re.compile(r'^\*\*Approx\. distance:\*\* about (\d+(?:\.\d+)?) miles', re.M)
GPX_DIRECTIVE_RE = re.compile(r'^\[\[map:([^\]|]+)', re.M)
DAYMAP_DIRECTIVE_RE = re.compile(r'^\[\[daymap:([^\]|]+)', re.M)
MONTHS = '(?:January|February|March|April|May|June|July|August|September|October|November|December)'
TITLE_DATE_RE = re.compile(r' — %s(?:–%s)? \d{4}$' % (MONTHS, MONTHS))
# A whole-trail line, drawn once for the trip instead of day by day.
WHOLE_TRAIL_RE = re.compile(r'^\[\[daymap:([^\]|]+)[^\]]*\|day:all\b', re.M)
SIMPLIFY_DEGREES = 0.0012  # about 130 m: plenty for the overview map


def esc(value):
    return html.escape(str(value), quote=True)


def region_id(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def short_title(title):
    """The cards print the month separately, so drop it from the title."""
    return TITLE_DATE_RE.sub('', title)


def month_year(value):
    if not isinstance(value, (date, datetime)):
        value = datetime.strptime(str(value).strip(), '%Y-%m-%d')
    return value.strftime('%B %Y')


def plural(count, noun):
    return '%s %s%s' % (count, noun, '' if count == 1 else 's')


# ── Routes and stats ─────────────────────────────────────────────

def simplify(points, tolerance=SIMPLIFY_DEGREES):
    """Douglas-Peucker on (lat, lng) pairs."""
    if len(points) < 3:
        return points
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (ay, ax), (by, bx) = points[first], points[last]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        worst, where = 0, None
        for i in range(first + 1, last):
            py, px = points[i]
            t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / length)) if length else 0
            distance = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if distance > worst:
                worst, where = distance, i
        if worst > tolerance:
            keep.add(where)
            stack += [(first, where), (where, last)]
    return [points[i] for i in sorted(keep)]


def miles_along(line):
    total = 0
    for (lat1, lng1), (lat2, lng2) in zip(line, line[1:]):
        p = math.pi / 180
        h = (math.sin((lat2 - lat1) * p / 2) ** 2
             + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lng2 - lng1) * p / 2) ** 2)
        total += 7917.5 * math.asin(math.sqrt(h))
    return total


def read_lines(body, root):
    """Every recorded line an entry's maps draw, as lists of (lat, lng)."""
    lines = []
    # A whole-trail line already covers the partial daily recordings.
    whole = WHOLE_TRAIL_RE.findall(body)
    for path in [] if whole else GPX_DIRECTIVE_RE.findall(body):
        with open(os.path.join(root, path.strip()), encoding='utf-8') as fh:
            text = fh.read()
        for segment in re.findall(r'<trkseg>(.*?)</trkseg>', text, re.S):
            points = []
            for tag in re.findall(r'<trkpt\b[^>]*>', segment):
                points.append((float(re.search(r'\blat="([^"]+)"', tag)[1]),
                               float(re.search(r'\blon="([^"]+)"', tag)[1])))
            lines.append(points)
    for path in sorted(set(whole or DAYMAP_DIRECTIVE_RE.findall(body))):
        with open(os.path.join(root, path.strip()), encoding='utf-8') as fh:
            for feature in json.load(fh)['features']:
                lines.append([(c[1], c[0]) for c in feature['geometry']['coordinates']])
    return [line for line in lines if len(line) > 1]


def trip_stats(meta, body, lines):
    """(days, miles). Miles come from the summary, then the day notes, then the tracks."""
    days = len(re.findall(r'^## Day \d+\b', body, re.M))
    stated = SUMMARY_MILES_RE.search(meta['summary'])
    daily = [float(m) for m in DAY_MILES_RE.findall(body)]
    if stated:
        miles = float(stated[1])
    elif daily:
        miles = sum(daily)
    elif WHOLE_TRAIL_RE.search(body):
        miles = 0  # A mapped trail, not a record of the miles walked: show none.
    else:
        # One chain, so a gap where recording stopped still counts.
        miles = miles_along([point for line in lines for point in line])
    return days, int(miles + 0.5)


def route_data(entries, lines_by_slug):
    """data/trail-routes.json: simplified lines for the overview map."""
    routes = {}
    for entry in entries:
        lines = [simplify(line) for line in lines_by_slug[entry['slug']]]
        if lines:
            routes[entry['slug']] = [[[round(lat, 4), round(lng, 4)] for lat, lng in line] for line in lines]
    return json.dumps(routes, separators=(',', ':')).replace('],"', '],\n"') + '\n'


# ── trail-log.html ───────────────────────────────────────────────

def stats_text(entry):
    bits = []
    if entry['days']:
        bits.append(plural(entry['days'], 'day'))
    if entry['miles']:
        bits.append(plural(entry['miles'], 'mile'))
    state = re.search(r', ([A-Z]{2})$', entry['location'])
    if state:
        bits.append(state[1])
    return ' · '.join(bits)


def card_html(entry):
    return (
        '<li class="trip-card" data-trip="%(slug)s" data-region="%(region)s">'
        '<a href="%(url)s">'
        '<img src="%(cover)s" alt="" loading="lazy" />'
        '<span class="trip-card-text">'
        '<span class="trip-card-date">%(when)s</span>'
        '<strong class="trip-card-title">%(title)s</strong>'
        '<span class="trip-card-meta">%(stats)s</span>'
        '</span></a></li>'
    ) % {
        'slug': esc(entry['slug']),
        'region': esc(region_id(entry['region'])),
        'url': esc(entry['url']),
        'cover': esc(entry['cover']),
        'when': esc(month_year(entry['date'])),
        'title': esc(short_title(entry['title'])),
        'stats': esc(stats_text(entry)),
    }


def filters_html(entries):
    counts = {}
    for entry in entries:  # newest first, so the most recent region leads
        if entry['region']:
            counts[entry['region']] = counts.get(entry['region'], 0) + 1
    buttons = ['<li><button type="button" data-region="" aria-pressed="true">All <span>%d</span></button></li>' % len(entries)]
    for name, count in counts.items():
        buttons.append('<li><button type="button" data-region="%s" aria-pressed="false">%s <span>%d</span></button></li>'
                       % (esc(region_id(name)), esc(name), count))
    return '\n'.join(buttons)


def latest_html(entry):
    return ('<a class="trail-hero-latest" href="%s"><span>Latest trip</span> %s &rarr;</a>'
            % (esc(entry['url']), esc(short_title(entry['title']))))


def fill_block(text, name, content):
    pattern = r'(<!-- %s -->).*?(<!-- /%s -->)' % (name, name)
    text, count = re.subn(pattern, lambda m: m[1] + '\n' + content + '\n' + m[2], text, flags=re.S)
    if count != 1:
        raise ValueError('trail-log.html needs one <!-- %s --> block, found %d' % (name, count))
    return text


def fill_index(text, entries):
    text = fill_block(text, 'LATEST TRIP', latest_html(entries[0]))
    text = fill_block(text, 'REGIONS', filters_html(entries))
    return fill_block(text, 'TRIPS', '\n'.join(card_html(entry) for entry in entries))


# ── Trip pages ───────────────────────────────────────────────────

def add_day_ids(body_html):
    """Give each "Day N" heading an id. Returns (html, [(number, heading text)])."""
    days = []

    def sub(match):
        days.append((int(match[2]), re.sub(r'<[^>]+>', '', match[1])))
        return '<h2 id="day-%s">%s</h2>' % (match[2], match[1])

    return DAY_HEADING_RE.sub(sub, body_html), days


def day_bar(days, has_gear):
    links = ''.join('<li><a href="#day-%d" title="%s">Day %d</a></li>' % (number, html.escape(html.unescape(label)), number)
                    for number, label in days)
    if has_gear:
        links += '<li><a href="#gear">Gear</a></li>'
    return (
        '\t\t<nav class="trail-bar trip-bar" aria-label="This trip">\n'
        '\t\t\t<a class="trip-bar-back" href="trail-log.html">&larr; All trips</a>\n'
        '\t\t\t<ul class="trail-pills">%s</ul>\n'
        '\t\t</nav>\n' % links
    )


def trip_links(newer, older):
    """Photo links to the trips on either side of this one."""
    cards = ''
    for entry, label, side in ((newer, 'Newer trip', 'newer'), (older, 'Older trip', 'older')):
        if entry:
            cards += (
                '<a class="trip-link trip-link-%s" href="%s"><img src="%s" alt="" loading="lazy" />'
                '<span class="trip-card-text"><span class="trip-card-date">%s</span>'
                '<strong class="trip-card-title">%s</strong><span class="trip-card-meta">%s</span></span></a>'
                % (side, esc(entry['url']), esc(entry['cover']), label,
                   esc(short_title(entry['title'])), esc(month_year(entry['date'])))
            )
    return '\t\t\t\t\t<nav class="trip-links" aria-label="More trips">%s</nav>\n' % cards

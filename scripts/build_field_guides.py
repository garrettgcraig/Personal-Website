#!/usr/bin/env python3
"""Build the KnowKi field guide pages from data/field-guides.yaml.

    /knowki/field-guides            <- hub: every state and region
    /knowki/field-guides/<state>    <- one page per state (and D.C.)
    /knowki/field-guides/<region>   <- one page per region (Sierra Nevada, ...)

Each state page lists guides written for that state, then the regional
guides that cover it, then national guides for its half of the country.
A region's `only` map limits a book to the states it actually covers.
States under `rocks` also get a rocks and minerals section, linked from the hub.
States with a "Books Set in" list in data/reading-lists.yaml link to it.
Book links go to Bookshop.org under KnowKi's affiliate ID and carry
rel="sponsored".

Run after editing the data: python scripts/build_field_guides.py
Use --check in CI to require the committed pages to match the data.
"""
import argparse
import html
import json
from pathlib import Path

import yaml

from analytics import add_tag

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data' / 'field-guides.yaml'
READING_LISTS = ROOT / 'data' / 'reading-lists.yaml'
HUB = ROOT / 'knowki' / 'field-guides.html'
PAGES_DIR = ROOT / 'knowki' / 'field-guides'
ORIGIN = 'https://garrettgcraig.com'
BASE = '/knowki/field-guides'
AFFILIATE = 'https://bookshop.org/a/17254/'
OG_IMAGE = ORIGIN + '/knowki/assets/og-knowki.jpg'

# Display order for the "written for this state" categories.
LOCAL_ORDER = ['Birds', 'Mammals', 'Plants', 'Reptiles & amphibians', 'Fish', 'All-round']
NATIONAL_ORDER = ['Birds', 'Mammals', 'Reptiles & amphibians', 'Trees & shrubs', 'Fish',
                  'Butterflies & insects', 'Tracks & sign']
CSS = '''
:root { --paper: #f7faf7; --card: #ffffff; --ink: #223328; --muted: #5c6657; --forest: #264a3b; --line: #dfe6dc; }
@media (prefers-color-scheme: dark) { :root { --paper: #121714; --card: #212924; --ink: #e8efe8; --muted: #a8b5a6; --forest: #73b88c; --line: #2c3630; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 17px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
main { max-width: 720px; margin: 0 auto; padding: 32px 16px 64px; }
h1, h2 { font-family: Georgia, serif; font-weight: 600; letter-spacing: -0.01em; }
h1 { font-size: 2.2rem; line-height: 1.15; margin: 0 0 8px; }
h2 { font-size: 1.6rem; margin: 0 0 6px; }
h3 { font-size: 1rem; margin: 18px 0 6px; }
a { color: var(--forest); }
.kicker { text-transform: uppercase; letter-spacing: 0.08em; font-size: 0.75rem; color: var(--muted); }
.crumbs { font-size: 0.85rem; color: var(--muted); margin: 0 0 8px; }
.crumbs a { color: var(--muted); }
.muted { color: var(--muted); }
.note { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; font-size: 0.9rem; color: var(--muted); }
label { display: block; font-weight: 600; margin: 24px 0 6px; }
select { width: 100%; font-size: 1rem; padding: 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); color: var(--ink); }
section { background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 20px; margin: 20px 0; }
ul { margin: 0; padding-left: 20px; }
li { margin: 8px 0; }
li a { font-weight: 600; }
.by { display: block; font-size: 0.85rem; color: var(--muted); }
.why { display: block; font-size: 0.92rem; margin-top: 2px; }
.links { list-style: none; padding: 0; columns: 2 9rem; column-gap: 24px; }
.links li { margin: 4px 0; break-inside: avoid; }
.links li a { font-weight: 500; }
.regions { list-style: none; padding: 0; }
.regions li { margin: 12px 0; }
.button { display: block; margin-top: 16px; padding: 14px 16px; border-radius: 12px; background: #264a3b; color: #fff; text-decoration: none; font-weight: 600; text-align: center; }
footer { margin-top: 40px; font-size: 0.85rem; color: var(--muted); }
'''.strip()

DISCLOSURE = ('<p class="note">Book links go to Bookshop.org, which supports independent bookstores. '
              'KnowKi earns a commission on purchases made through these links.</p>')
FOOTER = ('<footer>KnowKi is a free iPhone app for learning the species around you, with photos from '
          'iNaturalist contributors. <a href="https://knowki.app/">About KnowKi</a> · '
          '<a href="https://knowki.app/privacy/">Privacy</a></footer>')


def esc(text):
    return html.escape(str(text), quote=True)


def load():
    return yaml.safe_load(DATA.read_text(encoding='utf-8'))


def join_words(words):
    words = list(words)
    if len(words) <= 2:
        return ' and '.join(words)
    return ', '.join(words[:-1]) + ', and ' + words[-1]


def site_title(title):
    """Add the site name when it fits; Google cuts off long titles."""
    full = title + ' · KnowKi'
    return full if len(full) <= 60 else title


def page_shell(title, description, path, body, ld, extra_head=''):
    url = ORIGIN + path
    head = [
        '<!doctype html>',
        '<html lang="en">',
        '<head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<title>%s</title>' % esc(title),
        '<meta name="description" content="%s">' % esc(description),
        '<link rel="canonical" href="%s">' % esc(url),
        '<meta property="og:type" content="website">',
        '<meta property="og:site_name" content="KnowKi">',
        '<meta property="og:title" content="%s">' % esc(title),
        '<meta property="og:description" content="%s">' % esc(description),
        '<meta property="og:url" content="%s">' % esc(url),
        '<meta property="og:image" content="%s">' % OG_IMAGE,
        '<meta name="twitter:card" content="summary_large_image">',
        '<style>\n%s\n</style>' % CSS,
        '<link rel="icon" type="image/png" sizes="64x64" href="/knowki/assets/favicon-kiwi-64.png">'
        '<link rel="icon" type="image/png" sizes="32x32" href="/knowki/assets/favicon-kiwi-32.png">'
        '<link rel="apple-touch-icon" href="/knowki/assets/apple-touch-kiwi.png">',
    ]
    for block in ld:
        head.append('<script type="application/ld+json">%s</script>'
                    % json.dumps(block, ensure_ascii=False).replace('</', '<\\/'))
    if extra_head:
        head.append(extra_head)
    head += ['</head>', '<body>', '<main id="top">']
    return add_tag('\n'.join(head) + '\n' + body + '\n' + FOOTER + '\n</main>\n</body>\n</html>\n')


def book_li(books, isbn, show_note=True):
    book = books[isbn]
    parts = ['<li><a href="%s%s" rel="sponsored noopener">%s</a><span class="by">%s</span>'
             % (AFFILIATE, isbn, esc(book['title']), esc(book['by']))]
    if show_note and book.get('note'):
        parts.append('<span class="why">%s</span>' % esc(book['note']))
    parts.append('</li>')
    return ''.join(parts)


def book_list(books, isbns, show_note=True):
    return '<ul>' + ''.join(book_li(books, i, show_note) for i in isbns) + '</ul>'


def book_ld(books, isbns):
    return [{
        '@type': 'ListItem', 'position': n,
        'item': {'@type': 'Book', 'name': books[i]['title'], 'isbn': i,
                 'author': [{'@type': 'Person', 'name': a.strip()} for a in books[i]['by'].split(',')],
                 'url': AFFILIATE + i},
    } for n, i in enumerate(isbns, 1)]


def crumbs_ld(trail):
    return {'@context': 'https://schema.org', '@type': 'BreadcrumbList', 'itemListElement': [
        {'@type': 'ListItem', 'position': n, 'name': name, 'item': ORIGIN + path}
        for n, (name, path) in enumerate(trail, 1)]}


def national_for(data, code):
    """Category -> ISBNs of national guides that suit a state, in display order."""
    if code == 'hi':
        return {}
    nat = data['national']
    half = nat['west'] if code in data['west'] else nat['east']
    merged = {}
    for cat in NATIONAL_ORDER:
        isbns = list(half.get(cat, [])) + list(nat['all'].get(cat, []))
        if cat == 'Fish':
            if code in data['pacific_coast']:
                isbns += nat['pacific_coast']
            if code in data['atlantic_coast']:
                isbns += nat['atlantic_coast']
        if isbns:
            merged[cat] = isbns
    return merged


def state_page(data, state, regions_by_state, states_by_code):
    books = data['books']
    name, code = state['name'], state['code']
    display = 'Washington, D.C.' if code == 'dc' else name
    path = BASE + '/' + state['slug']
    local = {cat: state['local'][cat] for cat in LOCAL_ORDER if state['local'].get(cat)}
    seen = {i for isbns in local.values() for i in isbns}
    nat = national_for(data, code)
    nat_isbns = {i for v in nat.values() for i in v}
    # Regional books this state should show: skip ones already listed, national picks
    # (shown below), and books a region limits to other states.
    region_books = []
    taken = set(seen)
    for region in regions_by_state.get(code, []):
        isbns = []
        for sec in region['sections'].values():
            isbns += [i for i in sec if i not in taken and i not in isbns and i not in nat_isbns
                      and code in region.get('only', {}).get(i, [code])]
        if isbns[:6]:
            region_books.append((region, isbns[:6]))
            taken.update(isbns[:6])
    regions = [r for r, _ in region_books]

    title = '%s Field Guides: Birds, Plants and Wildlife' % display
    if nat:
        description = ('The best field guides for %s: %s written for %s, plus regional and national guides to birds, '
                       'wildflowers, trees, mammals and reptiles.'
                       % (display, len(seen) if len(seen) != 1 else 'one',
                          'the state' if code != 'dc' else 'the area'))
    else:
        description = ('The best field guides for %s: %d guides to its %s.' % (
            display, len(seen), join_words(c.lower() for c in local if c != 'All-round')))
    body = ['<p class="crumbs"><a href="%s">Field guides by state</a> › %s</p>' % (BASE, esc(display)),
            '<p class="kicker">KnowKi field guides</p>',
            '<h1>%s field guides</h1>' % esc(display)]
    intro = 'Field guides for identifying the birds, mammals, wildflowers, trees, reptiles and amphibians, and fish of %s. ' % esc(display)
    if local:
        intro += 'Guides written for %s come first' % esc(display)
    if regions:
        intro += ', then regional guides for %s' % join_words(
            '<a href="%s/%s">%s</a>' % (BASE, r['slug'], esc(r['phrase'])) for r in regions)
    if nat:
        intro += ', then national guides that work anywhere in the %s.' % (
            'West' if code in data['west'] else 'East and Midwest')
    else:
        intro += '.'
    rocks = data['rocks'].get(state['slug'])
    if rocks:
        intro += ' There are <a href="#rocks">rock and mineral guides</a> too.'
    body.append('<p>%s</p>' % intro)
    body.append(DISCLOSURE)

    ld_isbns = []
    if local:
        part = ['<section id="local"><h2>Written for %s</h2>' % esc(display)]
        for cat, isbns in local.items():
            part.append('<h3>%s</h3>%s' % (esc(cat), book_list(books, isbns)))
            ld_isbns += isbns
        part.append('</section>')
        body.append(''.join(part))

    for region, isbns in region_books:
        seen.update(isbns)
        ld_isbns += isbns
        body.append('<section id="%s"><h2>%s guides</h2><p class="muted">Regional guides that cover %s. '
                    '<a href="%s/%s">See every %s guide</a>.</p>%s</section>'
                    % (region['slug'], esc(region['name']), esc(display), BASE, region['slug'],
                       esc(region['name']), book_list(books, isbns)))

    if nat:
        part = ['<section id="national"><h2>National guides</h2><p class="muted">These cover all of the %s, '
                'so they work in %s and on every trip after.</p>'
                % ('West' if code in data['west'] else 'East and Midwest', esc(display))]
        for cat, isbns in nat.items():
            isbns = [i for i in isbns if i not in seen]
            if isbns:
                part.append('<h3>%s</h3>%s' % (esc(cat), book_list(books, isbns)))
                ld_isbns += isbns
                seen.update(isbns)
        part.append('</section>')
        body.append(''.join(part))

    body.append('<a class="button" href="https://bookshop.org/lists/%s" rel="sponsored noopener">'
                'See all %d %s guides on Bookshop.org</a>' % (state['list'], state['list_count'], esc(name)))

    if rocks:
        ld_isbns += [i for i in rocks['picks'] if i not in ld_isbns]
        body.append('<section id="rocks"><h2>%s rocks and minerals</h2><p class="muted">Rockhounding and geology '
                    'guides for %s.</p>%s<a class="button" href="https://bookshop.org/lists/%s" '
                    'rel="sponsored noopener">See all %d rock and mineral books on Bookshop.org</a></section>'
                    % (esc(display), esc(rocks['known_for']), book_list(books, rocks['picks']),
                       rocks['list'], rocks['list_count']))

    stories = data['stories'].get(state['slug'])
    if stories:
        body.append('<section id="stories"><h2>%s</h2><p class="muted">%s</p><a class="button" '
                    'href="https://bookshop.org/lists/%s" rel="sponsored noopener">See the list on Bookshop.org</a>'
                    '<p class="muted"><a href="/books-set-in">Books set in other states</a></p></section>'
                    % (esc(stories['title']), esc(stories['note']), stories['list']))

    neighbors = []
    for region in regions:
        for c in region['states']:
            if c != code and c not in neighbors:
                neighbors.append(c)
    if neighbors:
        body.append('<section><h2>Nearby states</h2><ul class="links">%s</ul></section>' % ''.join(
            '<li><a href="%s/%s">%s field guides</a></li>'
            % (BASE, states_by_code[c]['slug'], esc(states_by_code[c]['name'])) for c in neighbors))

    ld = [crumbs_ld([('Field guides by state', BASE), (display, path)]),
          {'@context': 'https://schema.org', '@type': 'ItemList', 'name': '%s field guides' % display,
           'itemListElement': book_ld(books, ld_isbns)}]
    return path, page_shell(site_title(title), description, path, '\n'.join(body), ld)


def region_page(data, region, states_by_code):
    books = data['books']
    path = BASE + '/' + region['slug']
    body = ['<p class="crumbs"><a href="%s">Field guides by state</a> › %s</p>' % (BASE, esc(region['name'])),
            '<p class="kicker">KnowKi field guides</p>',
            '<h1>%s field guides</h1>' % esc(region['name']),
            '<p>%s</p>' % esc(region['intro']),
            DISCLOSURE]
    ld_isbns = []
    for heading, isbns in region['sections'].items():
        body.append('<section><h2>%s</h2>%s</section>' % (esc(heading), book_list(books, isbns)))
        ld_isbns += [i for i in isbns if i not in ld_isbns]
    body.append('<section><h2>Field guides by state</h2><p class="muted">Each state page adds the guides '
                'written for that state.</p><ul class="links">%s</ul></section>' % ''.join(
                    '<li><a href="%s/%s">%s field guides</a></li>'
                    % (BASE, states_by_code[c]['slug'], esc(states_by_code[c]['name'])) for c in region['states']))
    ld = [crumbs_ld([('Field guides by state', BASE), (region['name'], path)]),
          {'@context': 'https://schema.org', '@type': 'ItemList', 'name': '%s field guides' % region['name'],
           'itemListElement': book_ld(books, ld_isbns)}]
    return path, page_shell(site_title(region['title']), region['description'], path, '\n'.join(body), ld)


def hub_page(data):
    books = data['books']
    states, regions = data['states'], data['regions']
    body = ['<p class="kicker">KnowKi</p>',
            '<h1>Field guides by state</h1>',
            '<p>The best field guides for identifying the birds, mammals, wildflowers, trees, reptiles and '
            'amphibians, and fish where you live. Each state page lists the guides written for that state, then the '
            'regional and national guides worth carrying with them.</p>',
            DISCLOSURE,
            '<label for="state">Jump to a state</label>',
            '<select id="state">',
            '<option value="">Choose a state…</option>',
            ''.join('<option value="%s/%s">%s</option>' % (BASE, s['slug'], esc(s['name'])) for s in states),
            '</select>',
            '<section id="regions"><h2>By region</h2><ul class="regions">%s</ul></section>' % ''.join(
                '<li><a href="%s/%s"><strong>%s</strong></a><span class="by">%s</span></li>'
                % (BASE, r['slug'], esc(r['name']), esc(r['description'])) for r in regions),
            '<section id="states"><h2>Every state</h2><ul class="links">%s</ul></section>' % ''.join(
                '<li><a href="%s/%s">%s</a></li>' % (BASE, s['slug'], esc(s['name'])) for s in states),
            '<section id="rocks"><h2>Rocks and minerals</h2><p class="muted">Rockhounding and geology guides for '
            'these states.</p><ul class="links">%s</ul></section>' % ''.join(
                '<li><a href="%s/%s#rocks">%s rocks and minerals</a></li>' % (BASE, s['slug'], esc(s['name']))
                for s in states if s['slug'] in data['rocks'])]
    picks = [('Birds', ['9780618574230', '9780307957900']), ('Mammals', ['9780691140926']),
             ('Trees', ['9780375415197']), ('Butterflies & insects', ['9780618768264', '9780618153107']),
             ('Tracks & sign', ['9780618517435'])]
    part = ['<section id="anywhere"><h2>Guides for anywhere in the US</h2><p class="muted">Continental guides '
            'that cover every state but Hawaii.</p>']
    ld_isbns = []
    for cat, isbns in picks:
        part.append('<h3>%s</h3>%s' % (esc(cat), book_list(books, isbns)))
        ld_isbns += isbns
    part.append('</section>')
    body.append(''.join(part))
    # Old links pointed at #ca and friends on this page; send them to the state's own page.
    codes = {s['code']: s['slug'] for s in states}
    script = ('<script>(function(){var m=%s;var h=location.hash.slice(1).toLowerCase();'
              'if(m[h])location.replace("%s/"+m[h]);'
              'document.addEventListener("DOMContentLoaded",function(){var s=document.getElementById("state");'
              's.addEventListener("change",function(){if(s.value)location.href=s.value;});});})();</script>'
              % (json.dumps(codes, separators=(',', ':')), BASE))
    ld = [{'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': 'Field guides by state',
           'url': ORIGIN + BASE,
           'hasPart': [{'@type': 'WebPage', 'name': '%s field guides' % p['name'], 'url': ORIGIN + BASE + '/' + p['slug']}
                       for p in states + regions]}]
    title = site_title('Field Guides by State: Best Nature Guides')
    description = ('The best field guides for birds, wildflowers, trees, mammals, reptiles and fish in every US '
                   'state, plus regional picks for places like the Sierra Nevada.')
    return BASE, page_shell(title, description, BASE, '\n'.join(body), ld, extra_head=script)


def stories_by_state(states):
    """State slug -> its "Books Set in" list, from the reading lists data."""
    sections = yaml.safe_load(READING_LISTS.read_text(encoding='utf-8'))['sections']
    lists = next(s for s in sections if s['id'] == 'books-set-in')['lists']
    unknown = {i.get('state') for i in lists} - {s['slug'] for s in states}
    if unknown:
        raise SystemExit('Lists in books-set-in need a `state` that has a field guide page: %s' % unknown)
    return {i['state']: i for i in lists}


def build_outputs():
    data = load()
    data['stories'] = stories_by_state(data['states'])
    states_by_code = {s['code']: s for s in data['states']}
    regions_by_state = {}
    for region in data['regions']:
        for code in region['states']:
            regions_by_state.setdefault(code, []).append(region)
    outputs = {}
    _, outputs[HUB] = hub_page(data)
    for state in data['states']:
        _, outputs[PAGES_DIR / (state['slug'] + '.html')] = state_page(data, state, regions_by_state, states_by_code)
    for region in data['regions']:
        _, outputs[PAGES_DIR / (region['slug'] + '.html')] = region_page(data, region, states_by_code)
    return outputs


def build(check=False):
    outputs = build_outputs()
    stale = [p for p, text in outputs.items() if not p.exists() or p.read_text(encoding='utf-8') != text]
    extra = [p for p in PAGES_DIR.glob('*.html') if p not in outputs] if PAGES_DIR.exists() else []
    if check:
        if stale or extra:
            raise SystemExit('Field guide pages need rebuilding: '
                             + ', '.join(str(p.relative_to(ROOT)) for p in stale + extra)
                             + '\nRun python scripts/build_field_guides.py')
        print('Field guide pages are current.')
        return
    PAGES_DIR.mkdir(parents=True, exist_ok=True)
    for path in extra:
        path.unlink()
    for path, text in outputs.items():
        path.write_text(text, encoding='utf-8')
    print('Built %d field guide pages.' % len(outputs))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    build(parser.parse_args().check)

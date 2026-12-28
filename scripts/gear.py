#!/usr/bin/env python3
"""Gear catalog for the Trail Log: loads data/gear.yaml and renders the
pieces build_trail_log.py places on pages.

    Pack list on a trip page   <- `gear:` list in the entry's frontmatter
    Inline mention             <- [[gear:item-id|words]] in the entry body, or in any
                                  verdict, review, pro, con or caption in gear.yaml
    Gear index (gear.html)     <- every item, grouped by category
    Gear page (gear-<id>.html) <- items with `page: true`
    Disclosure (disclosure.html)

A link is an affiliate link when its `program` is set (avantlink, impact,
amazon, direct, ...). Affiliate links get rel="sponsored"; any page that
carries one also gets a short disclosure line. Plain links (no program)
are used until a program approves the site, and swapping one in later is
a one-line change in gear.yaml.
"""
import html
import json
import re
from pathlib import Path

import markdown
import yaml

ROOT = Path(__file__).resolve().parents[1]
CATALOG_PATH = ROOT / 'data' / 'gear.yaml'

# Display order and labels. An item's category must be one of these keys.
CATEGORIES = [
    ('pack', 'Pack'),
    ('shelter', 'Shelter'),
    ('sleep', 'Sleep system'),
    ('cook', 'Kitchen'),
    ('water', 'Water'),
    ('clothing', 'Clothing'),
    ('footwear', 'Footwear'),
    ('navigation', 'Navigation'),
    ('electronics', 'Power and lighting'),
    ('camera', 'Camera'),
    ('food', 'Trail food'),
    ('storage', 'Food storage'),
    ('paddling', 'Paddling'),
    ('other', 'Other'),
]
CATEGORY_LABELS = dict(CATEGORIES)
NON_AFFILIATE = (None, '', 'none')

DISCLOSURE_LINE = (
    '<p class="gear-disclosure">Some gear links on this page are affiliate links. '
    'If you buy through one, I may earn a commission at no extra cost to you. '
    '<a href="disclosure.html">How this works</a>.</p>'
)


def disclosure_line(page_html):
    """DISCLOSURE_LINE, plus the Amazon Associates statement when the page links to Amazon."""
    if 'amazon.com/dp/' not in page_html:
        return DISCLOSURE_LINE
    return DISCLOSURE_LINE.replace('</a>.</p>', '</a>. %s</p>' % AMAZON_NOTE)

# Amazon Associates tracking ID for the Trail Log (not the Just a Phone one).
# While it is empty, Amazon links in gear.yaml are left off every page.
AMAZON_TAG = 'gctraillog-20'
AMAZON_NOTE = 'As an Amazon Associate I earn from qualifying purchases.'
ASIN_RE = re.compile(r'[A-Z0-9]{10}')

GEAR_RE = re.compile(r'\[\[gear:([a-z0-9-]+)\|([^\]]+)\]\]')


def esc(text):
    return html.escape(str(text), quote=True)


def absolute_url(src, origin):
    """Photos are repo-relative paths or full URLs (Flickr)."""
    return src if src.startswith('https://') else origin + '/' + src


class GearError(ValueError):
    pass


def load_catalog(path=CATALOG_PATH):
    """Return {id: item} in file order. Missing file = empty catalog."""
    path = Path(path)
    if not path.exists():
        return {}
    raw = yaml.safe_load(path.read_text(encoding='utf-8')) or []
    return validate(raw)


def validate(raw):
    items = {}
    for item in raw:
        for key in ('id', 'name', 'brand', 'category'):
            if not item.get(key):
                raise GearError('gear item %r is missing %r' % (item.get('id') or item.get('name'), key))
        if not re.fullmatch(r'[a-z0-9-]+', item['id']):
            raise GearError('gear id %r must be lowercase letters, digits and hyphens' % item['id'])
        if item['id'] in items:
            raise GearError('duplicate gear id %r' % item['id'])
        if item['category'] not in CATEGORY_LABELS:
            raise GearError('gear %r has unknown category %r' % (item['id'], item['category']))
        for link in item.get('links') or []:
            if link.get('program') == 'amazon':
                if not ASIN_RE.fullmatch(str(link.get('asin', ''))) or link.get('url'):
                    raise GearError('gear %r has an Amazon link that needs an asin and no url' % item['id'])
                link.setdefault('retailer', 'Amazon')
            elif not link.get('retailer') or not str(link.get('url', '')).startswith('https://'):
                raise GearError('gear %r has a link without a retailer or https url' % item['id'])
        if item.get('page') and not item.get('verdict'):
            raise GearError('gear %r has page: true but no verdict' % item['id'])
        items[item['id']] = item
    for item in items.values():
        for gid, _ in GEAR_RE.findall(yaml.safe_dump(item, allow_unicode=True, width=float('inf'))):
            if gid not in items:
                raise GearError('gear %r mentions unknown gear id %r' % (item['id'], gid))
    return items


def is_affiliate(link):
    return link.get('program') not in NON_AFFILIATE


def item_links(item, amazon_tag=None):
    """An item's links with Amazon URLs built from the tracking ID. Amazon
    links are dropped while there is no tracking ID."""
    tag = AMAZON_TAG if amazon_tag is None else amazon_tag
    out = []
    for link in item.get('links') or []:
        if link.get('program') == 'amazon':
            if not tag:
                continue
            link = dict(link, url='https://www.amazon.com/dp/%s?tag=%s' % (link['asin'], tag))
        out.append(link)
    return out


def link_attrs(link):
    if link.get('program') == 'amazon':
        rel = 'sponsored nofollow noopener'
    else:
        rel = 'sponsored noopener' if is_affiliate(link) else 'noopener'
    return 'href="%s" target="_blank" rel="%s"' % (esc(link['url']), rel)


def amazon_note(page_html):
    """The Associates statement, for any page section with an Amazon link."""
    if 'amazon.com/dp/' not in page_html:
        return ''
    return '<p class="gear-disclosure gear-amazon-note">%s</p>' % AMAZON_NOTE


def full_name(item):
    return '%s %s' % (item['brand'], item['name'])


def page_name(item):
    return 'gear-%s.html' % item['id']


def weight_text(oz):
    if oz is None:
        return ''
    grams = round(float(oz) * 28.3495)
    return '%s oz (%d g)' % (('%g' % float(oz)), grams)


def total_text(oz):
    lb, rem = divmod(float(oz), 16)
    return '%d lb %g oz (%.1f kg)' % (lb, round(rem, 1), float(oz) * 0.0283495)


def entry_gear(meta, catalog, source='entry'):
    """Normalize an entry's `gear:` list to [(item, note)]; unknown ids fail."""
    out = []
    for raw in meta.get('gear') or []:
        gid, note = (raw, '') if isinstance(raw, str) else (raw.get('id'), raw.get('note', ''))
        if gid not in catalog:
            raise GearError('%s lists unknown gear id %r' % (source, gid))
        out.append((catalog[gid], note or ''))
    return out


def inline_sub(body, catalog, source='entry'):
    """Replace [[gear:id|words]] with a link to the gear page, or else the
    item's first retailer."""
    def sub(match):
        gid, words = match.group(1), match.group(2).strip()
        if gid not in catalog:
            raise GearError('%s mentions unknown gear id %r' % (source, gid))
        item = catalog[gid]
        if item.get('page'):
            return '<a class="gear-mention" href="%s">%s</a>' % (page_name(item), esc(words))
        links = item_links(item)
        if not links:
            return esc(words)
        return '<a class="gear-mention" %s>%s</a>' % (link_attrs(links[0]), esc(words))
    return GEAR_RE.sub(sub, body)


def plain(text):
    """Catalog text with [[gear:id|words]] reduced to its words, for alt text and metadata."""
    return GEAR_RE.sub(lambda m: m.group(2).strip(), str(text))


def item_href(item):
    """The item's own page, or else its row on the gear index."""
    return page_name(item) if item.get('page') else 'gear.html#%s' % item['id']


def link_mentions(text, catalog, escape=True):
    """Catalog text as HTML, with each [[gear:id|words]] linked to that item.
    escape=False leaves the rest of the text alone, for Markdown."""
    clean = esc if escape else str
    out, end = [], 0
    text = str(text)
    for match in GEAR_RE.finditer(text):
        out.append(clean(text[end:match.start()]))
        out.append('<a class="gear-mention" href="%s">%s</a>' % (
            item_href(catalog[match.group(1)]), esc(match.group(2).strip())))
        end = match.end()
    return ''.join(out) + clean(text[end:])


def buy_row(item, label=True, box=False, amazon_tag=None):
    """Retailer buttons. The first link is styled as the primary button."""
    links = item_links(item, amazon_tag)
    if not links:
        return ''
    buttons = ''.join(
        '<a class="gear-buy%s" %s>Shop %s%s <span aria-hidden="true">&#8599;</span></a>' % (
            ' gear-buy-primary' if n == 0 else '', link_attrs(l), esc(l['retailer']),
            (' (%s)' % esc(l['label'])) if l.get('label') else '')
        for n, l in enumerate(links))
    head = '<span class="gear-buy-label">Where to buy</span>' if label else ''
    cls = 'gear-buy-row gear-buy-box' if box else 'gear-buy-row'
    return '<div class="%s">%s%s</div>' % (cls, head, buttons)


def item_title_html(item):
    name = esc(full_name(item))
    if item.get('page'):
        return '<a href="%s">%s</a>' % (page_name(item), name)
    return name


def pack_list(gear):
    """The 'What I carried' section for a trip page. gear = [(item, note)]."""
    if not gear:
        return ''
    groups = []
    for key, label in CATEGORIES:
        rows = [(item, note) for item, note in gear if item['category'] == key]
        if not rows:
            continue
        lis = []
        for item, note in rows:
            weight = weight_text(item.get('weight_oz'))
            bits = ['<span class="gear-name">%s</span>' % item_title_html(item)]
            if weight:
                bits.append('<span class="gear-weight">%s</span>' % weight)
            body = '<div class="gear-line">%s</div>' % ''.join(bits)
            if note:
                body += '<p class="gear-note">%s</p>' % esc(note)
            body += buy_row(item, label=False)
            lis.append('<li>%s</li>' % body)
        groups.append('<h3>%s</h3><ul class="gear-list">%s</ul>' % (label, ''.join(lis)))
    weights = [float(i['weight_oz']) for i, _ in gear if i.get('weight_oz') is not None]
    total = ('<p class="gear-total">Listed items: %s</p>' % total_text(sum(weights))) if weights else ''
    total += amazon_note(''.join(groups))
    return (
        '\n<section class="gear-carried" id="gear">\n'
        '<details open><summary><h2>What I carried</h2></summary>\n'
        '%s%s\n<p class="gear-more"><a href="gear.html">All my gear</a></p>\n'
        '</details>\n</section>\n' % (''.join(groups), total)
    )


# Affiliate URLs written as plain Markdown links in an entry (a Bookshop.org
# book link, say). Matching <a> tags get rel="sponsored" like catalog links.
AFFILIATE_URL_RE = re.compile(
    r'<a href="(https://(?:bookshop\.org/a/|www\.avantlink\.com/click|classic\.avantlink\.com/click|'
    r'[a-z0-9.-]*\.sjv\.io/|[a-z0-9.-]*\.pxf\.io/|[a-z0-9.-]*\.evyy\.net/|sovrn\.co/|redirect\.viglink\.com/|amzn\.to/|www\.amazon\.com/[^"]*[?&]tag=)[^"]*)">')


def mark_affiliate_links(body_html):
    return AFFILIATE_URL_RE.sub(r'<a href="\1" target="_blank" rel="sponsored noopener">', body_html)


def needs_disclosure(page_html):
    return 'rel="sponsored' in page_html


def trips_by_gear(entries):
    """entries = [(meta, slug, gear)]; returns {gear id: [(meta, slug, note)]}, newest first."""
    out = {}
    for meta, slug, gear in sorted(entries, key=lambda e: str(e[0]['date']), reverse=True):
        for item, note in gear:
            out.setdefault(item['id'], []).append((meta, slug, note))
    return out


def photo_figure(src, caption, fallback_alt, catalog):
    return '<figure class="trail-photo gear-page-photo"><img src="%s" alt="%s" loading="lazy" />%s</figure>' % (
        esc(src), esc(plain(caption or fallback_alt)),
        ('<figcaption>%s</figcaption>' % link_mentions(caption, catalog)) if caption else '')


def meta_bits(item):
    """Short facts for a gear page's subtitle line, after category and trip count."""
    bits = []
    if item.get('weight_oz') is not None:
        bits.append(weight_text(item['weight_oz']))
    if item.get('acquired'):
        bits.append('owned since %s' % esc(item['acquired']))
    if item.get('status') == 'retired':
        bits.append('retired')
    return bits


def gear_page_body(item, trips, format_date, catalog):
    parts = ['<p class="gear-verdict">%s</p>' % link_mentions(item['verdict'], catalog)]
    if item.get('got_free'):
        parts.append('<p class="gear-meta gear-free">%s</p>' % esc(
            item['got_free'] if isinstance(item['got_free'], str) else 'I received this item free or discounted.'))
    if item.get('links'):
        parts.append(buy_row(item, box=True))
    if item.get('photo'):
        parts.append(photo_figure(item['photo'], item.get('photo_caption'), full_name(item), catalog))
    if item.get('review'):
        parts.append(markdown.markdown(link_mentions(item['review'], catalog, escape=False), extensions=['extra', 'sane_lists']))
    for extra in item.get('more_photos') or []:
        parts.append(photo_figure(extra['src'], extra.get('caption'), full_name(item), catalog))
    if item.get('pros') or item.get('cons'):
        cols = ''
        for key, label in (('pros', 'What works'), ('cons', 'What doesn\'t')):
            if item.get(key):
                cols += '<div><h3>%s</h3><ul>%s</ul></div>' % (label, ''.join('<li>%s</li>' % link_mentions(p, catalog) for p in item[key]))
        parts.append('<div class="gear-proscons">%s</div>' % cols)
    if trips:
        lis = []
        for meta, slug, note in trips:
            line = '<a href="trail-%s.html">%s</a> <span class="gear-trip-date">%s</span>' % (
                esc(slug), esc(meta['title']), esc(format_date(meta['date'])))
            if note:
                line += '<p class="gear-note">%s</p>' % esc(note)
            lis.append('<li>%s</li>' % line)
        parts.append('<h2>Trips it went on</h2><ul class="gear-trips">%s</ul>' % ''.join(lis))
    if item.get('links'):
        parts.append('<h2>Where to buy</h2>' + buy_row(item, label=False, box=True))
    return '\n'.join(parts)


def index_row(item, line):
    """One gear.html row, with the item's photo beside it when there is one."""
    if not item.get('photo'):
        return '<li id="%s">%s</li>' % (item['id'], line)
    return '<li id="%s" class="gear-has-thumb"><img class="gear-thumb" src="%s" alt="%s" loading="lazy" /><div>%s</div></li>' % (
        item['id'], esc(item['photo']), esc(plain(item.get('photo_caption') or full_name(item))), line)


def gear_index_body(catalog, trips):
    sections = []
    for status, heading in (('current', None), ('retired', 'Retired gear')):
        items = [i for i in catalog.values() if (i.get('status') or 'current') == status]
        if not items:
            continue
        groups = []
        for key, label in CATEGORIES:
            rows = [i for i in items if i['category'] == key]
            if not rows:
                continue
            lis = []
            for item in rows:
                count = len(trips.get(item['id'], []))
                meta = [weight_text(item.get('weight_oz'))] if item.get('weight_oz') is not None else []
                if count:
                    meta.append('%d trip%s' % (count, '' if count == 1 else 's'))
                line = '<div class="gear-line"><span class="gear-name">%s</span><span class="gear-weight">%s</span></div>' % (
                    item_title_html(item), ' &middot; '.join(meta))
                if item.get('verdict'):
                    line += '<p class="gear-note">%s</p>' % link_mentions(item['verdict'], catalog)
                line += buy_row(item, label=False)
                lis.append(index_row(item, line))
            groups.append('<h3>%s</h3><ul class="gear-list">%s</ul>' % (label, ''.join(lis)))
        block = ''.join(groups)
        if heading:
            block = '<details class="gear-retired"><summary><h2>%s</h2></summary>%s</details>' % (heading, block)
        sections.append(block)
    return '\n'.join(sections)


def json_ld(data):
    return '\t\t<script type="application/ld+json">%s</script>\n' % json.dumps(data, ensure_ascii=False).replace('</', '<\\/')


PERSON = {
    '@type': 'Person',
    'name': 'Garrett G. Craig',
    'url': 'https://garrettgcraig.com/',
    'sameAs': [
        'https://www.instagram.com/gorths.gorp/',
        'https://www.linkedin.com/in/garrettgcraig/',
        'https://github.com/garrettgcraig',
    ],
}


def product_ld(item, url, origin):
    data = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        'name': full_name(item),
        'brand': {'@type': 'Brand', 'name': item['brand']},
        'url': url,
        'review': {
            '@type': 'Review',
            'author': PERSON,
            'reviewBody': plain(item['verdict']),
        },
    }
    if item.get('photo'):
        data['image'] = absolute_url(item['photo'], origin)
    if item.get('weight_oz') is not None:
        data['weight'] = {'@type': 'QuantitativeValue', 'value': float(item['weight_oz']), 'unitCode': 'ONZ'}
    return data


def item_list_ld(catalog, origin):
    items = [i for i in catalog.values() if (i.get('status') or 'current') == 'current']
    return {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        'name': 'Backpacking gear I use',
        'itemListElement': [
            {'@type': 'ListItem', 'position': n + 1, 'name': full_name(i),
             'url': origin + '/gear-' + i['id'] if i.get('page') else origin + '/gear'}
            for n, i in enumerate(items)
        ],
    }


def blog_posting_ld(meta, url, image):
    return {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        'headline': meta['title'],
        'description': meta['summary'],
        'datePublished': str(meta['date']),
        'url': url,
        'image': image,
        'author': PERSON,
        'contentLocation': {'@type': 'Place', 'name': meta['location']},
    }


DISCLOSURE_BODY = '''<p>Some links on this site, mostly in the Trail Log's gear lists and the book lists, are affiliate links. If you click one and buy something, the retailer may pay me a commission. The price you pay is the same.</p>
<h2>What I link to</h2>
<p>I only list gear I have carried on the trips written up here. Each item's gear list shows which trips it went on, and I note what didn't work as well as what did. Where I can, I link to more than one retailer so you can buy wherever you like.</p>
<p>As an Amazon Associate I earn from qualifying purchases. Amazon links go straight to the product I used, or to its current version when the one I carried is no longer sold, and the button says so.</p>
<p>The <a href="reading-lists.html">reading lists</a> and <a href="knowki/field-guides">field guide pages</a> link to Bookshop.org. Those books are chosen to fit each list's topic, so a listing isn't a personal review.</p>
<h2>Free or discounted gear</h2>
<p>If a brand gave me an item free or at a discount, that item's entry says so. Nobody pays for placement or reviews here, and no brand sees a write-up before it goes live.</p>
<h2>How affiliate links are marked</h2>
<p>Pages with affiliate links carry a short notice near the links. Affiliate links are tagged <code>rel="sponsored"</code> so search engines know what they are, and Amazon links also carry <code>nofollow</code>. Links to iNaturalist, maps and other references are never affiliate links.</p>
<p>Questions are welcome at <a href="mailto:garrettgcraig@gmail.com">garrettgcraig@gmail.com</a>.</p>'''

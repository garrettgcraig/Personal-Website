#!/usr/bin/env python3
"""Build the reading list pages from data/reading-lists.yaml.

    /reading-lists   <- hub: links to every list on the pages below, plus `hub_only` sections
    /<section id>    <- one page per section (authors-like, books-like, books-set-in)

The section pages link to the Nature Books lists on Bookshop.org. Those links earn
a commission, so they carry rel="sponsored" and each page opens with a disclosure.

Run after editing the data: python scripts/build_reading_lists.py
Use --check in CI to require the committed pages to match the data.
"""
import argparse
import html
import json
from pathlib import Path

import yaml

from seo_meta import ORIGIN, seo_block
from site_chrome import css_links, nav_html

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data' / 'reading-lists.yaml'
LIST_URL = 'https://bookshop.org/lists/'
TITLE = 'Reading Lists: What to Read Next'
DESCRIPTION = ('What to read next: authors like Louise Penny, Emily Henry and Stephen King, books like Project Hail '
               'Mary and Into Thin Air, and books set in ten states.')


DISCLOSURE = ('<p class="gear-disclosure">These links go to my Nature Books shop on Bookshop.org, which supports '
              'independent bookstores. If you buy through one, I earn a commission at no extra cost to you. '
              '<a href="disclosure.html">How this works</a>.</p>')
FIELD_GUIDES = ('<h2>Field guides</h2>\n<p>For books on birds, wildflowers, trees and wildlife where you live, see the '
                '<a href="knowki/field-guides">field guides by state</a>.</p>')


def esc(text):
    return html.escape(str(text), quote=True)


def list_items(lists):
    return '<ul class="gear-list">\n%s\n</ul>' % '\n'.join(
        '<li id="%s"><span class="gear-name"><a href="%s%s" rel="sponsored noopener">%s</a></span>'
        '<p class="gear-note">%s</p></li>' % (esc(i['list']), LIST_URL, esc(i['list']), esc(i['title']), esc(i['note']))
        for i in lists)


def section_lists(section):
    return section.get('lists') or [i for group in section['groups'] for i in group['lists']]


def tab_name(section):
    return section['id'].replace('-', ' ').capitalize()


def tabs_html(sections, current=None):
    return '<ul class="dh-tabs">%s</ul>' % ''.join(
        '<li><a href="%s.html"%s>%s</a></li>'
        % (s['id'], ' aria-current="page"' if s['id'] == current else '', esc(tab_name(s))) for s in sections)


def section_page(section, sections):
    parts = [DISCLOSURE, tabs_html(sections, section['id']), '<p>%s</p>' % esc(section['intro'])]
    if 'lists' in section:
        parts.append(list_items(section['lists']))
    for group in section.get('groups', []):
        parts.append('<h2>%s</h2>\n%s' % (esc(group['title']), list_items(group['lists'])))
    others = [s for s in sections if s is not section]
    parts.append('<h2>More reading lists</h2>\n<p>See %s, or <a href="reading-lists.html">every reading list</a>.</p>'
                 % ' and '.join('<a href="%s.html">%s</a>' % (s['id'], esc(s['title'][0].lower() + s['title'][1:]))
                                for s in others))
    parts.append(FIELD_GUIDES)
    ld = {'@context': 'https://schema.org', '@type': 'ItemList', 'name': section['title'], 'itemListElement': [
        {'@type': 'ListItem', 'position': n, 'name': i['title'], 'url': LIST_URL + i['list']}
        for n, i in enumerate(section_lists(section), 1)]}
    return shell(section['id'], section['page_title'], section['description'], section['title'],
                 'Reading lists by Garrett G. Craig', '\n'.join(parts), ld)


def hub_page(sections, topics):
    parts = ['<p>These lists lead to my Nature Books shop on Bookshop.org, which supports independent bookstores. '
             'If you buy through one, I earn a commission at no extra cost to you. <a href="disclosure.html">How this works</a>.</p>',
             tabs_html(sections)]
    for s in sections:
        parts.append('<h2 id="%s"><a href="%s.html">%s</a></h2>\n<p>%s</p>\n<ul>\n%s\n</ul>' % (
            s['id'], s['id'], esc(s['title']), esc(s['intro']), '\n'.join(
                '<li><a href="%s.html#%s">%s</a></li>' % (s['id'], esc(i['list']), esc(i['title']))
                for i in section_lists(s))))
    for s in topics:
        parts.append('<h2 id="%s">%s</h2>\n<p>%s</p>\n%s' % (
            s['id'], esc(s['title']), esc(s['intro']), list_items(s['lists'])))
    parts.append(FIELD_GUIDES)
    ld = {'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': 'Reading lists',
          'url': ORIGIN + '/reading-lists', 'hasPart': [
              {'@type': 'WebPage', 'name': s['title'], 'url': ORIGIN + '/' + s['id']} for s in sections]}
    return shell('reading-lists', TITLE, DESCRIPTION, 'Reading Lists',
                 'What to read next, by author, by book and by place', '\n'.join(parts), ld)


def shell(slug, title, description, heading, tagline, body, ld):
    # Borrow the footer and scripts from a hand-authored page so the site chrome stays in one place.
    source = (ROOT / 'disclosure.html').read_text(encoding='utf-8')
    footer = source[source.index('\t\t\t<footer class="wrapper'):]
    footer = footer.replace('\t\t\t<script src="assets/js/trail-map.js?v=20"></script>\n', '')
    toggle = source[source.index('\t\t<!-- Dark mode toggle -->'):source.index('\t\t<div id="wrapper"')]
    return '''<!DOCTYPE HTML>
<html lang="en" class="trail-log-page">
	<head>
		<title>%s - Garrett G. Craig</title>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
%s
		<link rel="stylesheet" href="assets/css/main.css" />
		<link rel="stylesheet" href="assets/css/darkmode.css" />
		<link rel="stylesheet" href="assets/css/trail-log.css?v=20" />
%s
		<link rel="icon" type="image/svg+xml" href="favicon.svg" />
		<noscript><link rel="stylesheet" href="assets/css/noscript.css" /></noscript>
		<style>
			.trail-entry h2 { scroll-margin-top: 6rem; }
			.trail-entry .dh-tabs a { border-bottom: 0; padding: 0.35rem 0.8rem; font-family: var(--font-ui); font-size: 0.95rem; white-space: nowrap; background: var(--color-surface); }
		</style>
		<script src="assets/js/darkmode.js"></script>
		<script type="application/ld+json">%s</script>
	</head>
	<body class="is-preload">
%s

%s		<div id="wrapper" class="divided">

			<section class="wrapper style1">
				<div class="inner">
					<header class="trail-entry-header">
						<h1>%s</h1>
						<p class="trail-meta">%s</p>
					</header>
					<article class="trail-entry">
%s
					</article>
				</div>
			</section>

%s''' % (esc(title), seo_block(title, description, ORIGIN + '/' + slug), css_links(),
         json.dumps(ld, ensure_ascii=False).replace('</', '<\\/'), nav_html(), toggle,
         esc(heading), esc(tagline), body, footer)


def build(check=False):
    sections = yaml.safe_load(DATA.read_text(encoding='utf-8'))['sections']
    topics = [s for s in sections if s.get('hub_only')]
    sections = [s for s in sections if not s.get('hub_only')]
    outputs = {ROOT / 'reading-lists.html': hub_page(sections, topics)}
    for section in sections:
        outputs[ROOT / (section['id'] + '.html')] = section_page(section, sections)
    if check:
        stale = [p.name for p, text in outputs.items() if not p.exists() or p.read_text(encoding='utf-8') != text]
        if stale:
            raise SystemExit('Need rebuilding: %s. Run python scripts/build_reading_lists.py' % ', '.join(stale))
        print('Reading list pages are current.')
        return
    for path, text in outputs.items():
        path.write_text(text, encoding='utf-8')
    print('Built %d reading list pages.' % len(outputs))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    build(parser.parse_args().check)

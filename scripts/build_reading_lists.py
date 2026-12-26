#!/usr/bin/env python3
"""Build reading-lists.html from data/reading-lists.yaml.

The page links to the Nature Books lists on Bookshop.org. Those links earn a
commission, so they carry rel="sponsored" and the page opens with a disclosure.

Run after editing the data: python scripts/build_reading_lists.py
Use --check in CI to require the committed page to match the data.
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
PAGE = ROOT / 'reading-lists.html'
LIST_URL = 'https://bookshop.org/lists/'
TITLE = 'Reading Lists: Authors Like, Books Like and Books Set In'
DESCRIPTION = ('What to read next: authors like Louise Penny, Emily Henry and Stephen King, books like Project Hail '
               'Mary and Into Thin Air, and books set in ten states.')


def esc(text):
    return html.escape(str(text), quote=True)


def list_items(lists):
    return '<ul class="gear-list">\n%s\n</ul>' % '\n'.join(
        '<li><span class="gear-name"><a href="%s%s" rel="sponsored noopener">%s</a></span>'
        '<p class="gear-note">%s</p></li>' % (LIST_URL, esc(i['list']), esc(i['title']), esc(i['note']))
        for i in lists)


def section_lists(section):
    return section.get('lists') or [i for group in section['groups'] for i in group['lists']]


def section_html(section):
    parts = ['<h2 id="%s">%s</h2>' % (section['id'], esc(section['title'])), '<p>%s</p>' % esc(section['intro'])]
    if 'lists' in section:
        parts.append(list_items(section['lists']))
    for group in section.get('groups', []):
        parts.append('<h3>%s</h3>\n%s' % (esc(group['title']), list_items(group['lists'])))
    return '\n'.join(parts)


def page(data):
    sections = data['sections']
    lists = [i for s in sections for i in section_lists(s)]
    ld = {'@context': 'https://schema.org', '@type': 'ItemList', 'name': 'Reading lists', 'itemListElement': [
        {'@type': 'ListItem', 'position': n, 'name': i['title'], 'url': LIST_URL + i['list']}
        for n, i in enumerate(lists, 1)]}
    # Borrow the footer and scripts from a hand-authored page so the site chrome stays in one place.
    source = (ROOT / 'disclosure.html').read_text(encoding='utf-8')
    footer = source[source.index('\t\t\t<footer class="wrapper'):]
    footer = footer.replace('\t\t\t<script src="assets/js/trail-map.js?v=20"></script>\n', '')
    toggle = source[source.index('\t\t<!-- Dark mode toggle -->'):source.index('\t\t<div id="wrapper"')]
    body = '\n'.join([
        '<p class="gear-disclosure">These links go to my Nature Books shop on Bookshop.org, which supports independent '
        'bookstores. If you buy through one, I earn a commission at no extra cost to you. '
        '<a href="disclosure.html">How this works</a>.</p>',
        '<ul class="dh-tabs">%s</ul>' % ''.join(
            '<li><a href="#%s">%s</a></li>' % (s['id'], esc(s['id'].replace('-', ' ').capitalize())) for s in sections),
        '\n'.join(section_html(s) for s in sections),
        '<h2>Field guides</h2>',
        '<p>For books on birds, wildflowers, trees and wildlife where you live, see the '
        '<a href="knowki/field-guides">field guides by state</a>.</p>'])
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
						<h1>Reading Lists</h1>
						<p class="trail-meta">What to read next, by author, by book and by place</p>
					</header>
					<article class="trail-entry">
%s
					</article>
				</div>
			</section>

%s''' % (esc(TITLE), seo_block(TITLE, DESCRIPTION, ORIGIN + '/reading-lists'), css_links(),
         json.dumps(ld, ensure_ascii=False).replace('</', '<\\/'), nav_html(), toggle, body, footer)


def build(check=False):
    text = page(yaml.safe_load(DATA.read_text(encoding='utf-8')))
    if check:
        if not PAGE.exists() or PAGE.read_text(encoding='utf-8') != text:
            raise SystemExit('reading-lists.html needs rebuilding. Run python scripts/build_reading_lists.py')
        print('Reading lists page is current.')
        return
    PAGE.write_text(text, encoding='utf-8')
    print('Built reading-lists.html.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    build(parser.parse_args().check)

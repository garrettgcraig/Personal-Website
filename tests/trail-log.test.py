import importlib.util
import json
import math
from pathlib import Path
import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('trail_builder', ROOT / 'scripts/build_trail_log.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)

class TrailLogTests(unittest.TestCase):
    def test_observation_maps_load_assets_without_claiming_gpx(self):
        html, has_map = builder.preprocess_directives('[[observations:data/inat-big-seki.json]]')
        self.assertTrue(has_map)
        self.assertIn('data-inat="data/inat-big-seki.json"', html)
        self.assertNotIn('data-gpx', html)
        self.assertIn('trail-observation-map', html)

    def test_gpx_directive_still_keeps_its_overlay(self):
        html, has_map = builder.preprocess_directives('[[map:track.gpx|inat:obs.json]]')
        self.assertTrue(has_map)
        self.assertIn('data-gpx="track.gpx"', html)
        self.assertIn('data-inat="obs.json"', html)

    def test_directive_attributes_escape_quotes(self):
        html, _ = builder.preprocess_directives('[[observations:file" onmouseover="bad]]')
        self.assertIn('&quot;', html)
        self.assertNotIn(' onmouseover="', html)

    def test_daily_route_directive_and_escaping(self):
        markup, has_map = builder.preprocess_directives('[[daymap:route.geojson|inat:obs.json|day:2026-07-04]]')
        self.assertTrue(has_map)
        self.assertIn('data-route="route.geojson"', markup)
        self.assertIn('data-day="2026-07-04"', markup)
        self.assertIn('data-inat="obs.json"', markup)
        markup, _ = builder.preprocess_directives('[[daymap:bad"path|day:bad"day]]')
        self.assertIn('&quot;', markup)

    def test_daily_routes_are_continuous_and_match_the_itinerary(self):
        routes = json.loads((ROOT / 'data/big-seki-routes.geojson').read_text())['features']
        snapshot = json.loads((ROOT / 'data/inat-big-seki.json').read_text())
        self.assertEqual([f['properties']['day'] for f in routes], [d['date'] for d in snapshot['days']])
        for i, feature in enumerate(routes):
            props = feature['properties']
            pts = feature['geometry']['coordinates']
            self.assertGreater(len(pts), 2)
            for a, b in zip(pts, pts[1:]):
                # No straight cross-country shortcuts or joins across missing data.
                self.assertLess(math.hypot((a[0]-b[0])*89000, (a[1]-b[1])*111200), 30)
            if i:
                self.assertEqual(props['start'], routes[i-1]['properties']['end'])
            if i < 14:
                self.assertEqual(props['camp'], snapshot['overnight_stops'][i]['name'])
        self.assertFalse(routes[7]['properties']['camp_uncertain'])
        self.assertIsNone(routes[-1]['properties']['camp'])

    def test_snapshot_dates_precision_and_counts_are_consistent(self):
        data = json.loads((ROOT / 'data/inat-big-seki.json').read_text())
        obs = data['observations']
        self.assertEqual(len(obs), 594)
        self.assertEqual(len(set(o['id'] for o in obs)), 594)
        self.assertEqual(len(data['days']), 15)
        self.assertEqual(sum(d['count'] for d in data['days']), 594)
        for o in obs:
            self.assertLessEqual(o['accuracy_m'], 500)
            self.assertTrue(36.4 < o['lat'] < 37.2 and -118.7 < o['lng'] < -118.3)
            self.assertEqual(o['day'], datetime.fromisoformat(o['time']).astimezone(ZoneInfo('America/Los_Angeles')).date().isoformat())
        for day in data['days']:
            group = [o for o in obs if o['day'] == day['date']]
            self.assertEqual(len(group), day['count'])
            self.assertEqual(group[0]['id'], day['first_id'])
            self.assertEqual(group[-1]['id'], day['last_id'])

class TrailNavTests(unittest.TestCase):
    nav = builder.trail_nav

    def test_miles_prefer_the_summary_then_day_notes_then_tracks(self):
        body = '## Day 1 · May 1\n\n**Approx. distance:** about 7.5 miles.\n\n## Day 2 · May 2\n\n**Approx. distance:** about 4 miles.\n\n## Along the way\n'
        self.assertEqual(self.nav.trip_stats({'summary': 'Two days, about 12 miles.'}, body, []), (2, 12))
        self.assertEqual(self.nav.trip_stats({'summary': 'Two days.'}, body, []), (2, 12))
        line = [(34.0, -119.0), (35.0, -119.0)]
        self.assertEqual(self.nav.trip_stats({'summary': 'One day.'}, '## Day 1: Up\n', [line]), (1, 69))

    def test_a_whole_trail_line_replaces_partial_tracks_and_states_no_miles(self):
        body = '[[daymap:data/jmt-route.geojson|day:all]]\n\n## Day 1 · August 23\n\n[[map:trail-log/gpx/eastern-sierra-2024-day1.gpx]]\n'
        lines = self.nav.read_lines(body, str(ROOT))
        self.assertEqual(len(lines), 1)
        self.assertEqual(self.nav.trip_stats({'summary': 'The full trail.'}, body, lines), (1, 0))
        self.assertEqual(self.nav.short_title('John Muir Trail — August–September 2024'), 'John Muir Trail')

    def test_day_headings_get_ids_and_other_headings_do_not(self):
        html, days = self.nav.add_day_ids('<h2>Day 1 · May 1: A &amp; B</h2><h2>Along the way</h2>')
        self.assertIn('<h2 id="day-1">Day 1', html)
        self.assertIn('<h2>Along the way</h2>', html)
        self.assertEqual(days, [(1, 'Day 1 · May 1: A &amp; B')])
        self.assertIn('title="Day 1 · May 1: A &amp; B"', self.nav.day_bar(days, False))

    def test_titles_lose_only_a_trailing_month(self):
        self.assertEqual(self.nav.short_title('Isle Royale — May 2023'), 'Isle Royale')
        self.assertEqual(self.nav.short_title('San Raf — Nira to Mission Pine Spring'), 'San Raf — Nira to Mission Pine Spring')

    def test_index_lists_every_trip_with_a_region_filter_and_a_route(self):
        entries = json.loads((ROOT / 'data/trail-log.json').read_text())['entries']
        routes = json.loads((ROOT / 'data/trail-routes.json').read_text())
        page = (ROOT / 'trail-log.html').read_text()
        for entry in entries:
            self.assertIn('data-trip="%s"' % entry['slug'], page)
            self.assertIn('<button type="button" data-region="%s"' % self.nav.region_id(entry['region']), page)
            self.assertIn(entry['slug'], routes)

    def test_neighbor_links_skip_a_missing_side(self):
        entry = {'url': 'a.html', 'cover': 'a.jpg', 'title': 'A', 'date': '2025-01-01'}
        html = self.nav.trip_links(None, entry)
        self.assertIn('Older trip', html)
        self.assertNotIn('Newer trip', html)


class GearTests(unittest.TestCase):
    def setUp(self):
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        import gear
        self.gear = gear
        self.catalog = gear.validate([
            {'id': 'tent', 'name': 'Tent 1', 'brand': 'Co', 'category': 'shelter', 'weight_oz': 28,
             'verdict': 'Good.', 'page': True,
             'links': [{'retailer': 'REI', 'url': 'https://www.rei.com/x', 'program': 'avantlink'},
                       {'retailer': 'Co', 'url': 'https://co.example/x'}]},
            {'id': 'filter', 'name': 'Squeeze', 'brand': 'F', 'category': 'water',
             'links': [{'retailer': 'F', 'url': 'https://f.example/x'}]},
        ])

    def test_affiliate_links_are_sponsored_and_plain_links_are_not(self):
        row = self.gear.buy_row(self.catalog['tent'])
        self.assertIn('href="https://www.rei.com/x" target="_blank" rel="sponsored noopener"', row)
        self.assertIn('href="https://co.example/x" target="_blank" rel="noopener"', row)
        self.assertTrue(self.gear.needs_disclosure(row))
        self.assertFalse(self.gear.needs_disclosure(self.gear.buy_row(self.catalog['filter'])))

    def test_inline_mentions_prefer_the_gear_page(self):
        out = self.gear.inline_sub('my [[gear:tent|tent]] and [[gear:filter|filter]]', self.catalog)
        self.assertIn('<a class="gear-mention" href="gear-tent.html">tent</a>', out)
        self.assertIn('href="https://f.example/x"', out)

    def test_catalog_mentions_link_to_gear_pages_or_index_rows(self):
        item = dict(self.catalog['tent'], verdict='Pairs with a [[gear:filter|filter]] & more.',
                    review='**Bold** [[gear:filter|one]].', photo='a.jpg', photo_caption='By the [[gear:tent|tent]].')
        html = self.gear.gear_page_body(item, [], str, self.catalog)
        self.assertIn('<a class="gear-mention" href="gear.html#filter">filter</a> &amp; more.', html)
        self.assertIn('<strong>Bold</strong> <a class="gear-mention" href="gear.html#filter">one</a>', html)
        self.assertIn('alt="By the tent."', html)
        self.assertIn('By the <a class="gear-mention" href="gear-tent.html">tent</a>.</figcaption>', html)
        self.assertEqual(self.gear.product_ld(item, 'u', 'o')['review']['reviewBody'], 'Pairs with a filter & more.')
        self.assertIn('<li id="filter">', self.gear.gear_index_body(self.catalog, {}))

    def test_catalog_mentions_of_unknown_gear_fail(self):
        with self.assertRaises(self.gear.GearError):
            self.gear.validate([{'id': 'a', 'name': 'x', 'brand': 'y', 'category': 'shelter', 'verdict': '[[gear:nope|x]]'}])

    def test_unknown_gear_fails_the_build(self):
        with self.assertRaises(self.gear.GearError):
            self.gear.inline_sub('[[gear:nope|x]]', self.catalog)
        with self.assertRaises(self.gear.GearError):
            self.gear.entry_gear({'gear': ['nope']}, self.catalog)

    def test_catalog_validation(self):
        bad = [
            [{'id': 'A b', 'name': 'x', 'brand': 'y', 'category': 'shelter'}],
            [{'id': 'a', 'name': 'x', 'brand': 'y', 'category': 'boats'}],
            [{'id': 'a', 'name': 'x', 'brand': 'y', 'category': 'shelter', 'page': True}],
            [{'id': 'a', 'name': 'x', 'brand': 'y', 'category': 'shelter', 'links': [{'retailer': 'r', 'url': 'http://x'}]}],
        ]
        for raw in bad:
            with self.assertRaises(self.gear.GearError):
                self.gear.validate(raw)

    def test_pack_list_groups_by_category_with_notes_and_total(self):
        carried = self.gear.entry_gear({'gear': ['filter', {'id': 'tent', 'note': 'Windy.'}]}, self.catalog)
        html = self.gear.pack_list(carried)
        self.assertLess(html.index('Shelter'), html.index('Water'))
        self.assertIn('Windy.', html)
        self.assertIn('Listed items: 1 lb 12 oz', html)

    def test_markdown_affiliate_links_get_sponsored(self):
        out = self.gear.mark_affiliate_links('<a href="https://bookshop.org/a/1/2">b</a> <a href="https://inaturalist.org">i</a>')
        self.assertIn('rel="sponsored noopener"', out)
        self.assertIn('<a href="https://inaturalist.org">', out)

    def test_gear_page_renders_extra_photos_after_the_review(self):
        item = dict(self.catalog['tent'], verdict='Good.', review='Body text.', photo='a.jpg',
                    more_photos=[{'src': 'b.jpg', 'caption': 'Second shot.'}])
        html = self.gear.gear_page_body(item, [], str, self.catalog)
        self.assertLess(html.index('a.jpg'), html.index('Body text.'))
        self.assertLess(html.index('Body text.'), html.index('b.jpg'))
        self.assertIn('<figcaption>Second shot.</figcaption>', html)

    def test_gear_page_puts_buy_buttons_above_the_photo_and_review(self):
        item = dict(self.catalog['tent'], verdict='Good.', review='Body text.', photo='a.jpg')
        html = self.gear.gear_page_body(item, [], str, self.catalog)
        self.assertLess(html.index('gear-buy-box'), html.index('a.jpg'))
        self.assertLess(html.index('gear-buy-box'), html.index('Body text.'))
        self.assertEqual(html.count('gear-buy-primary'), 2)  # top box and "Where to buy"

    def test_photo_row_keeps_captions_and_aspect_ratios(self):
        body, _ = builder.preprocess_directives('[[photos:a.jpg|Lake|1024x512||https://x.test/b.jpg|Peak|512x1024]]')
        self.assertIn('--ratio:2.000', body)
        self.assertIn('--ratios:2.500', body)
        self.assertIn('src="https://x.test/b.jpg" alt="Peak" width="512" height="1024"', body)
        self.assertIn('<figcaption>Lake</figcaption>', body)
        with self.assertRaises(ValueError):
            builder.preprocess_directives('[[photos:a.jpg|No size]]')

    def test_hosted_photos_keep_their_own_url_in_structured_data(self):
        item = dict(self.catalog['tent'], verdict='Good.', photo='https://x.test/a.jpg')
        self.assertEqual(self.gear.product_ld(item, 'u', 'https://o.test')['image'], 'https://x.test/a.jpg')
        item['photo'] = 'a.jpg'
        self.assertEqual(self.gear.product_ld(item, 'u', 'https://o.test')['image'], 'https://o.test/a.jpg')

    def test_gear_index_shows_a_thumbnail_only_for_items_with_a_photo(self):
        catalog = {k: dict(v) for k, v in self.catalog.items()}
        catalog['tent']['photo'] = 'a.jpg'
        self.assertEqual(self.gear.gear_index_body(catalog, {}).count('gear-thumb'), 1)

    def test_amazon_links_need_a_tag_and_carry_the_associates_statement(self):
        item = self.gear.validate([{'id': 'pad', 'name': 'Pad', 'brand': 'T', 'category': 'sleep',
                                    'links': [{'retailer': 'REI', 'url': 'https://www.rei.com/x'},
                                              {'program': 'amazon', 'asin': 'B0D92WR5YM', 'label': 'newer model'}]}])['pad']
        self.assertNotIn('amazon', self.gear.buy_row(item, amazon_tag=''))
        row = self.gear.buy_row(item, amazon_tag='test-20')
        self.assertIn('href="https://www.amazon.com/dp/B0D92WR5YM?tag=test-20" target="_blank" rel="sponsored nofollow noopener"', row)
        self.assertIn('Shop Amazon (newer model)', row)
        self.assertIn(self.gear.AMAZON_NOTE, self.gear.disclosure_line(row))
        self.assertNotIn('Amazon', self.gear.disclosure_line(self.gear.buy_row(item, amazon_tag='')))
        with self.assertRaises(self.gear.GearError):
            self.gear.validate([{'id': 'x', 'name': 'X', 'brand': 'B', 'category': 'sleep',
                                 'links': [{'program': 'amazon', 'asin': 'nope'}]}])

    def test_every_built_page_with_a_sponsored_link_has_the_disclosure(self):
        for page in list(ROOT.glob('trail-*.html')) + list(ROOT.glob('gear*.html')):
            text = page.read_text()
            if 'rel="sponsored' in text:
                self.assertIn('gear-disclosure', text, page.name)


if __name__ == '__main__':
    unittest.main()

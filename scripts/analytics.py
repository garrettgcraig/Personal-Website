#!/usr/bin/env python3
"""Cloudflare Web Analytics tag, on every page of the site.

The page generators import add_tag(). For hand-authored pages, run this script
after adding one: python scripts/analytics.py
Use --check in CI to require the tag on every page.

The token is public: it only tells Cloudflare which site a visit belongs to.
Cloudflare's script drops query strings and #fragments but sends the page path,
so pages whose path holds a secret belong in EXCLUDE.
"""
import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOKEN = '3fac8d3b2d3b46c5bf5f229a09407e2c'
START, END = '<!-- ANALYTICS -->', '<!-- /ANALYTICS -->'

# "spa": false counts page loads only. Otherwise each jump to a #section and each
# SeedFinder search (which rewrites the address) would count as another view.
TAG = (START + '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" '
       'data-cf-beacon=\'{"token": "%s", "spa": false}\'></script>' % TOKEN + END)

EXCLUDE = {
    'google2a2e143b7bab9c48.html',  # Search Console verification file, not a page
    'justaphone/unlock.html',  # served at /justaphone/unlock/<secret>
}


def add_tag(text):
    """Put the tag just before </body>, replacing an earlier copy."""
    text = re.sub(r'[ \t]*' + re.escape(START) + r'.*?' + re.escape(END) + r'\n?', '', text, flags=re.S)
    head, body_end, tail = text.rpartition('</body>')
    if not body_end:  # wildlife-crossings/ leaves out the optional closing tags
        return text.rstrip('\n') + '\n' + TAG + '\n'
    line_start = head.rfind('\n') + 1
    indent = head[line_start:]
    if indent.strip():
        return head + TAG + '\n' + body_end + tail
    return head[:line_start] + indent + TAG + '\n' + indent + body_end + tail


def pages():
    listed = subprocess.run(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '*.html'],
                            cwd=ROOT, check=True, capture_output=True, text=True).stdout
    return sorted(name for name in listed.split('\0') if name and (ROOT / name).exists())


def main(check=False):
    stale = []
    for name in pages():
        path = ROOT / name
        text = path.read_bytes().decode('utf-8')
        if name in EXCLUDE:
            if START in text or 'cloudflareinsights' in text:
                raise SystemExit(name + ' must not carry the analytics tag.')
            continue
        tagged = add_tag(text)
        if tagged != text:
            stale.append(name)
            if not check:
                path.write_bytes(tagged.encode('utf-8'))
    if check and stale:
        raise SystemExit('Pages missing the current analytics tag: ' + ', '.join(stale)
                         + '\nRun python scripts/analytics.py')
    print('Analytics tag is current on every page.' if check else 'Tagged %d pages.' % len(stale))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    main(parser.parse_args().check)

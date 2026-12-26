"""
flickr_to_json.py

Fetches photos from one or more Flickr albums and outputs a photos.json
file for use in the garrettgcraig.com gallery.

Usage:
    python flickr_to_json.py

Output:
    photos.json — keyed by album theme, each entry has title, description,
                  and image URLs in multiple sizes.

Requirements:
    pip install requests python-dotenv

Setup:
    Create a .env file in the same directory as this script (already in .gitignore):
        FLICKR_API_KEY=your_api_key_here

    That is enough while anyone may download your originals on Flickr. If
    downloads are restricted, Flickr hides the larger sizes from anonymous
    callers, so also sign in (read-only) with:
        python3 scripts/flickr_by_date.py auth
    which needs FLICKR_API_SECRET and saves FLICKR_OAUTH_TOKEN and
    FLICKR_OAUTH_TOKEN_SECRET. The weekly GitHub refresh reads the same names
    from the repository's Actions secrets.
"""

import requests
import json
import os
import sys

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass  # dotenv optional; falls back to environment variables

from flickr_by_date import read_env, signed_get

# ── Config ────────────────────────────────────────────────────────────────────

ENV = read_env()
API_KEY = ENV.get("FLICKR_API_KEY")
if not API_KEY:
    print("✗ FLICKR_API_KEY not set. Add it to a .env file or export it as an environment variable.")
    sys.exit(1)

# All three together sign in; none of them means anonymous, public-only calls.
SIGN_IN_KEYS = ("FLICKR_API_SECRET", "FLICKR_OAUTH_TOKEN", "FLICKR_OAUTH_TOKEN_SECRET")
SIGNED_IN = all(ENV.get(k) for k in SIGN_IN_KEYS)
if ENV.get("FLICKR_OAUTH_TOKEN") and not SIGNED_IN:
    print("✗ Flickr sign-in is incomplete. Missing: " + ", ".join(k for k in SIGN_IN_KEYS if not ENV.get(k)))
    sys.exit(1)

USER_ID = "38099003@N00"  # flickr.com/photos/ggc

# Add more albums here as you create them on Flickr.
# Key = theme label used on the website, Value = Flickr album (photoset) ID.
ALBUMS = {
    "highlights": "72177720329241105",
    "wildlife":   "72177720333803341",
    "macro":      "72177720333800335",
    "landscapes": "72177720333827079",
    "flora":      "72177720333815438",
}

# Number of photos to pull per album (max 500)
PHOTOS_PER_ALBUM = 50

# Flickr image size suffix to use as the main display image.
# Options (largest to smallest):
#   "url_o"  — original (can be huge)
#   "url_k"  — 2048px
#   "url_h"  — 1600px  ← good for full-screen display
#   "url_l"  — 1024px  ← good for gallery thumbnails
#   "url_c"  — 800px
#   "url_z"  — 640px
#   "url_m"  — 240px   ← thumbnail
DISPLAY_SIZE = "url_h"
THUMB_SIZE   = "url_z"

BASE_URL = "https://api.flickr.com/services/rest/"

# ── Helpers ───────────────────────────────────────────────────────────────────

def flickr_get(method, extra_params, signed=False):
    params = {
        "method":         method,
        "format":         "json",
        "nojsoncallback": 1,
        **extra_params,
    }
    if signed:
        r = signed_get(BASE_URL, ENV, params, ENV["FLICKR_OAUTH_TOKEN"], ENV["FLICKR_OAUTH_TOKEN_SECRET"])
    else:
        r = requests.get(BASE_URL, params={"api_key": API_KEY, **params}, timeout=15)
        r.raise_for_status()
    data = r.json()
    if data.get("stat") != "ok":
        raise RuntimeError(f"Flickr API error: {data.get('message', data)}")
    return data


def get_album_info(photoset_id):
    data = flickr_get("flickr.photosets.getInfo", {
        "photoset_id": photoset_id,
        "user_id":     USER_ID,
    })
    info = data["photoset"]
    return {
        "title":       info["title"]["_content"],
        "description": info["description"]["_content"],
    }


def get_album_photos(photoset_id, per_page=50):
    """Returns list of photo dicts with URLs and metadata."""
    extras = ",".join([
        DISPLAY_SIZE, THUMB_SIZE,
        "url_o", "url_k", "url_l", "url_m",  # fetch all common sizes
        "o_dims",  # pixel size of the original, for choosing print sizes
        "title", "description",
        "date_taken", "geo",
        "tags",
    ])
    query = {
        "photoset_id": photoset_id,
        "user_id":     USER_ID,
        "extras":      extras,
        "per_page":    per_page,
        "page":        1,
    }
    # The anonymous call decides which photos appear, because it can only see
    # public ones. A signed-in call also returns private photos, so it is used
    # only to fill in the sizes of photos already on that list.
    public = flickr_get("flickr.photosets.getPhotos", query)["photoset"]["photo"]
    if SIGNED_IN:
        mine = flickr_get("flickr.photosets.getPhotos",
                          {**query, "per_page": 500, "privacy_filter": 1}, signed=True)
        details = {p["id"]: p for p in mine["photoset"]["photo"]}
        public = [details.get(p["id"], p) for p in public]

    photos = []
    for p in public:
        # Pick best available display URL
        display_url = (
            p.get(DISPLAY_SIZE) or
            p.get("url_k") or
            p.get("url_l") or
            p.get("url_c") or
            p.get("url_z")
        )
        thumb_url = p.get(THUMB_SIZE) or p.get("url_m")

        if not display_url:
            print(f"  ⚠ Skipping photo {p['id']} — no usable URL found")
            continue

        # Shape of the photo: the display size, or the largest one Flickr made.
        shape = next((z for z in (DISPLAY_SIZE[4:], "k", "l", "o", "z") if p.get(f"width_{z}")), None)
        # Longest side of the original in pixels, or None if Flickr won't say.
        original = [int(p.get(k) or 0) for k in ("width_o", "height_o", "o_width", "o_height")]

        photos.append({
            "id":          p["id"],
            "title":       p.get("title", ""),
            "description": p.get("description", {}).get("_content", "") if isinstance(p.get("description"), dict) else "",
            "date_taken":  p.get("datetaken", ""),
            "tags":        p.get("tags", ""),
            "display_url": display_url,
            "thumb_url":   thumb_url,
            "flickr_url":  f"https://www.flickr.com/photos/{USER_ID}/{p['id']}",
            "width":       int(p[f"width_{shape}"]) if shape else None,
            "height":      int(p[f"height_{shape}"]) if shape else None,
            "print_px":    max(original) or None,
        })

    return photos


# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    output = {}
    print("Signed in to Flickr" if SIGNED_IN else "Not signed in to Flickr: public sizes only")

    for theme, photoset_id in ALBUMS.items():
        print(f"\nFetching album: {theme} (ID: {photoset_id})")

        try:
            info   = get_album_info(photoset_id)
            photos = get_album_photos(photoset_id, per_page=PHOTOS_PER_ALBUM)
        except Exception as e:
            print(f"  ✗ Failed: {e}")
            sys.exit(1)

        print(f"  ✓ {len(photos)} photos retrieved from '{info['title']}'")
        sharp = sum(max(p["width"] or 0, p["height"] or 0) >= 1600 for p in photos)
        sized = sum(p["print_px"] is not None for p in photos)
        print(f"    {sharp} at 1600px, original size known for {sized}")

        output[theme] = {
            "album_title":       info["title"],
            "album_description": info["description"],
            "photos":            photos,
        }

    # Without the originals' sizes, no print could be sold on the site.
    if SIGNED_IN and not any(p["print_px"] for a in output.values() for p in a["photos"]):
        print("\n✗ Flickr gave no original sizes. Leaving photos.json as it is.")
        sys.exit(1)

    out_path = "photos.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    print(f"\n✓ Saved {out_path}")
    total = sum(len(v["photos"]) for v in output.values())
    print(f"  {total} photos across {len(output)} album(s)")


if __name__ == "__main__":
    main()

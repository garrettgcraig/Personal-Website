#!/usr/bin/env python3
"""Build data/refuges.geojson, the tracker's national wildlife refuge layer.

Source: the U.S. Fish and Wildlife Service "FWS National Realty Boundaries, Simplified" layer, which
maps the land the Service holds an interest in (not the larger approved acquisition boundaries).

  https://services.arcgis.com/QVENGdaPbd4LUkLV/arcgis/rest/services/FWSInterest_Simplified_Authoritative/FeatureServer/0/query
  ?where=RSL_TYPE='NWR'&outFields=ORGNAME,INTTYPE1,SUM_GISACRES&outSR=4326&f=geojson&geometryPrecision=5&maxAllowableOffset=0.0002
  (page with resultRecordCount and resultOffset, then join the pages' features into one file)

State outlines come from the us-atlas npm package (states-10m.json).

    pip install shapely pyproj
    python3 scripts/build_refuges.py REFUGES.geojson states-10m.json
    python3 scripts/build_lands_containment.py

The layer has one row per refuge and kind of interest. Rows of one refuge become one unit. Easements on
private land are left out, except for refuges that are mostly easement (many small lakes in North Dakota),
where the easement is the refuge.
"""
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from pyproj import Geod
from shapely import transform
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "refuges.geojson"
NOT_REFUGES = {"KOFA ADMINISTRATIVE SITE"}   # filed as refuges in the source
EASEMENT_SHARE = 0.25     # leave easements out once other land is at least this share of them
MAX_TOLERANCE_M = 400     # outline simplification for the largest parts; small parts get less
MIN_PART_SQM = 20_000     # smaller parts and holes are dropped, except a unit's largest part
MIN_PART_SHARE = 0.00004  # and so are parts below this share of a very large refuge
MIN_STATE_SHARE = 0.02    # a state is listed when it holds this share of a refuge
SQM_PER_ACRE = 4046.8564224
GEOD = Geod(ellps="WGS84")
# Islands too far from any state in us-atlas, by FWS name.
ISLANDS = {"BAKER ISLAND", "HOWLAND ISLAND", "JARVIS ISLAND", "JOHNSTON ATOLL", "KINGMAN REEF",
           "MIDWAY ATOLL", "NAVASSA ISLAND", "PALMYRA ATOLL", "WAKE ATOLL"}
FIPS = dict(zip(
    "01 02 04 05 06 08 09 10 11 12 13 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 "
    "41 42 44 45 46 47 48 49 50 51 53 54 55 56 60 66 69 72 78".split(),
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK "
    "OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI".split()))
WORDS = {"UL": "UL", "ACE": "ACE", "DESOTO": "DeSoto", "MCFADDIN": "McFaddin", "MCKAY": "McKay",
         "MCLEAN": "McLean", "MCNARY": "McNary", "MCKINNEY": "McKinney", "D'ARBONNE": "D'Arbonne",
         "KIRTLANDS": "Kirtland's", "KELLYS": "Kelly's", "AND": "and", "OF": "of", "THE": "the",
         "AT": "at", "FOR": "for", "DEL": "del", "DE": "de", "DES": "des"}


def title(name):
    words = [WORDS.get(w, w if re.fullmatch(r"([A-Z]\.)+", w) else "-".join(p.capitalize() for p in w.split("-")))
             for w in name.split()]
    words = ['"Ding"' if w.upper() == '"DING"' else w for w in words]
    words[0] = words[0][0].upper() + words[0][1:]
    return " ".join(words)


def area_sqm(geom):
    return abs(GEOD.geometry_area_perimeter(geom)[0])


def polygons(geom):
    if geom.geom_type == "Polygon":
        return [geom]
    return [p for g in getattr(geom, "geoms", []) for p in polygons(g)]


def simplify(part):
    """Simplify one polygon in meters around its own latitude, which works from Guam to Alaska."""
    k = np.array([math.cos(math.radians(part.centroid.y)) * 111_320, 111_320])
    tolerance = min(MAX_TOLERANCE_M, math.sqrt(area_sqm(part)) / 12)
    out = transform(transform(part, lambda xy: xy * k).simplify(tolerance), lambda xy: np.round(xy / k, 4))
    return polygons(make_valid(out)) or [part]


def load_states(path):
    """Decode the us-atlas TopoJSON."""
    topo = json.loads(Path(path).read_text())
    scale, shift = np.array(topo["transform"]["scale"]), np.array(topo["transform"]["translate"])
    arcs = [np.cumsum(np.array(a), axis=0) * scale + shift for a in topo["arcs"]]

    def ring(ids):
        pieces = [arcs[i] if i >= 0 else arcs[~i][::-1] for i in ids]
        return np.concatenate([pieces[0]] + [p[1:] for p in pieces[1:]])

    codes, geoms = [], []
    for g in topo["objects"]["states"]["geometries"]:
        if g["id"] not in FIPS:
            continue
        polys = [g["arcs"]] if g["type"] == "Polygon" else g["arcs"]
        codes.append(FIPS[g["id"]])
        geoms.append(make_valid(MultiPolygon([Polygon(ring(p[0]), [ring(h) for h in p[1:]]) for p in polys])))
    return codes, geoms


def states_of(geom, codes, geoms, tree):
    share = {codes[i]: geoms[i].intersection(geom).area for i in tree.query(geom)}
    total = sum(share.values())
    listed = [c for c in sorted(share, key=share.get, reverse=True) if total and share[c] / total >= MIN_STATE_SHARE]
    return "/".join(listed) or codes[tree.nearest(geom)]   # offshore: the nearest state


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    rows, source_acres = defaultdict(list), defaultdict(float)
    for f in json.loads(Path(sys.argv[1]).read_text())["features"]:
        if f["properties"]["ORGNAME"] not in NOT_REFUGES and f["geometry"]:
            rows[f["properties"]["ORGNAME"]].append((f["properties"]["INTTYPE1"], make_valid(shape(f["geometry"]))))
            if f["properties"]["INTTYPE1"] != "E":
                source_acres[f["properties"]["ORGNAME"]] += f["properties"].get("SUM_GISACRES") or 0
    codes, geoms = load_states(sys.argv[2])
    tree = STRtree(geoms)
    features = []
    for org in sorted(rows):
        held = [g for kind, g in rows[org] if kind != "E"]
        easements = [g for kind, g in rows[org] if kind == "E"]
        if sum(map(area_sqm, held)) < EASEMENT_SHARE * sum(map(area_sqm, easements)):
            held += easements
        parts = sorted(polygons(unary_union(held)), key=area_sqm, reverse=True)
        # The source has no acreage for some rows, and a simplified download loses tiny islands.
        acres = max(sum(map(area_sqm, parts)) / SQM_PER_ACRE, source_acres[org])
        min_part = max(MIN_PART_SQM, MIN_PART_SHARE * sum(map(area_sqm, parts)))
        parts = [parts[0]] + [p for p in parts[1:] if area_sqm(p) >= min_part]
        parts = [Polygon(p.exterior, [h for h in p.interiors if area_sqm(Polygon(h)) >= min_part]) for p in parts]
        state = "US islands" if org.replace(" NATIONAL WILDLIFE REFUGE", "") in ISLANDS \
            else states_of(MultiPolygon(parts), codes, geoms, tree)
        if state.startswith("AK"):   # keep the Aleutians in one piece across the 180th meridian
            parts = [transform(p, lambda xy: xy - [360, 0]) if p.bounds[0] > 0 else p for p in parts]
        out = [q for p in parts for q in simplify(p)]
        features.append({"type": "Feature", "properties": {
            "name": title(org), "acres": round(acres, 1) if acres < 10 else round(acres), "state": state, "type": "refuge",
        }, "geometry": mapping(out[0] if len(out) == 1 else MultiPolygon(out))})
    OUT.write_text(json.dumps({"type": "FeatureCollection", "name": "refuges", "features": features},
                              separators=(",", ":"), ensure_ascii=False) + "\n")
    print(f"{OUT.relative_to(ROOT)}: {len(features)} refuges, {OUT.stat().st_size / 1e6:.2f} MB", file=sys.stderr)


if __name__ == "__main__":
    main()

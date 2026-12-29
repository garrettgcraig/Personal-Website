#!/usr/bin/env python3
"""
flickr_titles.py — Give unnamed Flickr photos a title and caption, keeping the
camera's file name (IMG_5345) in the caption so it can still be searched.

USAGE:
    # One time: let this script edit titles. Opens nothing by itself; it prints
    # a link to approve and asks for the code Flickr shows. The weekly website
    # refresh keeps its own read-only sign-in.
    python3 scripts/flickr_titles.py auth

    # Save every photo's current title and caption (public and private)
    python3 scripts/flickr_titles.py backup flickr-before.json

    # Preview, then write. titles.json: {"<photo id>": {"title": "...",
    #   "caption": "...", "file": "IMG_5345"}}. "caption" and "file" may be left out.
    python3 scripts/flickr_titles.py apply flickr-before.json titles.json
    python3 scripts/flickr_titles.py apply flickr-before.json titles.json --write

    # Put back what the backup holds, for photos this script changed
    python3 scripts/flickr_titles.py undo flickr-before.json --write

Titles you wrote yourself are never replaced: only blank titles and camera file
names are. Finished photos are logged beside the backup (.done), so a stopped
run carries on where it left off. Flickr allows 3,600 calls an hour, so this
goes at about one photo a second.
"""

import getpass
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path

import requests

from flickr_by_date import (ACCESS_TOKEN, AUTHORIZE, REQUEST_TOKEN, REST, read_env,
                            require, save_env, signed_get, signed_params)

TOKEN = "FLICKR_WRITE_TOKEN"
SECRET = "FLICKR_WRITE_TOKEN_SECRET"
CAMERA_NAME = re.compile(r"^_?(img|mg|dsc[nf]?|p|gopr|dji|pxl)?[_-]?\d[\d_-]*(\.\w{3,4})?$", re.I)
PAUSE = 1.1


def is_unnamed(title):
    title = title.strip()
    return not title or bool(CAMERA_NAME.match(title))


def new_text(before, entry):
    """(title, caption) to write, or None to leave the photo alone."""
    if not is_unnamed(before["title"]) or not entry.get("title", "").strip():
        return None
    name = entry.get("file") or before["title"].strip()
    old = before["description"].strip()
    parts = [entry.get("caption", "").strip(), old]
    if name and name.lower() not in old.lower():
        parts.append("Original file: " + name)
    return entry["title"].strip(), "\n\n".join(p for p in parts if p)


def call(env, method, post=False, **extra):
    extra = {"method": method, "format": "json", "nojsoncallback": "1", **extra}
    if post:
        params = signed_params("POST", REST, env, extra, env[TOKEN], env[SECRET])
        r = requests.post(REST, data=params, timeout=30)
        r.raise_for_status()
    else:
        r = signed_get(REST, env, extra, env[TOKEN], env[SECRET])
    data = r.json()
    if data.get("stat") != "ok":
        raise RuntimeError("Flickr: %s" % data.get("message", data))
    return data


def cmd_auth(env):
    for key, label in (("FLICKR_API_KEY", "Flickr app key"), ("FLICKR_API_SECRET", "Flickr app secret")):
        if not env.get(key):
            env[key] = getpass.getpass("%s (hidden as you paste): " % label).strip()
    require(env, "FLICKR_API_KEY", "FLICKR_API_SECRET")
    req = dict(urllib.parse.parse_qsl(signed_get(REQUEST_TOKEN, env, {"oauth_callback": "oob"}).text))
    print("\nOpen this link and approve editing, then copy the code Flickr shows:\n")
    print("  %s?oauth_token=%s&perms=write\n" % (AUTHORIZE, req["oauth_token"]))
    code = input("Code from Flickr: ").strip()
    acc = dict(urllib.parse.parse_qsl(signed_get(
        ACCESS_TOKEN, env, {"oauth_verifier": code}, req["oauth_token"], req["oauth_token_secret"]).text))
    save_env({"FLICKR_API_KEY": env["FLICKR_API_KEY"], "FLICKR_API_SECRET": env["FLICKR_API_SECRET"],
              TOKEN: acc["oauth_token"], SECRET: acc["oauth_token_secret"]})
    print("Signed in as %s, with editing allowed." % acc.get("username", "?"))


def cmd_backup(env, path):
    if Path(path).exists():
        sys.exit("%s already exists. Keep it: it may be the only copy of the old titles." % path)
    photos, page, pages = {}, 1, 1
    while page <= pages:
        data = call(env, "flickr.people.getPhotos", user_id="me", per_page="500", page=str(page),
                    extras="description,date_taken,tags,geo,machine_tags,url_z")["photos"]
        pages = int(data["pages"])
        for p in data["photo"]:
            photos[p["id"]] = {
                "title": p.get("title", ""), "description": p["description"]["_content"],
                "taken": p.get("datetaken", ""), "tags": p.get("tags", ""), "public": p.get("ispublic"),
                "lat": p.get("latitude"), "lon": p.get("longitude"), "thumb": p.get("url_z"),
            }
        page += 1
        time.sleep(PAUSE)
    Path(path).write_text(json.dumps(photos, indent=1, ensure_ascii=False))
    unnamed = sum(is_unnamed(p["title"]) for p in photos.values())
    print("%d photos saved to %s, %d of them unnamed." % (len(photos), path, unnamed))


def write_all(env, changes, log, write):
    """changes: {id: (title, caption, title expected on Flickr now)}"""
    for photo_id, (title, caption, _) in list(changes.items())[:None if write else 20]:
        if not write:
            print("%s  %s\n    %s" % (photo_id, title, caption.replace("\n", "\n    ")))
    if not write:
        print("\n%d photos would change. Add --write to do it." % len(changes))
        return
    done = skipped = 0
    with open(log, "a") as out:
        for photo_id, (title, caption, expected) in changes.items():
            now = call(env, "flickr.photos.getInfo", photo_id=photo_id)["photo"]["title"]["_content"]
            time.sleep(PAUSE)
            if now.strip() != expected.strip():
                skipped += 1
                print("  %s: title changed on Flickr since the backup, left alone" % photo_id)
                continue
            call(env, "flickr.photos.setMeta", post=True, photo_id=photo_id, title=title, description=caption)
            out.write(json.dumps({"id": photo_id, "title": title}) + "\n")
            out.flush()
            done += 1
            time.sleep(PAUSE)
    print("%d photos changed, %d left alone." % (done, skipped))


def read_log(log):
    if not log.exists():
        return {}
    rows = [json.loads(line) for line in log.read_text().splitlines() if line.strip()]
    return {r["id"]: r["title"] for r in rows}


def cmd_apply(env, backup, titles, write):
    before = json.loads(Path(backup).read_text())
    log = Path(backup).with_suffix(".done")
    finished = read_log(log)
    changes = {}
    for photo_id, entry in json.loads(Path(titles).read_text()).items():
        text = photo_id in before and photo_id not in finished and new_text(before[photo_id], entry)
        if text:
            changes[photo_id] = (*text, before[photo_id]["title"])
    write_all(env, changes, log, write)


def cmd_undo(env, backup, write):
    before = json.loads(Path(backup).read_text())
    log = Path(backup).with_suffix(".done")
    changes = {i: (before[i]["title"], before[i]["description"], title) for i, title in read_log(log).items()}
    write_all(env, changes, log.with_suffix(".undone"), write)


def main(argv):
    env = read_env()
    write = "--write" in argv
    argv = [a for a in argv if a != "--write"]
    if argv == ["auth"]:
        return cmd_auth(env)
    command = argv[0] if argv else ""
    if (command, len(argv)) not in (("backup", 2), ("apply", 3), ("undo", 2)):
        sys.exit(__doc__)
    if command == "backup" or write:
        require(env, "FLICKR_API_KEY", "FLICKR_API_SECRET", TOKEN, SECRET)
    if command == "backup":
        return cmd_backup(env, argv[1])
    if command == "apply":
        return cmd_apply(env, argv[1], argv[2], write)
    return cmd_undo(env, argv[1], write)


if __name__ == "__main__":
    main(sys.argv[1:])

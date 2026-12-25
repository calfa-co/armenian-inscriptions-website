#!/usr/bin/env python3
"""Proofread on this computer: the site, plus a view that checks the drawings and
the photographs one printed page at a time.

    python3 tools/proofread.py                  # the data repository is ../armenian-inscriptions-data
    python3 tools/proofread.py --data PATH --port 8790 --no-open

Every choice is written at once to the data repository, where it is an ordinary
change to commit when the session is over:

    corrections.json        the corrections, which the site reads
    pages_checked.json      the pages checked here, for their drawings and for their
                            photographs, so that the count goes on next time

A correction passes the same tests as one sent through a GitHub issue, with the
limits set in the data repository (.github/scripts/apply_correction.py). Nothing
is committed or pushed, and notices.jsonl is never written to.

This tool is for the team: it is kept in a branch of its own, and pages_checked.json
is left out of the data repository by its .git/info/exclude.

The page scans are not copied: they come from the address given in config.js.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import webbrowser
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

sys.dont_write_bytecode = True
SITE = Path(__file__).resolve().parent.parent
NOT_SHOWN = ("raw_text",)          # large, and nothing on the site uses it
SCAN = re.compile(r"CatInsc_\d+_[0-9A-Za-z]+")
IMAGE_KEYS = {"crop", "crop_status", "photos"}
CHECKS = ("drawings", "photographs")   # a scan can hold both: they are checked apart


def dump(value) -> str:
    """The layout the correction workflow writes, so that a file changes only where its content does."""
    return json.dumps(value, ensure_ascii=False, indent=1, sort_keys=True) + "\n"


def write(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


# ----------------------------------------------------------------------- rules
class Refused(ValueError):
    """A correction that must not be applied. The message says why."""


def check(limits, payload: dict, notice: dict) -> tuple:
    """The fields, drawing box, drawing status and review status of a correction, or
    Refused. The same tests, in the same words, as the workflow's main()."""
    fields = payload.get("fields") or {}
    if not isinstance(fields, dict):
        raise Refused("`fields` must be an object.")
    for k, v in fields.items():
        if k not in limits.EDITABLE:
            raise Refused(f"`{k}` is not a correctable field. Allowed: {', '.join(sorted(limits.EDITABLE))}.")
        if not isinstance(v, str):
            raise Refused(f"`{k}` must be text.")
        if len(v) > limits.MAX_FIELD:
            raise Refused(f"`{k}` is longer than {limits.MAX_FIELD} characters.")
    text = fields.get("transcription") or ""
    for op, cl in limits.PAIRS:
        if text.count(op) != text.count(cl):
            raise Refused(f"the transcription has {text.count(op)} `{op}` and {text.count(cl)} `{cl}`. "
                          "Diplomatic brackets must balance - check the value was not truncated.")
    crop = payload.get("crop")
    if crop is not None:
        if not isinstance(crop, dict) or "page" not in crop or "box" not in crop:
            raise Refused("`crop` must have `page` and `box`.")
        if crop["page"] not in (notice.get("pages") or []):
            raise Refused(f"`{crop['page']}` is not a page of notice `{notice['id']}`.")
        box = crop["box"]
        if not (isinstance(box, list) and len(box) == 4 and all(isinstance(v, (int, float)) for v in box)):
            raise Refused("`crop.box` must be four numbers [x1, y1, x2, y2].")
        geo = (notice.get("page_geometry") or {}).get(crop["page"])
        if geo:
            x1, y1, x2, y2 = box
            if not (0 <= x1 < x2 <= geo["width"] and 0 <= y1 < y2 <= geo["height"]):
                raise Refused(f"`crop.box` {box} falls outside the {geo['width']}x{geo['height']} page.")
        crop = {"page": crop["page"], "box": [int(round(v)) for v in box]}
    status, crop_status = payload.get("review_status"), payload.get("crop_status")
    if status is not None and status not in limits.STATUSES:
        raise Refused(f"`review_status` must be one of {', '.join(sorted(limits.STATUSES))}.")
    if crop_status is not None and crop_status not in limits.CROP_STATUSES:
        raise Refused(f"`crop_status` must be one of {', '.join(sorted(limits.CROP_STATUSES))}.")
    if not fields and crop is None and status is None and crop_status is None:
        raise Refused("the correction is empty.")
    return fields, crop, crop_status, status


def merge(rec: dict, fields: dict, crop: dict | None, crop_status: str | None, status: str | None) -> None:
    """Adds a checked correction to what is recorded, as the workflow does."""
    rec.setdefault("fields", {}).update(fields)
    if crop is not None:
        rec["crop"] = crop
        rec.setdefault("crop_status", "corrected")
    if crop_status:
        rec["crop_status"] = crop_status
        if crop_status in ("rejected", "unreviewed"):
            rec.pop("crop", None)
    if status:
        rec["review_status"] = status


# ----------------------------------------------------------------------- store
class Store:
    """The corrections of a data repository, read from and written to its files."""

    def __init__(self, data: Path, by: str, limits) -> None:
        self.data, self.by, self.limits = data, by, limits
        self.file = data / "corrections.json"
        self.checked_file = data / "pages_checked.json"
        self.lock = threading.RLock()
        self.records: dict[str, dict] = {}
        self.seen: tuple | None = None
        self.undo: list[dict] = []
        self.load_notices()
        self.sync()

    def load_notices(self) -> None:
        path = self.data / "notices.jsonl"
        if getattr(self, "notices_at", None) == path.stat().st_mtime_ns:
            return
        self.notices_at, self.notices = path.stat().st_mtime_ns, []
        with path.open(encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    n = json.loads(line)
                    for k in NOT_SHOWN:
                        n.pop(k, None)
                    self.notices.append(n)
        self.byid = {n["id"]: n for n in self.notices}

    # The file may change under us: a `git pull`, or an editor. It is the
    # reference, so if it moved it is read again before anything is written.
    def sync(self) -> None:
        st = self.file.stat()
        if self.seen != (st.st_mtime_ns, st.st_size):
            self.records = json.loads(self.file.read_text(encoding="utf-8"))
            self.seen = (st.st_mtime_ns, st.st_size)

    def checked(self) -> dict:
        try:
            pages = json.loads(self.checked_file.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pages = {}
        return {k: pages.get(k, {}) for k in CHECKS}

    # ------------------------------------------------------------ one notice
    def corrected(self, change: dict) -> tuple[str, dict | None]:
        """What the record of a notice becomes, or Refused."""
        nid = change.get("id")
        notice = self.byid.get(nid) if isinstance(nid, str) else None
        if notice is None:
            raise Refused(f"`{nid}` is not a notice of the data repository.")
        rec = json.loads(json.dumps(self.records.get(nid) or {"id": nid, "fields": {}}))
        before = json.dumps(rec, sort_keys=True)

        fields = dict(change.get("fields") or {})
        reverted = [k for k, v in fields.items() if v is None]
        for k in reverted:                       # back to the machine reading
            rec.setdefault("fields", {}).pop(k, None)
            del fields[k]
        payload = {k: change[k] for k in ("crop", "crop_status", "review_status") if change.get(k) is not None}
        if fields:
            payload["fields"] = fields
        if payload:
            checked = check(self.limits, payload, notice)
            # Correcting the text is reviewing it, unless something else was said.
            if fields and not checked[3] and not rec.get("review_status"):
                checked = (*checked[:3], "reviewed")
            merge(rec, *checked)
        if "photos" in change:
            self.put_photos(rec, notice, change["photos"])
        elif not payload and not reverted:
            raise Refused("the correction is empty.")

        for k in ("crop_status", "review_status"):
            if rec.get(k) == "unreviewed":
                del rec[k]
        if json.dumps(rec, sort_keys=True) == before:
            return nid, self.records.get(nid)
        if not (rec.get("fields") or rec.keys() - {"id", "fields", "updated_at", "updated_by",
                "source_issue", "approved_by", "approved_at", "approved_in", "images_by", "images_at"}):
            return nid, None                     # nothing is left of it

        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if fields or reverted or change.get("review_status") is not None:
            rec.update(updated_by=self.by, updated_at=now)
            for k in ("source_issue", "approved_by", "approved_at", "approved_in"):
                rec.pop(k, None)
        # Whoever proofread the text keeps the credit for it when only an image is settled.
        if not IMAGE_KEYS & rec.keys():
            for k in ("images_by", "images_at"):
                rec.pop(k, None)
        elif IMAGE_KEYS & change.keys():
            rec.update(images_by=self.by, images_at=now)
            rec.setdefault("updated_by", self.by)
            rec.setdefault("updated_at", now)
        return nid, rec

    def put_photos(self, rec: dict, notice: dict, photos) -> None:
        """`photos` says, plate by plate, which photographs show the notice. It replaces
        `divan_picture` for the plates it names and leaves the others alone; an empty
        list means that none of the plate's photographs is of this notice."""
        if not isinstance(photos, dict) or not photos:
            raise Refused("`photos` must be an object, one entry per plate.")
        kept = rec.setdefault("photos", {})
        for pid, plate in photos.items():
            m = SCAN.fullmatch(pid)
            if not m or pid.split("_")[1] != str(notice["volume"]):
                raise Refused(f"`{pid}` is not a scan of volume {notice['volume']}.")
            if plate is None:
                kept.pop(pid, None)
                continue
            size = (plate.get("width"), plate.get("height")) if isinstance(plate, dict) else ()
            if not all(isinstance(v, int) and 0 < v < 30000 for v in size) or not isinstance(plate.get("boxes"), list):
                raise Refused(f"`photos.{pid}` must have `width`, `height` and `boxes`.")
            boxes = []
            for b in plate["boxes"]:
                box = b.get("box") if isinstance(b, dict) else None
                if not (isinstance(box, list) and len(box) == 4 and all(type(v) in (int, float) for v in box)):
                    raise Refused("a photograph must have a `box` of four numbers [x1, y1, x2, y2].")
                x1, y1, x2, y2 = box = [int(round(v)) for v in box]
                if not (0 <= x1 < x2 <= size[0] and 0 <= y1 < y2 <= size[1]):
                    raise Refused(f"the photograph {box} falls outside the {size[0]}x{size[1]} plate.")
                if b.get("angle", 0) not in (0, 90, -90, 180):
                    raise Refused("the angle of a photograph is 0, 90, -90 or 180.")
                clean = {"box": box, "angle": b.get("angle", 0)}
                for k, kinds in (("plate", str), ("number", (int, str)), ("letter", str), ("bis", bool)):
                    if b.get(k) not in (None, "", False):
                        if not isinstance(b[k], kinds) or len(str(b[k])) > 20:
                            raise Refused(f"`{k}` of a photograph is not valid.")
                        clean[k] = b[k]
                boxes.append(clean)
            kept[pid] = {"width": size[0], "height": size[1], "boxes": boxes}
        if not kept:
            del rec["photos"]

    # --------------------------------------------------------------- saving
    def save(self, changes: list, page: str | None = None, kind: str | None = None,
             checked: bool | None = None) -> dict:
        """All the changes or none of them. `checked` says whether the drawings or the
        photographs (`kind`) of the page are done."""
        with self.lock:
            self.sync()
            new = {}
            for c in changes:
                if not isinstance(c, dict):
                    raise Refused("a correction must be an object.")
                if c.get("id") in new:
                    raise Refused(f"`{c['id']}` is there twice.")
                nid, rec = self.corrected(c)
                new[nid] = rec
            new = {k: v for k, v in new.items() if v != self.records.get(k)}
            was = {"page": page, "kind": kind, "records": {k: self.records.get(k) for k in new}, "after": new}
            if checked is not None:
                if not isinstance(page, str) or not SCAN.fullmatch(page) or kind not in CHECKS:
                    raise Refused(f"`{page}` ({kind}) is not a page to check.")
                pages = self.checked()[kind]
                if bool(checked) != (page in pages):
                    was["checked"] = pages.get(page)
                    self.put_checked(kind, page, {"by": self.by, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
                                     if checked else None)
            if new or "checked" in was:
                self.undo.append(was)
                self.put(new)
            return self.answer(new)

    def step_back(self) -> dict:
        with self.lock:
            if not self.undo:
                return {**self.answer({}), "page": None}
            self.sync()
            was = self.undo.pop()
            if any(self.records.get(k) != v for k, v in was["after"].items()):
                raise Refused("that choice cannot be undone, the correction was changed elsewhere since.")
            self.put(was["records"])
            if "checked" in was:
                self.put_checked(was["kind"], was["page"], was["checked"])
            return {**self.answer(was["records"]), "page": was["page"], "kind": was["kind"]}

    def answer(self, records: dict) -> dict:
        return {"corrections": records, "checked": self.checked(), "undo": len(self.undo)}

    def put(self, records: dict) -> None:
        if not records:
            return
        now = {k: v for k, v in {**self.records, **records}.items() if v is not None}
        write(self.file, dump(now))
        st = self.file.stat()
        self.records, self.seen = now, (st.st_mtime_ns, st.st_size)

    def put_checked(self, kind: str, page: str, value: dict | None) -> None:
        pages = self.checked()
        if value is None:
            pages[kind].pop(page, None)
        else:
            pages[kind][page] = value
        pages = {k: v for k, v in pages.items() if v}
        if pages:
            write(self.checked_file, dump(pages))
        else:
            self.checked_file.unlink(missing_ok=True)

    # --------------------------------------------------------------- plates
    def plates(self) -> dict:
        """Photographs outlined on the plates but given to no notice are not in notices.jsonl.
        They are in the inventories of ../experiments, when that folder is here."""
        root, out = self.data.parent / "experiments", {}
        for f in sorted(root.glob("photos-manual/v*/inventory.json")):
            for b in json.loads(f.read_text(encoding="utf-8")):
                out.setdefault(b["page"], {"boxes": []})["boxes"].append(
                    {k: b[k] for k in ("box", "angle", "plate", "number", "letter", "caption", "note") if b.get(k)})
        for f in sorted(root.glob("photos-vol*/out/plates.json")):
            for p in json.loads(f.read_text(encoding="utf-8")):
                if p["page"] in out:
                    continue                     # boxed by hand since
                out[p["page"]] = {"width": p["width"], "height": p["height"], "boxes": [
                    {"box": b["box"], "angle": b.get("angle") or 0} for b in p.get("boxes", [])]}
        return out


# ------------------------------------------------------------------------- git
def git(data: Path, *args: str, timeout: int = 20) -> str | None:
    try:
        r = subprocess.run(["git", "-C", str(data), *args], capture_output=True, text=True, timeout=timeout,
                           env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def git_state(data: Path) -> dict:
    """Others correct the corpus through GitHub: is their work in this copy?"""
    fetched = git(data, "fetch", "--quiet") is not None
    behind = git(data, "rev-list", "--count", "HEAD..@{upstream}")
    old = json.loads(git(data, "show", "HEAD:corrections.json") or "{}")
    now = json.loads((data / "corrections.json").read_text(encoding="utf-8"))
    return {"fetched": fetched, "behind": int(behind) if (behind or "").isdigit() else None,
            "uncommitted": sum(old.get(k) != now.get(k) for k in old.keys() | now.keys())}


# ---------------------------------------------------------------------- server
def handler(store: Store, images: str, port: int):
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(SITE), **kw)

        def log_message(self, *a):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def reply(self, body, status=200, mime="application/json"):
            data = (body if isinstance(body, str) else json.dumps(body, ensure_ascii=False)).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", f"{mime}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        # Any page open in the browser could address this port: only our own may.
        def ours(self) -> bool:
            origin = self.headers.get("Origin")
            return self.headers.get("Host") in hosts and (origin is None or urlsplit(origin).netloc in hosts)

        def do_GET(self):
            if not self.ours():
                return self.reply({"error": "not from here"}, 403)
            path = unquote(urlsplit(self.path).path)
            if path in ("/", "/index.html"):
                page = (SITE / "index.html").read_text(encoding="utf-8")
                extra = '<link rel="stylesheet" href="tools/pages.css">\n<script src="tools/pages.js"></script>\n<script src="app.js'
                return self.reply(page.replace('<script src="app.js', extra, 1), mime="text/html")
            if path == "/config.js":
                return self.reply("window.RVW = " + json.dumps({
                    "api": "/api", "images": images, "site": "https://epigraphy.calfa.fr/"}) + ";\n", mime="text/javascript")
            if path == "/api/notices":
                with store.lock:
                    store.load_notices()
                    store.sync()
                    return self.reply({"notices": store.notices, "corrections": store.records})
            if path == "/api/pages":
                with store.lock:
                    return self.reply({"by": store.by, "folder": store.data.name, "plates": store.plates(),
                                       "checked": store.checked(), "undo": len(store.undo)})
            if path == "/api/git":
                return self.reply(git_state(store.data))
            if path.startswith("/api/") or "/." in path:
                return self.reply({"error": "not found"}, 404)
            return super().do_GET()

        def do_POST(self):
            if not self.ours() or not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self.reply({"error": "not from here"}, 403)
            path = unquote(urlsplit(self.path).path)
            try:
                size = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(size) or b"{}")
                if not isinstance(body, dict):
                    raise ValueError("expected an object")
                if path.startswith("/api/notices/"):        # the site's own editing screens
                    nid = path[len("/api/notices/"):]
                    done = store.save([{**body, "id": nid}])
                    return self.reply({"correction": store.records.get(nid), "undo": done["undo"]})
                if path == "/api/save":
                    return self.reply(store.save(body.get("changes") or [], body.get("page"),
                                                 body.get("kind"), body.get("checked")))
                if path == "/api/undo":
                    return self.reply(store.step_back())
            except Refused as e:
                return self.reply({"error": f"Not saved: {e}"}, 422)
            except (ValueError, TypeError, KeyError, AttributeError) as e:
                return self.reply({"error": f"Not saved: the request is not valid ({e})."}, 400)
            except OSError as e:
                return self.reply({"error": f"Not saved: {e}"}, 500)
            return self.reply({"error": "not found"}, 404)

    return Handler


class Server(ThreadingHTTPServer):
    # A browser opens many connections at once, and past the default of 5 waiting
    # the system refuses them: a style sheet, or a correction, would be lost.
    request_queue_size = 128


def load_limits(data: Path):
    scripts = data / ".github" / "scripts"
    sys.path.insert(0, str(scripts))
    try:
        import apply_correction as limits
    except ImportError:
        sys.exit(f"{scripts}/apply_correction.py is missing: is {data} the data repository?")
    return limits


def main() -> int:
    ap = argparse.ArgumentParser(description="Proofread on this computer, page by page.")
    ap.add_argument("--data", type=Path, default=SITE.parent / "armenian-inscriptions-data", help="checkout of the data repository")
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--by", help="name the corrections are credited to (default: git's user.name)")
    ap.add_argument("--no-open", action="store_true", help="do not open the browser")
    a = ap.parse_args()

    data = a.data.expanduser().resolve()
    for name in ("notices.jsonl", "corrections.json"):
        if not (data / name).exists():
            sys.exit(f"no {name} in {data}: give the data repository with --data")
    by = a.by or git(data, "config", "user.name")
    if not by:
        sys.exit("no name to credit the corrections to: set git's user.name, or pass --by")
    m = re.search(r'images:\s*"([^"]+)"', (SITE / "config.js").read_text(encoding="utf-8"))
    if not m:
        sys.exit("config.js gives no address for the page scans")

    store = Store(data, by, load_limits(data))
    for port in range(a.port, a.port + 20):
        try:
            server = Server(("127.0.0.1", port), handler(store, m.group(1), port))
            break
        except OSError:
            continue
    else:
        sys.exit(f"no free port from {a.port} on")
    url = f"http://127.0.0.1:{port}/#/pages"
    print(f"Proofreading at {url}\nSaving to {data} as {by}. Stop with Ctrl+C, then commit the data repository.", flush=True)

    def warn() -> None:
        behind = git_state(data)["behind"]
        if behind:
            print(f"! {behind} commit(s) on GitHub are not in this copy. Run `git pull` in {data} before you start.", flush=True)
    threading.Thread(target=warn, daemon=True).start()
    if not a.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

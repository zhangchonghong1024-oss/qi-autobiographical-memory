"""Assemble the offline story from the adjacent 0.43.0-rc.1 distribution.
Run with Python 3.10+; no downloads or dependencies. Print a checksum.
"""
import argparse
import base64
import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT = HERE.parent / "src" / "autobiography"
DIGESTS = {
    "ledger.mjs": "6f1df9041283e1b600134c73c8208bd461a43a7819d009bf7e864eb887f13cec",
    "bookmarks.mjs": "15ffab5adcb04ff43ed1bf9d09070c29ff64e69c1db958fb4a60bcdc502b11a8",
}
IMPORT = "import { arrayItem, fields, identifier, projectTable } from './ledger.mjs';"


def load(path):
    return path.read_text(encoding="utf-8")


def internal(core, name):
    src = load(core / name)
    if hashlib.sha256(src.encode()).hexdigest() != DIGESTS[name]:
        raise ValueError(f"Unexpected {name} (expected 0.43.0-rc.1, UTF-8, normalized LF)")
    if name == "bookmarks.mjs":
        if src.count(IMPORT) != 1:
            raise ValueError("Unexpected imports")
        src = src.replace(IMPORT, "")
    src = re.sub(r"^export (?=const |function )", "", src, flags=re.MULTILINE)
    if re.search(r"^(import|export) ", src, flags=re.MULTILINE):
        raise ValueError("Unexpected module boundary")
    return src


def assemble(core):
    ledger = internal(core, "ledger.mjs")
    trail = internal(core, "bookmarks.mjs")
    engine = ("const engine = (() => {\n" + ledger +
              "\nreturn (() => {\n" + trail +
              "\nreturn {project, bookmarkTrail};\n})();\n})();\n")
    entries = json.dumps(json.loads(load(HERE / "entries.json")),
                         ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    view = load(HERE / "view.js")
    if view.count("@DATA@") != 1:
        raise ValueError("Expected one set of fictional records")
    code = "'use strict';\n" + engine + view.replace("@DATA@", entries)
    if "</script" in code.lower():
        raise ValueError("Unexpected closing tag")
    digest = base64.b64encode(hashlib.sha256(code.encode()).digest()).decode()
    page = load(HERE / "template.html")
    for tag, data in [("@STYLE@", load(HERE / "style.css")), ("@ART@", load(HERE / "art.svg")),
                      ("@HASH@", digest), ("@CODE@", code)]:
        if page.count(tag) != 1:
            raise ValueError(f"Expected one {tag} in template")
        page = page.replace(tag, data)
    return page.encode("utf-8")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--core", type=Path, default=DEFAULT)
    p.add_argument("--out", type=Path, default=HERE / "index.html")
    p.add_argument("--check", action="store_true", help="Require an identical existing page")
    args = p.parse_args()
    data = assemble(args.core)
    if args.check or args.out.exists():
        if not args.out.is_file() or args.out.read_bytes() != data:
            raise SystemExit("Missing or different page. Choose a new --out path to rebuild.")
        print("Identical", hashlib.sha256(data).hexdigest())
    else:
        with args.out.open("xb") as f:
            f.write(data)
        print("Created", hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    main()

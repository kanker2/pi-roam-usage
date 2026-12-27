#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Assemble and verify the Images codec review pack; never publish it."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
PINS = json.loads((HERE / "inputs.json").read_text())
ROOT = PINS["pack"]
ARCHIVE = f"{ROOT}-corresponding-source-v1.tar.gz"
MANIFEST = f"{ROOT}-manifest-v1.json"
EPOCH = PINS["source_date_epoch"]
BUILD_FILES = (
    "inputs.json", "pack.py", "container.sh", "rebuild.sh", "glib.cross",
    "toolchain.lock", "wheels.txt", "smoke.mjs", "prepare-glue.sh", "qualify.sh",
)
WRAPPER = "objects/magick-wasm-0.0.47"
MAX_UNPACKED = 300_000_000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def outside_checkout(value):
    path = Path(value).resolve()
    require(not any((p / ".git").exists() for p in (path, *path.parents)),
            f"keep artifacts and scratch outside Git checkouts: {path}")
    return path


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check(path, record):
    require(path.is_file() and not path.is_symlink(), f"expected a regular file: {path}")
    require(path.stat().st_size == record.get("bytes", path.stat().st_size) and
            sha(path) == record["sha256"], f"pin mismatch: {path}")


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def codec_record():
    pin = PINS["codec"]
    return {**pin, "file": "raster-codec-scalar.wasm", "url":
            f"https://raw.githubusercontent.com/{pin['repo']}/{pin['commit']}/{pin['path']}"}


def fetch(cache, with_reference):
    cache.mkdir(parents=True, exist_ok=True)
    inputs = [*PINS["sources"].values(), *PINS["notices"].values(), PINS["sdk"], PINS["wrapper"]]
    if with_reference:
        inputs.append(codec_record())
    for record in inputs:
        path = cache / record["file"]
        if path.exists() or path.is_symlink():
            check(path, record)
            continue
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / "input"
            subprocess.run([
                "curl", "--disable", "--proto", "=https", "--proto-redir", "=https", "--fail",
                "--silent", "--show-error", "--location", "--retry", "2", "--max-time", "180",
                "--max-filesize", str(record["bytes"]), "--output", str(incoming), record["url"],
            ], check=True)
            check(incoming, record)
            incoming.rename(path)


def reference(path):
    check(path, codec_record())
    git_blob = subprocess.check_output(["git", "hash-object", "--no-filters", str(path)], text=True).strip()
    require(git_blob == PINS["codec"]["git_blob"], "reference Git blob mismatch")
    return {"sha256": sha(path), "git_blob": git_blob}


def unpack_tar(archive, target, *, canonical=False):
    """Accept one root and regular files/dirs only; never use extractall."""
    seen = set()
    total = 0
    root = None
    with tarfile.open(archive, "r|gz") as src:
        for entry in src:
            parts = entry.name.split("/")
            require(not (set(parts) & {"", ".", "..", ".git"}) and
                    not any(ord(ch) < 32 or ord(ch) == 127 or ch == "\\" for ch in entry.name),
                    f"unsafe tar path: {entry.name!r}")
            require(entry.isdir() or entry.isreg(), f"unsupported tar entry: {entry.name}")
            require(entry.name not in seen and len(seen) < 100_000, f"duplicate or too many entries: {entry.name}")
            seen.add(entry.name)
            if root is None:
                root = parts[0]
            require(parts[0] == root and (len(parts) > 1 or entry.isdir()), "expected one directory root")
            mode = 0o755 if entry.isdir() or entry.mode & 0o111 else 0o644
            if canonical:
                require(root == ROOT and entry.mtime == EPOCH and entry.mode == mode and
                        entry.uid == 0 and entry.gid == 0 and not entry.uname and not entry.gname,
                        f"noncanonical entry: {entry.name}")
            out = target.joinpath(*parts[1:])
            if entry.isdir():
                out.mkdir(parents=True, exist_ok=True)
                out.chmod(mode)
            else:
                total += entry.size
                require(total <= MAX_UNPACKED, "archive exceeds unpacked size limit")
                out.parent.mkdir(parents=True, exist_ok=True)
                with src.extractfile(entry) as data, out.open("xb") as dest:
                    shutil.copyfileobj(data, dest, length=1024 * 1024)
                out.chmod(mode)
    require(root is not None, f"empty archive: {archive}")


def inventory(root):
    def sort_key(path):
        return path.relative_to(root).as_posix().encode("utf-8")
    return sorted(root.rglob("*"), key=sort_key)


def sums(root):
    return "".join(f"{sha(p)}  {p.relative_to(root).as_posix()}\n"
                   for p in inventory(root) if p.is_file() and p != root / "SHA256SUMS")


def source_inventory(root):
    result = {}
    for name in sorted(PINS["sources"]):
        tree = root / "source" / name
        files = [p for p in inventory(tree) if p.is_file()]
        require(files, f"empty source tree: {name}")
        result[name] = {"commit": PINS["sources"][name]["commit"], "files": len(files),
                        "bytes": sum(p.stat().st_size for p in files)}
    return result


def sdk_sbom(sdk):
    pin = PINS["sdk"]
    check(sdk, pin)
    with zipfile.ZipFile(sdk) as archive:
        raw = archive.read("sbom.json")
        licenses = sorted(p for p in archive.namelist() if p.startswith("license/") and p.endswith(".txt"))
    require(licenses == pin["licenses"], "SDK licence inventory mismatch")
    require(len(raw) == pin["sbom"]["bytes"] and hashlib.sha256(raw).hexdigest() == pin["sbom"]["sha256"],
            "SDK input SBOM mismatch")
    components = json.loads(raw)["components"]
    commits = {c["name"]: next(p["value"] for p in c["properties"] if p["name"] == "git.commit") for c in components}
    require(len(components) == len(commits) and commits == pin["sbom"]["component_commits"],
            "unexpected SDK components")
    return raw


def add_inputs(cache, root):
    for name, record in PINS["sources"].items():
        path = cache / record["file"]
        check(path, record)
        unpack_tar(path, root / "source" / name)
    for name, record in PINS["notices"].items():
        path = cache / record["file"]
        check(path, record)
        dest = root / "notices" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, dest)
    for name, record in PINS["component_notices"].items():
        path = root / "source" / record["source"]
        check(path, record)
        dest = root / "notices" / "supplementary-notices" / name
        dest.parent.mkdir(exist_ok=True)
        shutil.copyfile(path, dest)
    sdk = PINS["sdk"]["file"]
    (root / "objects").mkdir()
    (root / "evidence").mkdir()
    (root / "evidence/input-sbom.json").write_bytes(sdk_sbom(cache / sdk))
    shutil.copyfile(cache / sdk, root / "objects" / sdk)
    wrapper = cache / PINS["wrapper"]["file"]
    check(wrapper, PINS["wrapper"])
    with tarfile.open(wrapper, "r:gz") as archive:
        for name, record in PINS["wrapper"]["members"].items():
            entry = archive.getmember(record["path"])
            require(entry.isreg() and entry.size == record["bytes"], f"unexpected wrapper member: {name}")
            dest = root / WRAPPER / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(entry) as stream, dest.open("xb") as copied:
                shutil.copyfileobj(stream, copied)
            check(dest, record)


def emit_archive(root, path):
    with path.open("xb") as stream, gzip.GzipFile(filename="", mode="wb", fileobj=stream, mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode="w|", format=tarfile.PAX_FORMAT) as tar:
            for item in (root, *inventory(root)):
                require(not item.is_symlink(), f"unexpected link in pack: {item}")
                name = (PurePosixPath(ROOT) / item.relative_to(root).as_posix()).as_posix()
                member = tar.gettarinfo(str(item), arcname=name)
                member.uid = member.gid = 0
                member.uname = member.gname = ""
                member.mtime = EPOCH
                member.mode = 0o755 if item.is_dir() or item.stat().st_mode & 0o111 else 0o644
                if item.is_dir():
                    tar.addfile(member)
                else:
                    with item.open("rb") as data:
                        tar.addfile(member, data)


def verify_tree(root):
    require((root / "SHA256SUMS").read_text() == sums(root), "internal SHA256SUMS mismatch")
    manifest = json.loads((root / "manifest.json").read_text())
    require(manifest["inputs"] == PINS, "manifest disagrees with audited input lock")
    source = source_inventory(root)
    require(json.loads((root / "evidence/source-inventory.json").read_text()) == source == manifest["sources"],
            "source inventory mismatch")
    sdk = root / "objects" / PINS["sdk"]["file"]
    require((root / "evidence/input-sbom.json").read_bytes() == sdk_sbom(sdk), "packed SBOM differs from SDK SBOM")
    for name, record in PINS["wrapper"]["members"].items():
        check(root / WRAPPER / name, record)
    require({p.relative_to(root / WRAPPER).as_posix() for p in inventory(root / WRAPPER) if p.is_file()} ==
            PINS["wrapper"]["members"].keys(), "unexpected npm objects")
    for name, record in PINS["notices"].items():
        check(root / "notices" / name, record)
    for name, record in PINS["component_notices"].items():
        check(root / "source" / record["source"], record)
        check(root / "notices" / "supplementary-notices" / name, record)
    require((root / "notices/AUTHORED-MIT.txt").is_file(), "missing authored pack-tool licence")
    for name in BUILD_FILES:
        require((root / "build" / name).is_file(), f"missing build input: {name}")
    require((root / "build/inputs.json").read_bytes() == (HERE / "inputs.json").read_bytes(), "packed lock mismatch")


def verify(output, extract):
    destination = extract.parent if extract else output.parent
    if extract:
        require(not extract.exists(), f"extraction destination exists: {extract}")
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        root = Path(tmp) / ROOT
        expected = "".join(f"{sha(output / f)}  {f}\n" for f in (ARCHIVE, MANIFEST))
        require((output / "SHA256SUMS").read_text() == expected, "release SHA256SUMS mismatch")
        unpack_tar(output / ARCHIVE, root, canonical=True)
        verify_tree(root)
        require((root / "manifest.json").read_bytes() == (output / MANIFEST).read_bytes(), "release manifest mismatch")
        if extract:
            root.rename(extract)
    print(expected, end="")


def assemble(cache, output):
    require(not output.exists() and output.parent.is_dir(), f"choose a new output directory: {output}")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        root, result = Path(tmp) / ROOT, Path(tmp) / "out"
        result.mkdir()
        (root / "build").mkdir(parents=True)
        for name in BUILD_FILES:
            shutil.copyfile(HERE / name, root / "build" / name)
            (root / "build" / name).chmod(0o755 if name.endswith((".sh", ".py")) else 0o644)
        shutil.copyfile(HERE / "README.md", root / "README.md")
        add_inputs(cache, root)
        shutil.copyfile(HERE / "LICENSE-MIT.txt", root / "notices/AUTHORED-MIT.txt")
        sources = source_inventory(root)
        write_json(root / "evidence/source-inventory.json", sources)
        manifest = {"schema": 1, "archive": ARCHIVE, "inputs": PINS, "sources": sources,
                    "status": "review candidate: baseline/replacement qualification and distribution review pending",
                    "input_sbom": "evidence/input-sbom.json (unmodified SDK SBOM; not a linked-binary SBOM)",
                    "linked_delta": "OpenJPH replaced by scalar build of the same pinned revision",
                    "integration": "plugins/images/codec/ and plugins/images/vendor/raster-codec-scalar.wasm"}
        write_json(root / "manifest.json", manifest)
        (root / "SHA256SUMS").write_text(sums(root), encoding="utf-8")
        emit_archive(root, result / ARCHIVE)
        shutil.copyfile(root / "manifest.json", result / MANIFEST)
        (result / "SHA256SUMS").write_text("".join(f"{sha(result / f)}  {f}\n" for f in (ARCHIVE, MANIFEST)))
        verify(result, None)
        result.rename(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_subparsers(dest="command", required=True)
    fetcher = command.add_parser("fetch")
    fetcher.add_argument("cache", type=outside_checkout)
    fetcher.add_argument("--with-reference", action="store_true", help="fetch the original separate from the pack")
    builder = command.add_parser("assemble")
    builder.add_argument("cache", type=outside_checkout)
    builder.add_argument("output", type=outside_checkout)
    verifier = command.add_parser("verify")
    verifier.add_argument("output", type=outside_checkout)
    verifier.add_argument("--extract", type=outside_checkout)
    checker = command.add_parser("reference")
    checker.add_argument("wasm", type=Path)
    args = parser.parse_args()
    if args.command == "fetch":
        fetch(args.cache, args.with_reference)
    elif args.command == "assemble":
        assemble(args.cache, args.output)
    elif args.command == "verify":
        verify(args.output, args.extract)
    else:
        print(json.dumps(reference(args.wasm), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError, subprocess.SubprocessError) as error:
        sys.exit(f"pack: {error}")

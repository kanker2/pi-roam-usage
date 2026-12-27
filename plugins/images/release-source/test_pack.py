# SPDX-License-Identifier: MIT
"""Run with python3 -B plugins/images/release-source/test_pack.py."""

import io
from pathlib import Path
import tarfile
import tempfile
import unittest
import zipfile

import pack


class PackTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def tar(self, names, symlink=False):
        archive = self.root / "input.tgz"
        with tarfile.open(archive, "w:gz") as out:
            for name in names:
                info = tarfile.TarInfo(name)
                if symlink:
                    info.type = tarfile.SYMTYPE
                    info.linkname = "../../outside"
                    out.addfile(info)
                else:
                    info.size = 3
                    out.addfile(info, io.BytesIO(b"pin"))
        return archive

    def test_denies_nonregular_or_escaping_tar_entries(self):
        for name, symlink in [("source/../../escape", False), ("/root/escape", False),
                              ("source/.git/config", False), ("source/elsewhere", True)]:
            with self.subTest(name=name):
                archive = self.tar([name], symlink)
                with self.assertRaises(ValueError):
                    pack.unpack_tar(archive, self.root / "extracted")
        self.assertFalse((self.root / "escape").exists())

    def test_denies_duplicate_members(self):
        archive = self.tar(["source/a", "source/a"])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            pack.unpack_tar(archive, self.root / "extracted")

    def test_canonical_archive_is_independent_of_source_mtime(self):
        import os
        root = self.root / "inputs"
        root.mkdir()
        test = root / "build.sh"
        test.write_bytes(b"#!/bin/sh\n")
        test.chmod(0o755)
        a, b = self.root / "a.tgz", self.root / "b.tgz"
        pack.emit_archive(root, a)
        os.utime(test, (100_000, 100_000))
        pack.emit_archive(root, b)
        self.assertEqual(pack.sha(a), pack.sha(b))
        extracted = self.root / "extracted"
        pack.unpack_tar(a, extracted, canonical=True)
        self.assertEqual((extracted / "build.sh").stat().st_mode & 0o777, 0o755)
        self.assertEqual((extracted / "build.sh").read_bytes(), test.read_bytes())

    def test_checks_pin_even_if_file_length_is_unchanged(self):
        path = self.root / "input"
        path.write_bytes(b"pin")
        record = {"bytes": 3, "sha256": pack.sha(path)}
        pack.check(path, record)
        path.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "pin mismatch"):
            pack.check(path, record)

    def test_detects_mismatched_sdk_before_decoding_zip(self):
        path = self.root / "fake-sdk.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("sbom.json", '{}')
        with self.assertRaisesRegex(ValueError, "pin mismatch"):
            pack.sdk_sbom(path)

    def test_resolves_output_to_checkout_before_writing(self):
        repo = self.root / "checkout"
        repo.mkdir()
        (repo / ".git").touch()
        alias = self.root / "destination"
        alias.symlink_to(repo, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "outside Git"):
            pack.outside_checkout(alias / "path")


if __name__ == "__main__":
    unittest.main()

"""Run with python -B scripts/test_offsite.py. Synthetic data, no network or private key."""
import hashlib
import io
import sqlite3
import tarfile
import unittest

from offsite import verify


def archive(raw=b"sample", manifest=True, extra=None, orphan=False):
    digest = hashlib.sha256(b"sample").hexdigest()
    db = sqlite3.connect(":memory:")
    db.executescript("""
      CREATE TABLE import_job(id INTEGER PRIMARY KEY, raw_path TEXT, file_sha256 TEXT, raw_deleted_at INTEGER);
      CREATE TABLE glucose_reading(id INTEGER REFERENCES import_job(id));
      CREATE TABLE activity(id INTEGER);
      CREATE TABLE log_entry(id INTEGER);
      INSERT INTO import_job VALUES (2,'/data/raw/deleted.csv','deleted',123);
    """)
    db.execute("INSERT INTO import_job VALUES(1, '/data/raw/sample.csv', ?, NULL)", (digest,))
    db.execute("INSERT INTO glucose_reading VALUES (?)", (3 if orphan else 1,))
    files = {"glidepath.db": db.serialize()}
    db.close()
    if raw is not None:
        files["raw/sample.csv"] = raw
    if manifest:
        files["raw.sha256"] = f"{digest}  sample.csv\n".encode()
    if extra:
        files.update(extra)
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, body in files.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(body)
            tar.addfile(entry, io.BytesIO(body))
    return buf.getvalue()


class RestoreTest(unittest.TestCase):
    def test_archive_and_legacy_archive(self):
        for manifest in (True, False):
            result = verify(archive(manifest=manifest))
            self.assertEqual(result["raw"], 1)
            self.assertEqual(result["import_job"], 2)
            self.assertEqual(result["glucose_reading"], 1)

    def test_missing_and_changed_exports(self):
        for raw in (None, b"tampered"):
            with self.assertRaisesRegex(ValueError, "raw file"):
                verify(archive(raw=raw))

    def test_invalid_archive(self):
        for item in ({"raw.sha256": b"changed"}, {"raw/../bad": b"ignored"}, {"glidepath.db": b"broken"}):
            with self.assertRaises(ValueError):
                verify(archive(extra=item))

    def test_broken_relations(self):
        with self.assertRaisesRegex(ValueError, "foreign key"):
            verify(archive(orphan=True))


if __name__ == "__main__":
    unittest.main()

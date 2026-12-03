"""Persistent reader feedback. Authorization and canonical quotes come from the website."""

import hashlib
import json
import os
import sqlite3
import stat
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

POSITIVE = {"clear", "well_supported"}
NEGATIVE = {"factual_error", "missing_condition", "citation_mismatch", "hard_to_follow", "other"}


class FeedbackError(ValueError):
    def __init__(self, status, code):
        self.status = status
        self.code = code
        super().__init__(code)


def validate_evaluation(rating, reason, note):
    if not isinstance(note, str) or len(note) > 4000:
        raise FeedbackError(422, "invalid_note")
    if rating == "helpful":
        valid = reason is None or reason in POSITIVE
    elif rating == "problem":
        valid = reason in NEGATIVE and (reason != "other" or bool(note.strip()))
    else:
        valid = False
    if not valid:
        raise FeedbackError(422, "invalid_reason")


SCHEMA = """
CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','withdrawn')),
    source TEXT NOT NULL, snapshot TEXT NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_by_owner ON feedback(owner, updated, id);
CREATE TABLE IF NOT EXISTS versions (
    id TEXT NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, rating TEXT NOT NULL, reason TEXT, note TEXT NOT NULL,
    time TEXT NOT NULL, PRIMARY KEY(id, revision)
);
CREATE TABLE IF NOT EXISTS decisions (
    id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, reviewer TEXT NOT NULL,
    result TEXT NOT NULL, internal_note TEXT NOT NULL, time TEXT NOT NULL,
    FOREIGN KEY(id,revision) REFERENCES versions(id,revision) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS creation_receipts (
    owner TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT, id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(owner,request_key)
);
"""


def encoded(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class FeedbackStore:
    def __init__(self, data_dir):
        folder = Path(data_dir) / "quality-feedback"
        folder.mkdir(mode=0o700, exist_ok=True)
        if folder.is_symlink() or not folder.is_dir() or folder.stat().st_mode & 0o077:
            raise ValueError("feedback storage requires a private directory")
        self.path = folder / "feedback.sqlite3"
        initialized = Path(data_dir) / ".quality-feedback-initialized"
        flags = os.O_RDWR | os.O_NOFOLLOW
        fd = os.open(self.path, flags if initialized.exists() else flags | os.O_CREAT, 0o600)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o077:
                raise ValueError("invalid feedback database")
        finally:
            os.close(fd)
        with closing(sqlite3.connect(self.path)) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version == 0 and not initialized.exists():
                db.executescript("BEGIN IMMEDIATE;\n" + SCHEMA + "\nPRAGMA user_version=1; COMMIT;")
            elif version != 1:
                raise ValueError("unsupported or incomplete feedback database")
        initialized.touch(mode=0o600, exist_ok=True)

    @contextmanager
    def transaction(self, *, write=False):
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True, timeout=10)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA secure_delete=ON")
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            with db:
                yield db

    @staticmethod
    def _receipt(db, owner, key, digest):
        row = db.execute(
            "SELECT * FROM creation_receipts WHERE owner=? AND request_key=?", (owner, key)
        ).fetchone()
        if row is None:
            return None
        if row["digest"] is None:
            raise FeedbackError(410, "feedback_deleted")
        if row["digest"] != digest:
            raise FeedbackError(409, "idempotency_conflict")
        return {"id": row["id"], "revision": 1}

    def create(self, owner, key, target, quote, rating, reason, note, resolver):
        validate_evaluation(rating, reason, note)
        if not isinstance(key, str) or not 1 <= len(key) <= 128:
            raise FeedbackError(422, "invalid_key")
        key = hashlib.sha256(key.encode()).hexdigest()
        digest = hashlib.sha256(encoded([target, quote, rating, reason, note]).encode()).hexdigest()
        with self.transaction() as db:
            prior = self._receipt(db, owner, key, digest)
            if prior:
                return prior
        snapshot = resolver.resolve(target, quote)
        with self.transaction(write=True) as db:
            prior = self._receipt(db, owner, key, digest)
            if prior:
                return prior
            now, fid = timestamp(), str(uuid4())
            db.execute(
                "INSERT INTO feedback VALUES (?,?,1,'active',?,?,?,?)",
                (fid, owner, snapshot["target"]["dailyReportId"], encoded(snapshot), now, now),
            )
            db.execute(
                "INSERT INTO versions VALUES (?,1,?,?,?,?)", (fid, rating, reason, note, now)
            )
            db.execute("INSERT INTO creation_receipts VALUES (?,?,?,?)", (owner, key, digest, fid))
            return {"id": fid, "revision": 1}

    @staticmethod
    def _entry(db, fid, owner=None):
        row = db.execute("SELECT * FROM feedback WHERE id=?", (fid,)).fetchone()
        if row is None or (owner is not None and row["owner"] != owner):
            raise FeedbackError(404, "not_found")
        return row

    @staticmethod
    def _check(row, revision, *, active=True):
        if row["revision"] != revision or (active and row["state"] != "active"):
            raise FeedbackError(409, "feedback_conflict")

    def change(
        self, owner, fid, revision, operation, *, rating=None, reason=None, note="", resolver=None
    ):
        if operation == "edit":
            with self.transaction() as db:
                previous = self._entry(db, fid, owner)
                self._check(previous, revision)
                snapshot = json.loads(previous["snapshot"])
            validate_evaluation(rating, reason, note)
            verified = resolver.resolve(snapshot["target"], snapshot["highlightText"])
            if verified != snapshot:
                raise FeedbackError(422, "source_changed")
        with self.transaction(write=True) as db:
            row = self._entry(db, fid, owner)
            self._check(row, revision, active=operation != "delete")
            if operation == "delete":
                db.execute("DELETE FROM feedback WHERE id=?", (fid,))
                db.execute("UPDATE creation_receipts SET digest=NULL WHERE id=?", (fid,))
                return
            now = timestamp()
            if operation == "edit":
                db.execute(
                    "INSERT INTO versions VALUES (?,?,?,?,?,?)",
                    (fid, revision + 1, rating, reason, note, now),
                )
                state = "active"
            elif operation == "withdraw":
                state = "withdrawn"
                db.execute(
                    "INSERT INTO versions SELECT id,?,rating,reason,note,? FROM versions WHERE id=? AND revision=?",
                    (revision + 1, now, fid, revision),
                )
            else:
                raise ValueError("unknown feedback operation")
            db.execute(
                "UPDATE feedback SET revision=?,state=?,updated=? WHERE id=?",
                (revision + 1, state, now, fid),
            )
            return {"id": fid, "revision": revision + 1, "state": state}

    def assess(self, reviewer, fid, revision, status, result, internal_note, prior_decision):
        if not result.strip() or status not in {"needs_evidence", "accepted", "declined"}:
            raise FeedbackError(422, "invalid_assessment")
        with self.transaction(write=True) as db:
            row = self._entry(db, fid)
            self._check(row, revision)
            latest = db.execute(
                "SELECT COALESCE(MAX(rowid),0) FROM decisions WHERE id=? AND revision=?",
                (fid, revision),
            ).fetchone()[0]
            if latest != prior_decision:
                raise FeedbackError(409, "review_conflict")
            db.execute(
                "INSERT INTO decisions VALUES (?,?,?,?,?,?,?)",
                (fid, revision, status, reviewer, result, internal_note, timestamp()),
            )

    def is_current(self, fid, revision):
        with self.transaction() as db:
            return bool(
                db.execute(
                    "SELECT 1 FROM feedback WHERE id=? AND revision=? AND state='active'",
                    (fid, revision),
                ).fetchone()
            )

    def detail(self, fid, *, owner=None, reviewer=False):
        if owner is None and not reviewer:
            raise ValueError("missing feedback read scope")
        with self.transaction() as db:
            row = self._entry(db, fid, owner)
            if reviewer and row["state"] != "active":
                raise FeedbackError(404, "not_found")
            ver = db.execute(
                "SELECT rating,reason,note FROM versions WHERE id=? AND revision=?",
                (fid, row["revision"]),
            ).fetchone()
            decision = db.execute(
                "SELECT rowid AS decisionVersion,* FROM decisions WHERE id=? AND revision=? ORDER BY rowid DESC LIMIT 1",
                (fid, row["revision"]),
            ).fetchone()
            item = {k: row[k] for k in ("id", "revision", "state", "created", "updated")}
            item.update(
                dict(ver),
                snapshot=json.loads(row["snapshot"]),
                assessment=decision["status"] if decision else "pending",
                result=decision["result"] if decision else None,
                historicalCorrection=None,
                generationChange=None,
            )
            if reviewer:
                item.update(
                    owner=row["owner"],
                    internalNote=decision["internal_note"] if decision else None,
                    decisionVersion=decision["decisionVersion"] if decision else 0,
                )
            return item

    def browse(self, *, owner=None, reviewer=False, filters=None, limit=25, offset=0, stats=False):
        if owner is None and not reviewer:
            raise ValueError("missing feedback read scope")
        clauses, args = [], []
        if reviewer:
            clauses.append("f.state='active'")
        if owner is not None:
            clauses.append("f.owner=?")
            args.append(owner)
        columns = {
            "source": "f.source",
            "rating": "v.rating",
            "reason": "v.reason",
            "status": "COALESCE(d.status,'pending')",
        }
        for key, value in (filters or {}).items():
            if value is not None:
                if key in {"since", "until"}:
                    clauses.append("f.created>=?" if key == "since" else "f.created<?")
                    args.append(value)
                    continue
                if key not in columns:
                    raise ValueError("unknown feedback filter")
                clauses.append(columns[key] + "=?")
                args.append(value)
        base = """ FROM feedback f JOIN versions v ON v.id=f.id AND v.revision=f.revision
                   LEFT JOIN decisions d ON d.rowid=(SELECT MAX(d2.rowid) FROM decisions d2
                   WHERE d2.id=f.id AND d2.revision=f.revision) WHERE """ + " AND ".join(clauses)
        with self.transaction() as db:
            total = db.execute("SELECT COUNT(*)" + base, args).fetchone()[0]
            if stats:
                groups = {
                    key: [
                        dict(row)
                        for row in db.execute(
                            "SELECT "
                            + column
                            + " AS value, COUNT(*) AS count"
                            + base
                            + " GROUP BY "
                            + column
                            + " ORDER BY count DESC,value",
                            args,
                        )
                    ]
                    for key, column in columns.items()
                }
                return {"total": total, "groups": groups}
            rows = db.execute(
                """SELECT f.id,f.revision,f.state,f.source,f.updated,v.rating,v.reason,
                   COALESCE(d.status,'pending') AS assessment"""
                + base
                + " ORDER BY f.updated DESC,f.id LIMIT ? OFFSET ?",
                [*args, limit, offset],
            )
            return {"total": total, "items": [dict(row) for row in rows]}

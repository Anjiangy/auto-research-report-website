# ruff: noqa: F811 -- reuse the real workbench and sealed-report pytest fixtures.
from concurrent.futures import ThreadPoolExecutor
from functools import partial

import test_notes_memory_and_rbac_api as harness
import test_phase2b_fault_matrix_e2e as workbench
from test_phase2b_fault_matrix_e2e import templates, worlds  # noqa: F401
from test_public_content_source import sealed  # noqa: F401
from test_static_cache_and_live_reports import web_build

from research_workbench.feedback_store import FeedbackError, FeedbackStore

BASE = "/api/feedback/v1"


def test_session_scope_and_feedback_lifecycle(worlds, sealed, tmp_path, monkeypatch):
    _, target, file, static = sealed
    web = tmp_path / "published"
    web_build(web, {file.relative_to(static.directory).as_posix(): file.read_bytes()})
    monkeypatch.setattr(
        workbench,
        "WorkbenchConfig",
        partial(
            workbench.WorkbenchConfig, web_dir=web, feedback_reviewer_ids=frozenset({harness.OWNER})
        ),
    )
    api = worlds()
    store = FeedbackStore(api.path.parent)
    route = BASE + "/items"
    body = {
        "target": target,
        "highlightText": "😀",
        "rating": "problem",
        "reason": "other",
        "note": "原始说明",
    }
    headers = {"Idempotency-Key": "client-request"}

    def submit(**changes):
        return api.request("POST", route, json=body | changes, headers=headers)

    assert api.client.get(route).status_code == 401
    api.role("viewer", harness.OTHER)
    api.login(harness.OTHER)
    assert (
        api.request("POST", route, owner=harness.OTHER, json=body, headers=headers).status_code
        == 403
    )
    assert (
        submit(target={"dailyReportId": "private:report", "anchor": target["anchor"]}).status_code
        == 422
    )
    assert submit(highlightText="伪造").status_code == 422
    assert submit(note=" ").status_code == 422
    assert (
        api.client.post(route, json=body, headers=api.headers(csrf=False) | headers).status_code
        == 403
    )
    assert (
        api.client.post(
            route, json=body, headers=api.headers(origin="https://another.example") | headers
        ).status_code
        == 403
    )
    created = submit()
    assert created.status_code == 201, created.text
    fid = created.json()["id"]
    detail = route + "/" + fid
    assert submit().json() == created.json()
    assert submit(note="其他内容").status_code == 409
    assert api.request("GET", detail, owner=harness.OTHER).status_code == 404
    assert api.request("GET", BASE + "/review/items", owner=harness.ADMIN).status_code == 403
    assert api.request("GET", BASE + "/review/stats").json()["total"] == 1
    assert api.request("GET", BASE + "/review/stats?through=2000-01-01").json()["total"] == 0
    assert api.request("GET", BASE + "/review/items?reason=other").json()["total"] == 1
    assessment = {
        "expectedRevision": 1,
        "status": "accepted",
        "result": "已核实",
        "internalNote": "内部说明",
    }
    assert (
        api.request("POST", BASE + f"/review/items/{fid}/decisions", json=assessment).status_code
        == 200
    )
    mine = api.request("GET", detail)
    assert (
        api.request("POST", BASE + f"/review/items/{fid}/decisions", json=assessment).status_code
        == 409
    )
    assert mine.json()["result"] == "已核实" and "内部说明" not in mine.text
    assert api.request("GET", BASE + f"/review/items/{fid}").json()["internalNote"] == "内部说明"
    change = {"expectedRevision": 1, "rating": "helpful"}
    assert api.request("PATCH", detail, json=change).json()["revision"] == 2
    assert api.request("PATCH", detail, json=change).status_code == 409
    assert api.request("GET", detail).json()["assessment"] == "pending"
    (web / file.relative_to(static.directory)).unlink()
    assert api.request("PATCH", detail, json=change | {"expectedRevision": 2}).status_code in (
        404,
        422,
    )
    assert (
        api.request("POST", detail + "/withdraw", json={"expectedRevision": 2}).status_code == 200
    )
    assert api.request("GET", BASE + "/review/stats").json()["total"] == 0
    assert not store.is_current(fid, 2)
    assert api.request("GET", detail).json()["state"] == "withdrawn"
    assert api.request("DELETE", detail + "?expectedRevision=3").status_code == 204
    assert submit().status_code == 410
    assert api.request("GET", detail).status_code == 404
    with store.transaction() as db:
        for table in ["feedback", "versions", "decisions"]:
            assert db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0] == 0


def test_duplicate_and_concurrent_edits_survive_restart(tmp_path, sealed):
    resolver, target, _, _ = sealed
    store = FeedbackStore(tmp_path)

    def create(_):
        return store.create("owner", "stable-key", target, "😀", "helpful", None, "", resolver)

    with ThreadPoolExecutor(4) as pool:
        replies = list(pool.map(create, range(4)))
    assert all(value == replies[0] for value in replies)
    fid = replies[0]["id"]
    store = FeedbackStore(tmp_path)

    def edit(note):
        try:
            return store.change(
                "owner", fid, 1, "edit", rating="helpful", note=note, resolver=resolver
            )["revision"]
        except FeedbackError as exc:
            assert exc.status == 409
            return None

    with ThreadPoolExecutor(2) as pool:
        assert set(pool.map(edit, ["first", "second"])) == {2, None}
    assert store.browse(owner="owner")["total"] == 1


def test_missing_initialized_database_requires_recovery(tmp_path):
    path = FeedbackStore(tmp_path).path
    path.rename(path.with_suffix(".backup"))
    try:
        FeedbackStore(tmp_path)
    except FileNotFoundError:
        assert not path.exists()
    else:
        raise AssertionError("missing feedback database was silently recreated")

"""The private workbench entry. Legacy anonymous routes are never mounted."""

import asyncio
import logging
import math
import os
import shutil
import sqlite3
import stat
from contextlib import asynccontextmanager, closing, suppress
from datetime import datetime
from time import time
from uuid import uuid4

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.exceptions import HTTPException

from .admin import audit_page, with_member_logins
from .archive_backup import RECOVERY_GENERATION_BLOCK
from .archive_contract import (
    ARCHIVE_MIGRATION_PENDING,
    private_artifact_root,
    require_archive_schema,
)
from .config import WorkbenchConfig, authentication_config
from .feedback_api import build_feedback_router
from .feedback_store import FeedbackStore
from .public_content_source import PublicSourceResolver
from .report_release import LiveReportsManager
from .runtime import InstanceLock
from .security import RequestBoundary, StaticCacheToken, error_response
from .web import WorkbenchStaticFiles

LOG = logging.getLogger(__name__)


class _BoundaryFastAPI(FastAPI):
    def __init__(self, *, boundary_config, static_token, **kwargs):
        super().__init__(**kwargs)
        self._boundary_config = boundary_config
        self._static_token = static_token

    def build_middleware_stack(self):
        # ServerErrorMiddleware must send its 500 through the same final boundary.
        return RequestBoundary(
            super().build_middleware_stack(),
            config=self._boundary_config,
            static_token=self._static_token,
        )


async def _live_reports_loop(manager, interval):
    while True:
        await asyncio.sleep(interval)
        if manager.needs_reload():
            await asyncio.to_thread(manager.reload_if_changed)


def _prepare_directory(config):
    if (config.data_dir / ARCHIVE_MIGRATION_PENDING).exists():
        raise ValueError("offline archive candidate validation has not completed")
    previous_version = require_archive_schema(config.database, website=True)
    if previous_version == 3 and not config.artifact_root.exists():
        with closing(sqlite3.connect(config.database.as_uri() + "?mode=ro", uri=True)) as current:
            if current.execute("SELECT 1 FROM wb_research_artifacts LIMIT 1").fetchone():
                raise ValueError("private report files are missing; complete recovery is required")
    config.data_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
    if stat.S_IMODE(config.data_dir.stat().st_mode) & 0o077:
        raise ValueError("workbench data directory must be private (mode 0700)")
    if (config.data_dir / "research.sqlite3").exists():
        raise ValueError("legacy research data must be archived separately")
    if (config.data_dir / "restore-pending.json").exists():
        raise ValueError("offline restore checks have not completed")
    private_artifact_root(config.artifact_root, create=True)
    config.revocation_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
    if stat.S_IMODE(config.revocation_dir.stat().st_mode) & 0o077:
        raise ValueError("revocation directory must be private (mode 0700)")
    if (config.data_dir / ".workbench-initialized").exists() and not config.database.is_file():
        raise ValueError("initialized persistent database is missing; restore review is required")
    if config.database.is_symlink():
        raise ValueError("workbench database must not be a symlink")
    with closing(sqlite3.connect(config.database)) as connection, connection:
        tables = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        if any(not name.startswith(("wb_", "sqlite_")) for name in tables):
            raise ValueError("legacy or unknown tables cannot be adopted")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS wb_runtime_meta (key TEXT PRIMARY KEY, value TEXT)"
        )
        for key, value in (
            ("audience", "private-workbench"),
            ("version", "1"),
            ("origin", config.origin),
        ):
            row = connection.execute(
                "SELECT value FROM wb_runtime_meta WHERE key=?", (key,)
            ).fetchone()
            if row is not None and row[0] != value:
                raise ValueError("workbench data directory belongs to another deployment")
            connection.execute("INSERT OR IGNORE INTO wb_runtime_meta VALUES (?, ?)", (key, value))
    config.database.chmod(0o600)
    journal = config.revocation_dir / "research-deletions.jsonl"
    descriptor = os.open(
        journal, os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600
    )
    os.close(descriptor)


def _services(config, auth_config, github, engine_client, dispatcher_factory, clock):
    from .auth import AuthService, AuthStore, require_admin, require_member
    from .research import RemoteDispatcher, ResearchConfig, ResearchService, ResearchStore
    from .research.artifact_client import EngineClient

    class AdminDisplayResearchStore(ResearchStore):
        # The research module still owns authorization, ordering, timing and accounting.
        def admin_queue(self, user, *, limit=20, offset=0):
            payload = super().admin_queue(user, limit=limit, offset=offset)
            return with_member_logins(config.database, payload, "jobs")

        def admin_usage(self, user, *, day=None):
            payload = super().admin_usage(user, day=day)
            return with_member_logins(config.database, payload, "usage")

    auth_store = AuthStore(config.database, clock=clock)
    auth = AuthService(auth_config, auth_store, github=github)
    auth.initialize()
    research = AdminDisplayResearchStore(
        config.database,
        member_resolver=auth_store.require_active_member,
        config=ResearchConfig(
            report_retention_seconds=config.report_days * 86400,
            artifact_root=config.artifact_root,
            study_retention_seconds=config.study_days * 86400,
            max_active_jobs=config.global_active_limit,
            deletion_journal=config.revocation_dir / "research-deletions.jsonl",
            audit_retention_seconds=config.audit_days * 86400,
        ),
        clock=clock,
    )
    require_archive_schema(config.database, website=True)
    research.prune()
    research.process_artifact_operations(limit=20)
    client = engine_client if engine_client is not None else EngineClient(config.engine)
    factory = dispatcher_factory or RemoteDispatcher
    worker = factory(research, client, clock=clock)
    service = ResearchService(
        research,
        member_dependency=require_member,
        admin_dependency=require_admin,
        worker=worker,
        model_identity=lambda: {"generationConfig": config.engine.generation_config}
        if config.engine
        else {"unconfigured": True},
    )
    return auth, research, worker, service


def _maintenance(config, store, clock):
    store.prune()
    store.process_artifact_operations(limit=20)
    now = clock()
    retention = config.audit_days * 86400
    with closing(sqlite3.connect(config.database)) as connection, connection:
        for table in ("wb_auth_oauth", "wb_auth_invitations", "wb_auth_notices"):
            connection.execute(f"DELETE FROM {table} WHERE expires_at<=?", (now,))
        connection.execute("DELETE FROM wb_auth_audit WHERE created_at<=?", (now - retention,))
        connection.execute(
            "DELETE FROM wb_auth_sessions WHERE expires_at<=? OR (revoked_at IS NOT NULL AND revoked_at<=?)",
            (now - retention, now - retention),
        )


async def _maintenance_loop(application, config, store, clock):
    while True:
        await asyncio.sleep(300)
        try:
            await asyncio.to_thread(_maintenance, config, store, clock)
            application.state.maintenance_failed = False
        except Exception as exc:
            application.state.maintenance_failed = True
            LOG.error("Workbench maintenance failed (%s)", type(exc).__name__)


async def _agent_outbox_loop(config, worker, interval):
    def tick():
        if not (config.data_dir / RECOVERY_GENERATION_BLOCK).exists():
            worker.enqueue_expired_reports()
            worker.run_once()

    while True:
        # Cancelling to_thread alone leaves its SQLite work running. Drain the
        # bounded batch before lifespan closes the owner-private connection pool.
        task = asyncio.create_task(asyncio.to_thread(tick))
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await task
            except Exception as exc:
                LOG.error("Agent outbox failed (%s)", type(exc).__name__)
            raise
        except Exception as exc:
            LOG.error("Agent outbox failed (%s)", type(exc).__name__)
        await asyncio.sleep(interval)


def _generation_storage_ready(config):
    try:
        return all(
            shutil.disk_usage(path).free >= config.minimum_free_bytes
            for path in (config.data_dir, config.artifact_root)
        )
    except OSError:
        return False


def create_app(
    *,
    config=None,
    auth_config=None,
    github=None,
    engine_client=None,
    dispatcher_factory=None,
    clock=time,
    live_reports_poll_interval=1.0,
    agent_systemone_client=None,
    agent_answer_generator=None,
    agent_skill_registry=None,
    integration_secret_resolver=None,
    agent_heartbeat_seconds=15.0,
    agent_disconnect_grace_seconds=15.0,
    agent_outbox_poll_interval=2.0,
):
    """Constructor injection is for controlled tests; no fake-identity environment mode exists."""
    from .auth import AuthSecurityMiddleware, require_admin
    from .auth.service import require_agent_member

    config = config or WorkbenchConfig.from_env()
    auth_config = auth_config or authentication_config(config)
    if not auth_config.configured or auth_config.workbench_origin != config.origin:
        raise ValueError(
            "auth must use the configured workbench origin and real session implementation"
        )
    if live_reports_poll_interval <= 0:
        raise ValueError("live reports polling interval must be positive")
    if (
        type(agent_outbox_poll_interval) not in (int, float)
        or not math.isfinite(agent_outbox_poll_interval)
        or agent_outbox_poll_interval <= 0
    ):
        raise ValueError("agent outbox polling interval must be positive and finite")
    static_token = StaticCacheToken()
    live_reports = None
    static = (
        WorkbenchStaticFiles(config.web_dir, cache_token=static_token)
        if config.web_dir is not None
        else None
    )

    def generation_ready():
        worker = getattr(application.state, "research_worker", None)
        return (
            not config.maintenance
            and not (config.data_dir / RECOVERY_GENERATION_BLOCK).exists()
            and not getattr(application.state, "maintenance_failed", False)
            and worker is not None
            and worker.ready()
            and _generation_storage_ready(config)
        )

    @asynccontextmanager
    async def lifespan(application):
        nonlocal live_reports
        with InstanceLock(config.data_dir):
            _prepare_directory(config)
            auth, store, worker, research = _services(
                config,
                auth_config,
                github,
                engine_client,
                dispatcher_factory,
                clock,
            )
            descriptor = os.open(
                config.data_dir / ".workbench-initialized",
                os.O_WRONLY | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0),
                0o600,
            )
            os.close(descriptor)
            application.state.workbench_auth = auth
            application.state.research_store = store
            application.state.research_worker = worker
            # A repeated controlled lifespan must not accumulate stale feature routes.
            application.router.routes = list(base_routes)
            application.include_router(auth.router)
            application.include_router(research.router)
            kb_store = runtime_router = outbox_task = maintenance_task = reports_task = None
            try:
                # The archive gate above verifies both legacy and workspace v4.
                # Detection itself is read-only; startup never upgrades a v3 DB.
                with closing(
                    sqlite3.connect(config.database.as_uri() + "?mode=ro", uri=True)
                ) as connection:
                    v4 = connection.execute(
                        "SELECT value FROM wb_runtime_meta WHERE key='workbench_schema_version'"
                    ).fetchone() == ("4",)
                if v4:
                    from .agent_notes import build_agent_notes_router
                    from .agent_runtime import build_agent_runtime_router
                    from .agent_skills import (
                        AgentOutboxWorker,
                        ResearchSkillBridge,
                        build_agent_skills_router,
                    )
                    from .agent_storage import ControlPlaneStore, UserKBStore

                    control_store = ControlPlaneStore(config.database, clock=clock)
                    kb_store = UserKBStore(config.data_dir, clock=clock)
                    shared = dict(
                        member_dependency=require_agent_member,
                        control_store=control_store,
                        kb_store=kb_store,
                        research_store=store,
                        auth_config=auth_config,
                        clock=clock,
                    )
                    skills_router = build_agent_skills_router(
                        **shared, readiness_check=generation_ready
                    )
                    # Bridges are stateless: both use the same canonical private
                    # drafts. Runtime keyword arguments and callId match directly.
                    skills_bridge = ResearchSkillBridge(control_store, kb_store, store, clock=clock)
                    runtime_router = build_agent_runtime_router(
                        **shared,
                        systemone_client=agent_systemone_client,
                        answer_generator=agent_answer_generator,
                        skill_registry=agent_skill_registry,
                        research_draft_creator=skills_bridge.create_draft,
                        heartbeat_seconds=agent_heartbeat_seconds,
                        disconnect_grace_seconds=agent_disconnect_grace_seconds,
                    )
                    notes_router = build_agent_notes_router(
                        **shared,
                        integration_secret_resolver=integration_secret_resolver,
                    )
                    notes_router.service.public_source_resolver = PublicSourceResolver(
                        static, live_manager=lambda: live_reports
                    )
                    feedback_router = build_feedback_router(
                        FeedbackStore(config.data_dir, config.revocation_dir),
                        notes_router.service.public_source_resolver,
                        config.feedback_reviewer_ids,
                    )
                    outbox = AgentOutboxWorker(control_store, kb_store, store, clock=clock)
                    application.state.control_store = control_store
                    application.state.user_kb_store = kb_store
                    application.state.agent_runtime = runtime_router.service
                    application.state.agent_skills = skills_bridge
                    application.state.agent_outbox_worker = outbox
                    for router in (skills_router, runtime_router, notes_router, feedback_router):
                        application.include_router(router)
                    outbox_task = asyncio.create_task(
                        _agent_outbox_loop(config, outbox, agent_outbox_poll_interval)
                    )
                if static is not None:
                    application.mount("/", static, name="workbench-static")
                _maintenance(config, store, clock)
                application.state.maintenance_failed = False
                if not (config.data_dir / RECOVERY_GENERATION_BLOCK).exists():
                    worker.start()
                maintenance_task = asyncio.create_task(
                    _maintenance_loop(application, config, store, clock)
                )
                if config.reports_dir is not None:
                    live_reports = LiveReportsManager(config.reports_dir)
                    if static is not None:
                        static.live_reports = live_reports
                    await asyncio.to_thread(live_reports.reload_if_changed)
                    reports_task = asyncio.create_task(
                        _live_reports_loop(live_reports, live_reports_poll_interval)
                    )
                yield
            finally:
                if reports_task is not None:
                    reports_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await reports_task
                if live_reports is not None:
                    await asyncio.to_thread(live_reports.close)
                for task in (maintenance_task, outbox_task):
                    if task is not None:
                        task.cancel()
                        with suppress(asyncio.CancelledError):
                            await task
                if runtime_router is not None:
                    await runtime_router.service.aclose()
                if kb_store is not None:
                    await asyncio.to_thread(kb_store.pool.close_all)
                await asyncio.to_thread(worker.stop)
                application.state.workbench_auth = None
                application.state.research_worker = None
                application.state.research_store = None
                for name in (
                    "control_store",
                    "user_kb_store",
                    "agent_runtime",
                    "agent_skills",
                    "agent_outbox_worker",
                ):
                    setattr(application.state, name, None)

    application = _BoundaryFastAPI(
        boundary_config=config,
        static_token=static_token,
        title="Private research workbench",
        version="4.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    application.state.workbench_config = config

    def notes_path(path):
        return path.rstrip("/") == "/notes/export" or any(
            path.rstrip("/") == prefix or path.startswith(prefix + "/")
            for prefix in ("/api/notes", "/api/integrations/notes")
        )

    def notes_error(status, code, message, headers=None):
        return JSONResponse(
            {"error": {"code": code, "message": message, "requestId": str(uuid4())}},
            status_code=status,
            headers=headers,
        )

    @application.exception_handler(HTTPException)
    async def safe_http_error(request: Request, exc):
        detail = exc.detail
        if notes_path(request.url.path) and getattr(application.state, "control_store", None):
            from .agent_notes.validation import MESSAGES

            code = detail.get("code") if isinstance(detail, dict) else None
            if code not in MESSAGES:
                code = {404: "not_found", 422: "validation_failed"}.get(
                    exc.status_code, "invalid_request"
                )
            return notes_error(exc.status_code, code, MESSAGES[code], exc.headers)
        if (
            isinstance(detail, dict)
            and isinstance(detail.get("code"), str)
            and isinstance(detail.get("message"), str)
        ):
            return JSONResponse(
                {"detail": detail}, status_code=exc.status_code, headers=exc.headers
            )
        if exc.status_code == 404:
            return error_response(404, "not_found", "内容不存在、已到期或当前账号无法访问。")
        return error_response(
            exc.status_code, "request_rejected", "请求未完成，请检查输入或重新登录。"
        )

    @application.exception_handler(RequestValidationError)
    async def invalid_input(request: Request, exc):
        # Pydantic error details can contain the original private input.
        if notes_path(request.url.path) and getattr(application.state, "control_store", None):
            return notes_error(422, "validation_failed", "输入内容无效，请检查后重试。")
        return error_response(422, "invalid_input", "输入内容无效，请检查后重试。")

    @application.get("/healthz")
    async def health():
        result = {"status": "ok", "service": "private-research-workbench"}
        if live_reports is not None:
            result["liveReports"] = live_reports.summary()
        return result

    @application.get("/readyz")
    async def ready():
        if not generation_ready():
            return error_response(503, "not_ready", "研究服务暂不可接收新的生成。")
        try:
            with closing(
                sqlite3.connect(config.database.as_uri() + "?mode=rw", uri=True, timeout=1)
            ) as connection:
                marker = connection.execute(
                    "SELECT value FROM wb_runtime_meta WHERE key='audience'"
                ).fetchone()
                if marker != ("private-workbench",):
                    raise sqlite3.OperationalError("invalid database role")
        except sqlite3.Error:
            return error_response(503, "not_ready", "研究服务暂不可接收新的生成。")
        return {"status": "ready", "service": "private-research-workbench"}

    async def generation_readiness(request):
        path = request.url.path.rstrip("/")
        v4 = getattr(application.state, "control_store", None) is not None
        if (
            v4
            and (config.data_dir / RECOVERY_GENERATION_BLOCK).exists()
            and request.method not in {"GET", "HEAD", "OPTIONS"}
            and notes_path(path)
        ):
            return notes_error(503, "storage_unavailable", "研究服务暂不可修改，请稍后重试。")
        if (config.data_dir / RECOVERY_GENERATION_BLOCK).exists() and (
            (
                request.method not in {"GET", "HEAD", "OPTIONS"}
                and (
                    path.startswith(("/api/research/", "/api/admin/"))
                    or (v4 and path.startswith(("/api/agent/", "/api/feedback/")))
                )
            )
            or (
                v4
                and request.method == "GET"
                and path.startswith("/api/agent/turns/")
                and path.endswith("/events")
            )
        ):
            return error_response(503, "not_ready", "研究服务暂不可修改，请稍后重试。")
        generation = (
            request.method == "POST"
            and path.startswith("/api/research/studies/")
            and (path.endswith("/jobs") or path.endswith("/retry"))
        )
        if generation and not generation_ready():
            return error_response(503, "not_ready", "研究服务暂不可接收新的生成，请稍后重试。")
        return None

    class GenerationReadinessMiddleware:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            if scope["type"] == "http":
                response = await generation_readiness(Request(scope))
                if response is not None:
                    return await response(scope, receive, send)
            await self.app(scope, receive, send)

    @application.get("/api/admin/audit")
    def audit(
        user=Depends(require_admin),
        limit: int = Query(default=50, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=1000000),
        action: str | None = Query(
            default=None, min_length=1, max_length=80, pattern=r"^[a-z][a-z0-9_.]*$"
        ),
        actor: str | None = Query(default=None, min_length=1, max_length=81),
        target: str | None = Query(default=None, min_length=1, max_length=81),
        result: str | None = Query(
            default=None, pattern=r"^(success|failed|denied|unchanged|unknown)$"
        ),
        from_time: datetime | None = Query(default=None, alias="from"),
        until_time: datetime | None = Query(default=None, alias="until"),
    ):
        dates = (from_time, until_time)
        if any(value is not None and value.utcoffset() is None for value in dates) or (
            from_time is not None and until_time is not None and from_time >= until_time
        ):
            return error_response(422, "invalid_filter", "请选择有效且先后正确的起止日期。")
        return audit_page(
            config.database,
            limit=limit,
            offset=offset,
            action=action,
            actor=actor,
            target=target,
            result=result,
            from_at=from_time.timestamp() if from_time is not None else None,
            until_at=until_time.timestamp() if until_time is not None else None,
        )

    @application.get("/research", include_in_schema=False)
    async def research_page():
        return RedirectResponse("/#/research", status_code=303)

    application.add_middleware(AuthSecurityMiddleware, config=auth_config)
    application.add_middleware(GenerationReadinessMiddleware)
    base_routes = list(application.router.routes)
    return application

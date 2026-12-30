"""FastAPI application factory and ASGI entry point."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx2
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import register_exception_handlers
from app.api.v1.router import router as api_v1_router
from app.core.config import Settings, get_settings
from app.core.db import dispose_engine, get_session_factory
from app.core.logging import configure_logging
from app.core.middleware import RequestIdMiddleware, SecurityHeadersMiddleware
from app.domains.assistant.chat_turns import TurnRegistry
from app.domains.assistant.usage import AsyncUsageGate, UsageCoordinator

logger = logging.getLogger(__name__)

# The shared assistant HTTP client lives for the application lifespan (feature
# 48, AST-02). The connect timeout is the lower bound of the validated
# ``assistant_request_timeout_seconds`` range (10-600), capped by the configured
# whole-turn timeout; the pool is bounded for concurrent provider turns.
_ASSISTANT_CONNECT_TIMEOUT_SECONDS = 10.0
_ASSISTANT_MAX_CONNECTIONS = 20
_ASSISTANT_MAX_KEEPALIVE_CONNECTIONS = 10


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the application from ``settings`` (or the process settings)."""

    resolved = settings or get_settings()
    configure_logging(resolved.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logger.info(
            "service_starting service=%s version=%s environment=%s",
            resolved.app_name,
            resolved.app_version,
            resolved.environment,
        )
        request_timeout = float(resolved.assistant_request_timeout_seconds)
        assistant_http = httpx2.AsyncClient(
            follow_redirects=False,
            timeout=httpx2.Timeout(
                request_timeout,
                connect=min(_ASSISTANT_CONNECT_TIMEOUT_SECONDS, request_timeout),
            ),
            limits=httpx2.Limits(
                max_connections=_ASSISTANT_MAX_CONNECTIONS,
                max_keepalive_connections=_ASSISTANT_MAX_KEEPALIVE_CONNECTIONS,
            ),
        )
        app.state.assistant_http = assistant_http
        app.state.assistant_turn_registry = TurnRegistry()
        assistant_usage = UsageCoordinator(
            get_session_factory(),
            rate_limit_per_minute=resolved.assistant_rate_limit_per_minute,
            actor_daily_token_budget=resolved.assistant_daily_token_budget,
            company_daily_token_budget=resolved.assistant_company_daily_token_budget,
        )
        app.state.assistant_usage_coordinator = assistant_usage
        app.state.assistant_usage_gate = AsyncUsageGate(assistant_usage)
        try:
            yield
        finally:
            logger.info("service_stopping service=%s", resolved.app_name)
            await assistant_http.aclose()
            dispose_engine()

    app = FastAPI(
        title=resolved.app_name,
        version=resolved.app_version,
        lifespan=lifespan,
        docs_url="/docs" if resolved.environment == "local" else None,
        redoc_url="/redoc" if resolved.environment == "local" else None,
        openapi_url="/openapi.json" if resolved.environment == "local" else None,
    )
    app.state.settings = resolved

    app.add_middleware(RequestIdMiddleware, header_name=resolved.request_id_header)

    if resolved.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=resolved.cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=[resolved.request_id_header],
        )

    # Added last so it is the outermost middleware: headers are stamped on
    # normal responses, error-envelope responses and CORS preflights alike.
    app.add_middleware(SecurityHeadersMiddleware, environment=resolved.environment)

    register_exception_handlers(app)
    app.include_router(api_v1_router, prefix=resolved.api_v1_prefix)

    @app.get("/", include_in_schema=False)
    def root() -> dict[str, str]:
        return {
            "service": resolved.app_name,
            "version": resolved.app_version,
            "docs": app.docs_url or "/docs",
            "openapi": app.openapi_url or "/openapi.json",
            "health": f"{resolved.api_v1_prefix}/health",
            "ready": f"{resolved.api_v1_prefix}/ready",
        }

    return app


app = create_app()

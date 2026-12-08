"""FastAPI application factory and ASGI entry point."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import register_exception_handlers
from app.api.v1.router import router as api_v1_router
from app.core.config import Settings, get_settings
from app.core.db import dispose_engine
from app.core.logging import configure_logging
from app.core.middleware import RequestIdMiddleware, SecurityHeadersMiddleware

logger = logging.getLogger(__name__)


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
        try:
            yield
        finally:
            logger.info("service_stopping service=%s", resolved.app_name)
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

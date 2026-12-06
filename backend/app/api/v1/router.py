"""Version 1 API router composition."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.routes import documents, health, imports, jobs
from app.domains.identity.routes import router as identity_router

router = APIRouter()
router.include_router(health.router)
router.include_router(identity_router)
router.include_router(jobs.router)
router.include_router(documents.router)
router.include_router(imports.router)

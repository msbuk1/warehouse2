"""Version 1 API router composition."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.routes import health

router = APIRouter()
router.include_router(health.router)

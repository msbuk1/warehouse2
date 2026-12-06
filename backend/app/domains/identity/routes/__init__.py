"""Identity HTTP routes."""

from __future__ import annotations

from fastapi import APIRouter

from app.domains.identity.routes import admin, audit, auth

router = APIRouter()
router.include_router(auth.router)
router.include_router(admin.router)
router.include_router(audit.router)

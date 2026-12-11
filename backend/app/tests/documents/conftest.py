"""Fixtures for the document-designer tests (feature 28).

Mirrors the purchasing fixtures, plus a truncate/reseed step for the
document-designer tables: the migration seeds (singleton profile + four
default templates) are re-inserted from ``fields.SEED_TEMPLATES`` after
every truncate so each test starts from the migrated state.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.db import get_db
from app.domains.documents.fields import SEED_TEMPLATES
from app.domains.documents.models import (
    CompanyDocumentProfile,
    DocumentTemplate,
)
from app.domains.finance.ledger.service import seed_ledger_defaults
from app.domains.identity.seed import SeedResult, seed_identity
from app.tests.identity.conftest import ADMIN_LOGIN, ADMIN_PASSWORD, sign_in
from app.tests.masterdata_helpers import truncate_master_data

DOCUMENT_TABLES = (
    "company_document_profile",
    "document_template",
    "document_logo",
    "attachment",
)


def truncate_documents(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_truncate"))
        connection.execute(
            text(f"TRUNCATE TABLE {', '.join(DOCUMENT_TABLES)} RESTART IDENTITY CASCADE")
        )
        connection.execute(text("ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_truncate"))


def seed_documents(session: Session) -> None:
    """Insert the seeded profile row and default templates (migration state)."""
    session.add(CompanyDocumentProfile(id=1))
    session.flush()
    for seed in SEED_TEMPLATES:
        session.add(
            DocumentTemplate(
                id=seed.id,
                document_type=seed.document_type,
                name=seed.name,
                is_default=True,
                is_active=True,
                page_width_mm=seed.page_width_mm,
                page_height_mm=seed.page_height_mm,
                margin_mm=seed.margin_mm,
                layout=seed.layout,
                created_by="system",
                updated_by="system",
            )
        )
    session.commit()


@pytest.fixture()
def doc_session(platform_engine: Engine) -> Iterator[Session]:
    truncate_master_data(platform_engine)
    truncate_documents(platform_engine)
    with Session(platform_engine, expire_on_commit=False) as session:
        seed_identity(session, admin_login=ADMIN_LOGIN, admin_password=ADMIN_PASSWORD)
        seed_ledger_defaults(session)
        session.commit()
        seed_documents(session)
        yield session
        session.rollback()
    truncate_documents(platform_engine)
    truncate_master_data(platform_engine)


@pytest.fixture()
def seeded_doc(doc_session: Session) -> SeedResult:
    return seed_identity(
        doc_session,
        admin_login=ADMIN_LOGIN,
        admin_password=ADMIN_PASSWORD,
    )


@pytest.fixture()
def doc_client(
    app: FastAPI,
    doc_session: Session,
    platform_engine: Engine,
    tmp_path: Path,
) -> Iterator[TestClient]:
    app.state.settings.attachment_root = str(tmp_path / "attachments")
    factory = sessionmaker(bind=platform_engine, expire_on_commit=False)

    def override_get_db() -> Iterator[Session]:
        with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def admin_client(doc_client: TestClient, platform_engine: Engine) -> TestClient:
    sign_in(doc_client, platform_engine, ADMIN_LOGIN, ADMIN_PASSWORD)
    return doc_client

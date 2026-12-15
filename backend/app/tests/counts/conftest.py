"""Fixtures for the stock-count tests (feature 20).

Counts ride on the stock engine, so these tests reuse the stock fixtures
(identity + ledger seeds, adjustment expense account, open fiscal year)
rather than duplicating them, mirroring the lots suite.
"""

from __future__ import annotations

from app.tests.stock.conftest import admin_client, stock_client, stock_session  # noqa: F401

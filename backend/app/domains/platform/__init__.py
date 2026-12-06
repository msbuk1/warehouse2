"""Shared platform primitives used by every domain slice.

The platform package owns money and quantity precision, document numbering and
lineage, auditing, the transactional outbox, idempotency, jobs and the shared
CSV import engine. It has no business rules of its own.
"""

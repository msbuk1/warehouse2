# Transactional Integrity and WAC Valuation

To ensure financial accuracy and data integrity, we use a cached Moving Average Cost (WAC) on the Product record. All inventory changes must be handled by an atomic Transaction Engine that uses pessimistic locking on the Product record during "Stock IN" operations to prevent race conditions. Retroactive cost changes are prohibited; instead, "Financial Adjustment" transactions are used to correct valuation moving forward.

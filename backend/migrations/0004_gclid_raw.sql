-- Store the raw gclid so failed conversions can be replayed by DB id
-- without needing to supply the gclid again.
-- Cleared to NULL after a successful upload (privacy hygiene).
ALTER TABLE conversions ADD COLUMN gclid_raw TEXT;

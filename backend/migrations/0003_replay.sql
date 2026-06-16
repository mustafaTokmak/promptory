-- Track how many times a failed conversion has been manually replayed.
ALTER TABLE conversions ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;

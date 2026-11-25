-- LINE binding moves from locations to users: a user binds their LINE account and
-- picks the location their LINE photos go to. Every statement is idempotent.

ALTER TABLE users ADD COLUMN IF NOT EXISTS line_user_id VARCHAR(255) UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS line_location_id UUID REFERENCES locations(id) ON DELETE SET NULL;

-- Existing LINE IDs on locations are discarded by design (owner decision 2026-11-25).
-- Dropping the column also drops its UNIQUE constraint and idx_locations_line_user_id.
ALTER TABLE locations DROP COLUMN IF EXISTS line_user_id;

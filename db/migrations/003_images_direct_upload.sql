-- Admins can upload a photo for interpretation on the web, so an image no longer always has a
-- LINE sender. Idempotent: dropping NOT NULL on a nullable column is a no-op.
ALTER TABLE images ALTER COLUMN line_user_id DROP NOT NULL;

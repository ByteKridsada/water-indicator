-- Registry of test-strip brands, each with one colour-chart image. Every statement is idempotent.

CREATE TABLE IF NOT EXISTS strip_brands (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                VARCHAR(255) NOT NULL,
    description         TEXT,
    chart_image_path    TEXT,
    created_by_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_strip_brands_name_lower ON strip_brands (lower(name));

-- CREATE TRIGGER has no IF NOT EXISTS, so drop first.
DROP TRIGGER IF EXISTS set_updated_at_strip_brands ON strip_brands;
CREATE TRIGGER set_updated_at_strip_brands
    BEFORE UPDATE ON strip_brands
    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- Default strip brand, and the one brand a team has chosen. Every statement is idempotent.

ALTER TABLE strip_brands ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;

-- at most one default brand
CREATE UNIQUE INDEX IF NOT EXISTS uq_strip_brands_one_default ON strip_brands (is_default) WHERE is_default;

-- deleting a brand sends the teams that chose it back to the default
ALTER TABLE teams ADD COLUMN IF NOT EXISTS strip_brand_id UUID REFERENCES strip_brands(id) ON DELETE SET NULL;

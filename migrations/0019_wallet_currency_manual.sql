ALTER TABLE users ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE payment_methods ADD COLUMN max_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN fee_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN fee_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN bonus_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN bonus_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE payment_methods ADD COLUMN qr_image TEXT;
UPDATE currencies SET enabled = CASE WHEN code IN ('USD','INR','NPR') THEN 1 ELSE 0 END;
UPDATE payment_methods SET enabled = 0 WHERE kind = 'stars';
CREATE TABLE manual_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  method_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount REAL NOT NULL,
  proof_data TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  credited_amount INTEGER,
  admin_note TEXT,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);
CREATE INDEX manual_topups_status ON manual_topups(status, id DESC);
CREATE INDEX manual_topups_user ON manual_topups(user_id, id DESC);
UPDATE settings SET value = '41.75' WHERE key = 'stars_per_usd' AND value = '77';

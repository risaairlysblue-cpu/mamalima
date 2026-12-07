-- 段階4：お客さまのマイページ・顧客管理

-- 予約ごとの「確認・変更ページ」の鍵、お子さまの生年月日、顧客、変更日時
ALTER TABLE bookings ADD COLUMN manage_token TEXT;
ALTER TABLE bookings ADD COLUMN child_birth TEXT;          -- 'YYYY-MM-DD'（以前の予約は空）
ALTER TABLE bookings ADD COLUMN customer_id INTEGER;
ALTER TABLE bookings ADD COLUMN changed_at TEXT;           -- お客さまが日時を変更した日時
UPDATE bookings SET manage_token = lower(hex(randomblob(16))) WHERE manage_token IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_manage ON bookings (manage_token);
CREATE INDEX IF NOT EXISTS idx_bookings_email ON bookings (email);

-- 顧客（メールアドレスごと）。メモは管理画面だけで使う
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,                              -- 小文字にそろえたもの
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO customers (email, created_at)
  SELECT lower(trim(email)), MIN(created_at) FROM bookings GROUP BY lower(trim(email));
UPDATE bookings SET customer_id = (SELECT id FROM customers WHERE customers.email = lower(trim(bookings.email))) WHERE customer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings (customer_id);

-- マイページのログイン用リンク（30分・1回だけ）。鍵そのものは保存せず、変換した値だけを保存する
CREATE TABLE IF NOT EXISTS my_logins (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

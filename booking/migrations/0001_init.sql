-- 予約データの保存場所（Cloudflare D1）

-- 予約
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,      -- 二重送信の防止用
  menu_id TEXT NOT NULL,
  date TEXT NOT NULL,                   -- 日本時間の日付 'YYYY-MM-DD'
  time_label TEXT NOT NULL,             -- '10:00〜10:30'
  start_min INTEGER NOT NULL,           -- 開始（0時からの分）
  end_min INTEGER NOT NULL,             -- 終了（0時からの分）
  resource TEXT NOT NULL,               -- 'teacher'（講師1人の枠）または 'seats'（定員制）
  status TEXT NOT NULL DEFAULT 'confirmed', -- 'confirmed' / 'cancelled'
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  email TEXT NOT NULL,
  tel TEXT NOT NULL,
  child_name TEXT NOT NULL,
  child_age TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  answers TEXT NOT NULL DEFAULT '{}',   -- 追加の質問（撮影の希望など）
  first_time TEXT NOT NULL,             -- 'yes' / 'no'
  created_at TEXT NOT NULL,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings (date, status);

-- 設定（予約受付のオン・オフなど）
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO settings (key, value) VALUES ('accepting', '0');

-- 管理画面のログイン失敗の記録（パスワードの総当たり防止）
CREATE TABLE IF NOT EXISTS login_failures (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures (ip_hash, at);

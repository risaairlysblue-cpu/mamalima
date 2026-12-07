-- リマインド配信予約・メッセージテンプレート・お客さまのLINE連携

-- メッセージテンプレート（いつ・誰に・どの方法で・どんな文面を送るか）
CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE,                        -- 最初から用意したもの（remind_day_before など）。自作は空
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  channel TEXT NOT NULL DEFAULT 'auto',   -- auto（LINE優先・なければメール）/ mail / line
  timing TEXT NOT NULL,                   -- after_booking / days_before / hours_before / after_end_hours / after_end_days / pay_due_before / at
  offset INTEGER NOT NULL DEFAULT 0,      -- 何日・何時間
  at_time TEXT NOT NULL DEFAULT '18:00',  -- 日単位のときの時刻（日本時間）
  at_datetime TEXT,                       -- 「任意の日時」（日本時間 'YYYY-MM-DDTHH:MM'）
  menus TEXT NOT NULL DEFAULT '*',        -- 対象のレッスン（カンマ区切りのID、* は全部）
  cond TEXT NOT NULL DEFAULT '',          -- '' / payment（お振込みのある予約）/ unpaid（送る時点で未入金）
  subject TEXT NOT NULL DEFAULT '',       -- メールの件名（LINEでは使わない）
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 配信予約（予約1件 × テンプレート1つ につき1行。二重配信を防ぐ）
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL,
  template_id INTEGER NOT NULL,
  send_at TEXT NOT NULL,                  -- 送る日時（UTC）
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled / sending / sent / failed / cancelled / skipped
  channel TEXT,                           -- 実際に送った方法 line / mail
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sent_at TEXT,
  UNIQUE (booking_id, template_id)
);
CREATE INDEX IF NOT EXISTS idx_deliveries_due ON deliveries (status, send_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_booking ON deliveries (booking_id);

-- お客さまのLINE（プロラインのユーザーID）と、確認済みのメールアドレスの組み合わせ
CREATE TABLE IF NOT EXISTS line_links (
  uid TEXT NOT NULL,
  email TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  PRIMARY KEY (uid, email)
);

ALTER TABLE bookings ADD COLUMN line_uid TEXT;      -- 確認済みのLINE（プロラインのユーザーID）
ALTER TABLE bookings ADD COLUMN line_pending TEXT;  -- 確認待ちのLINE
ALTER TABLE bookings ADD COLUMN line_code TEXT;     -- 予約完了画面に出す4けたの番号
ALTER TABLE bookings ADD COLUMN line_token TEXT;    -- LINEに送る確認ページの合言葉
ALTER TABLE bookings ADD COLUMN line_tries INTEGER NOT NULL DEFAULT 0;

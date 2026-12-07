-- 銀行振込の管理
ALTER TABLE bookings ADD COLUMN amount INTEGER NOT NULL DEFAULT 0; -- お振込み金額（円）。0 はお振込みなし
ALTER TABLE bookings ADD COLUMN pay_due TEXT;      -- お振込み期限 'YYYY-MM-DD'
ALTER TABLE bookings ADD COLUMN paid_at TEXT;      -- 入金済みにした日時
ALTER TABLE bookings ADD COLUMN pay_mail_at TEXT;  -- 振込先のお知らせを送った日時
ALTER TABLE bookings ADD COLUMN nudged_at TEXT;    -- 入金のお願いを送った日時

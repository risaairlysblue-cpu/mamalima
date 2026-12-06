-- 前日リマインドとGoogleカレンダー登録のための列
ALTER TABLE bookings ADD COLUMN reminded_at TEXT;   -- 前日リマインドを送った日時（送っていなければ空）
ALTER TABLE bookings ADD COLUMN cal_event_id TEXT;  -- Googleカレンダーの予定ID（登録していなければ空）

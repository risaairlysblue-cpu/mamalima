-- 外部システム連携の記録（接続状況・エラー履歴）。お客さまの個人情報は入れない
CREATE TABLE IF NOT EXISTS integration_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service TEXT NOT NULL,   -- 'proline' / 'gas' / 'line_notify' など
  action TEXT NOT NULL,    -- 'test' / 'send' など
  ok INTEGER NOT NULL,     -- 1 = 成功 / 0 = 失敗
  detail TEXT NOT NULL DEFAULT '', -- 失敗の理由（短い記号）
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_integration_log ON integration_log (service, at);

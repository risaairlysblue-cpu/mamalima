// 予約データの読み書き（Cloudflare D1）
// 個人情報はこのファイルの外でログに出さないこと。

export async function getSetting(db, key, fallback = null) {
  if (!db) return fallback;
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?1').bind(key).first();
  return row ? row.value : fallback;
}

export async function setSetting(db, key, value) {
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, String(value))
    .run();
}

export async function isAccepting(db) {
  return (await getSetting(db, 'accepting', '0')) === '1';
}

// 空き状況の計算に使う、確定済みの予約（今日以降）
export async function confirmedBookings(db, fromDate) {
  if (!db) return [];
  const { results } = await db
    .prepare("SELECT menu_id, date, time_label FROM bookings WHERE status = 'confirmed' AND date >= ?1")
    .bind(fromDate)
    .all();
  return results.map((r) => ({ menuId: r.menu_id, date: r.date, time: r.time_label }));
}

const COLS =
  'request_id, menu_id, date, time_label, start_min, end_min, resource, last_name, first_name, email, tel, child_name, child_age, memo, answers, first_time, created_at, child_birth, manage_token';

// 予約を保存する。空きがなければ保存せず false を返す。
// 空きの確認と保存を1つの命令で行うので、同時に申し込みがあっても定員超過・時間の重なりは起きない。
// rule: { type: 'teacher' }（時間が重なる予約があれば不可） / { type: 'seats', cap }（同じ日のこのレッスンが cap 件未満なら可）
export async function insertBooking(db, b, rule) {
  const values = [
    b.requestId, b.menuId, b.date, b.time, b.start, b.end, rule.type,
    b.lastName, b.firstName, b.email, b.tel, b.childName, b.childAge, b.memo, JSON.stringify(b.answers || {}), b.firstTime,
    b.createdAt, b.childBirth || null,
  ];
  const n = values.length;
  const params = values.map((_, i) => `?${i + 1}`).join(', ');
  const notDup = `NOT EXISTS (SELECT 1 FROM bookings WHERE request_id = ?1)`;
  let cond;
  if (rule.type === 'teacher') {
    cond = `NOT EXISTS (SELECT 1 FROM bookings WHERE status = 'confirmed' AND resource = 'teacher' AND date = ?3 AND start_min < ?6 AND end_min > ?5)`;
  } else {
    values.push(rule.cap);
    cond = `(SELECT COUNT(*) FROM bookings WHERE status = 'confirmed' AND menu_id = ?2 AND date = ?3) < ?${n + 1}`;
  }
  const res = await db
    .prepare(`INSERT INTO bookings (${COLS}) SELECT ${params}, lower(hex(randomblob(16))) WHERE ${notDup} AND ${cond}`)
    .bind(...values)
    .run();
  return (res.meta && res.meta.changes) === 1;
}

// お客さまが日時を変える。空きの確認と変更を1つの命令で行う（自分の予約は数えない）
export async function changeBookingSlot(db, id, slot, rule, now) {
  const values = [id, slot.date, slot.time, slot.start, slot.end, now];
  let cond;
  if (rule.type === 'teacher') {
    cond = `NOT EXISTS (SELECT 1 FROM bookings WHERE status = 'confirmed' AND resource = 'teacher' AND id != ?1 AND date = ?2 AND start_min < ?5 AND end_min > ?4)`;
  } else {
    values.push(rule.cap);
    cond = `(SELECT COUNT(*) FROM bookings o WHERE o.status = 'confirmed' AND o.id != ?1 AND o.menu_id = (SELECT menu_id FROM bookings WHERE id = ?1) AND o.date = ?2) < ?7`;
  }
  const res = await db
    .prepare(`UPDATE bookings SET date = ?2, time_label = ?3, start_min = ?4, end_min = ?5, changed_at = ?6 WHERE id = ?1 AND status = 'confirmed' AND ${cond}`)
    .bind(...values)
    .run();
  return (res.meta && res.meta.changes) === 1;
}

export const normEmail = (e) => String(e || '').trim().toLowerCase();

// 予約を顧客に結びつける（顧客がいなければ作る）
export async function attachCustomer(db, bookingId, email, now) {
  const em = normEmail(email);
  await db.prepare('INSERT OR IGNORE INTO customers (email, created_at) VALUES (?1, ?2)').bind(em, now).run();
  await db.prepare('UPDATE bookings SET customer_id = (SELECT id FROM customers WHERE email = ?2) WHERE id = ?1').bind(bookingId, em).run();
}

export async function findByRequestId(db, requestId) {
  return db.prepare('SELECT * FROM bookings WHERE request_id = ?1').bind(requestId).first();
}

// 管理画面用の一覧
export async function listBookings(db, fromDate, toDate = '9999-12-31') {
  const { results } = await db
    .prepare('SELECT * FROM bookings WHERE date >= ?1 AND date <= ?2 ORDER BY date, start_min, id')
    .bind(fromDate, toDate)
    .all();
  return results;
}

export async function cancelBooking(db, id, now) {
  const res = await db
    .prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ?2 WHERE id = ?1 AND status = 'confirmed'")
    .bind(id, now)
    .run();
  return (res.meta && res.meta.changes) === 1;
}

// ログイン失敗の回数（総当たり防止）
export async function recentFailures(db, ipHash, since) {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip_hash = ?1 AND at > ?2')
    .bind(ipHash, since)
    .first();
  return row ? row.n : 0;
}

export async function recordFailure(db, ipHash, at) {
  await db.batch([
    db.prepare('DELETE FROM login_failures WHERE at < ?1').bind(at - 24 * 3600 * 1000),
    db.prepare('INSERT INTO login_failures (ip_hash, at) VALUES (?1, ?2)').bind(ipHash, at),
  ]);
}

// 保管期間（1年）を過ぎた予約を削除する。毎日1回、自動で動く（index.js の scheduled）
export async function deleteExpired(db, today, nowMs = Date.now()) {
  const [y, m, d] = today.split('-').map(Number);
  const cutoff = new Date(Date.UTC(y - 1, m - 1, d)).toISOString().slice(0, 10);
  const res = await db.prepare('DELETE FROM bookings WHERE date < ?1').bind(cutoff).run();
  await db.prepare('DELETE FROM login_failures WHERE at < ?1').bind(nowMs - 24 * 3600 * 1000).run();
  // 消えた予約の配信予定と、1年以上使っていないLINEの紐付けも消す
  await db.prepare('DELETE FROM deliveries WHERE booking_id NOT IN (SELECT id FROM bookings)').run();
  await db.prepare('DELETE FROM line_links WHERE verified_at < ?1').bind(new Date(nowMs - 365 * 86400000).toISOString()).run();
  // 予約がひとつも残っていない顧客（メモを含む）と、古いログイン用リンクも消す
  await db.prepare('DELETE FROM customers WHERE id NOT IN (SELECT customer_id FROM bookings WHERE customer_id IS NOT NULL)').run();
  await db.prepare('DELETE FROM my_logins WHERE expires_at < ?1').bind(nowMs - 86400000).run();
  return { cutoff, deleted: (res.meta && res.meta.changes) || 0 };
}

export async function getBooking(db, id) {
  return db.prepare('SELECT * FROM bookings WHERE id = ?1').bind(id).first();
}

// 前日リマインドを送る予約（その日の確定済みで、まだ送っていないもの）
export async function bookingsToRemind(db, date) {
  const { results } = await db
    .prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND date = ?1 AND reminded_at IS NULL ORDER BY start_min, id")
    .bind(date)
    .all();
  return results;
}

export async function markReminded(db, id, at) {
  await db.prepare('UPDATE bookings SET reminded_at = ?2 WHERE id = ?1').bind(id, at).run();
}

// カレンダーにまだ登録されていない、今日以降の確定済みの予約
export async function bookingsWithoutCalendar(db, fromDate, limit = 20) {
  const { results } = await db
    .prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND date >= ?1 AND cal_event_id IS NULL ORDER BY date, start_min LIMIT ?2")
    .bind(fromDate, limit)
    .all();
  return results;
}

export async function setCalendarId(db, id, eventId) {
  await db.prepare('UPDATE bookings SET cal_event_id = ?2 WHERE id = ?1').bind(id, eventId).run();
}

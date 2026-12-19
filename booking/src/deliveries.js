// リマインド配信予約
//  ・予約が入る／変わる／テンプレートが変わると、送る予定（deliveries）を作り直す
//  ・1時間ごとの定期実行と予約直後に、時刻が来た予定を送る
//  ・LINE（プロライン経由）が使えない方・月の上限を超えたときはメールで送る（channel=auto のとき）
//  ・予約1件 × テンプレート1つ につき1行なので、二重には送らない
// お客さまの個人情報はログに出さない。

import { todayJst } from './menus.js';
import { getSetting, getBooking } from './db.js';
import { gasCall } from './mail.js';
import { lastKnownGasVersion } from './followup.js';
import { prolineReady, sendProlineText } from './proline.js';
import { DEFAULT_TEMPLATES, LEGACY_MARK, appliesTo, sendTime, render, placeholderValues } from './templates.js';

const MAX_ATTEMPTS = 3;
const RETRY_MS = 3600000;

export async function svcEnabled(db, name) {
  return (await getSetting(db, `svc_${name}`, '1')) !== '0';
}

export async function lineMonthlyCap(db) {
  const n = Number(await getSetting(db, 'line_monthly_cap', '100'));
  return Number.isFinite(n) && n >= 0 ? n : 100;
}

// 今月（日本時間）にプロライン経由で送れた数
export async function lineSentThisMonth(db, now = new Date()) {
  const month = todayJst(now).slice(0, 7);
  const from = new Date(`${month}-01T00:00:00+09:00`).toISOString();
  const row = await db.prepare("SELECT COUNT(*) AS n FROM integration_log WHERE service = 'proline' AND ok = 1 AND at >= ?1").bind(from).first();
  return row ? row.n : 0;
}

// ---- テンプレート ----

export async function ensureTemplates(db, now = new Date()) {
  const { results } = await db.prepare('SELECT key FROM templates WHERE key IS NOT NULL').all();
  const have = new Set(results.map((r) => r.key));
  for (const t of DEFAULT_TEMPLATES) {
    if (have.has(t.key)) continue;
    // 入金のお願いは、今までの「自動送信オン／オフ」の設定を引き継ぐ
    const enabled = t.key === 'pay_nudge' ? ((await getSetting(db, 'nudge_auto', '0')) === '1' ? 1 : 0) : t.enabled === 0 ? 0 : 1;
    await db
      .prepare(
        'INSERT OR IGNORE INTO templates (key, name, enabled, channel, timing, offset, at_time, menus, cond, subject, body, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)',
      )
      .bind(t.key, t.name, enabled, 'auto', t.timing, t.offset, t.at_time, t.menus(), t.cond, t.subject, t.body, now.toISOString())
      .run();
  }
}

export async function listTemplates(db) {
  await ensureTemplates(db);
  const { results } = await db.prepare('SELECT * FROM templates ORDER BY id').all();
  return results;
}

export const getTemplate = (db, id) => db.prepare('SELECT * FROM templates WHERE id = ?1').bind(id).first();

// ---- 予定を作る ----

const legacySent = (t, b) => {
  const col = t.key && LEGACY_MARK[t.key];
  return col && b[col] ? b[col] : null;
};

async function upsert(db, b, t, now) {
  if (!t.enabled || !appliesTo(t, b)) {
    await db.prepare("DELETE FROM deliveries WHERE booking_id = ?1 AND template_id = ?2 AND status = 'scheduled'").bind(b.id, t.id).run();
    return;
  }
  if ((t.cond === 'payment' || t.cond === 'unpaid') && !(b.amount > 0)) return;
  const done = legacySent(t, b);
  if (done) {
    await db
      .prepare("INSERT OR IGNORE INTO deliveries (booking_id, template_id, send_at, status, channel, sent_at) VALUES (?1, ?2, ?3, 'sent', 'mail', ?3)")
      .bind(b.id, t.id, done)
      .run();
    return;
  }
  const at = sendTime(t, b, now);
  if (!at || Number.isNaN(at.getTime())) return;
  // もう過ぎた時刻の予定は作らない（予約完了直後だけは例外）
  if (t.timing !== 'after_booking' && at.getTime() < now.getTime() - 10 * 60000) {
    // 再送待ち（attempts > 0）の予定は残す
    await db.prepare("DELETE FROM deliveries WHERE booking_id = ?1 AND template_id = ?2 AND status = 'scheduled' AND attempts = 0").bind(b.id, t.id).run();
    return;
  }
  // 振込期限のお知らせは、お申し込み当日には送らない（お知らせしたばかりのため）
  if (t.timing === 'pay_due_before' && todayJst(at) === todayJst(new Date(b.created_at))) return;
  await db
    .prepare(
      "INSERT INTO deliveries (booking_id, template_id, send_at) VALUES (?1, ?2, ?3) ON CONFLICT (booking_id, template_id) DO UPDATE SET send_at = excluded.send_at WHERE deliveries.status = 'scheduled' AND deliveries.attempts = 0",
    )
    .bind(b.id, t.id, at.toISOString())
    .run();
}

// 予約1件の予定を作り直す（キャンセル済みなら止める）
export async function scheduleBooking(db, bookingId, now = new Date()) {
  const b = await getBooking(db, bookingId);
  if (!b) return;
  if (b.status !== 'confirmed') {
    await db.prepare("UPDATE deliveries SET status = 'cancelled' WHERE booking_id = ?1 AND status = 'scheduled'").bind(bookingId).run();
    return;
  }
  for (const t of await listTemplates(db)) await upsert(db, b, t, now);
}

// テンプレートを変えたとき：今日以降の予約の予定を作り直す
export async function rescheduleTemplate(db, templateId, now = new Date()) {
  const t = await getTemplate(db, templateId);
  const { results } = await db.prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND date >= ?1").bind(todayJst(now)).all();
  for (const b of results) {
    if (t) await upsert(db, b, t, now);
  }
  if (!t) await db.prepare("DELETE FROM deliveries WHERE template_id = ?1 AND status = 'scheduled'").bind(templateId).run();
}

// 今日以降の全予約の予定を作り直す（はじめて使うとき・毎晩の見直し）
export async function scheduleAll(db, now = new Date()) {
  const templates = await listTemplates(db);
  const { results } = await db.prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND date >= ?1").bind(todayJst(now)).all();
  for (const b of results) for (const t of templates) await upsert(db, b, t, now);
}

// ---- 送る ----

async function chooseChannel(env, t, b, now) {
  const db = env.DB;
  const lineOk =
    !!b.line_uid && prolineReady(env) && (await svcEnabled(db, 'proline')) && (await lineSentThisMonth(db, now)) < (await lineMonthlyCap(db));
  if (t.channel === 'line') return lineOk ? ['line'] : [];
  if (t.channel === 'mail') return ['mail'];
  return lineOk ? ['line', 'mail'] : ['mail'];
}

async function sendBy(env, fetcher, channel, t, b) {
  const db = env.DB;
  const bank = String((await getSetting(db, 'bank_info', '')) || '').trim();
  const values = placeholderValues(b, { channel, bank });
  if (/\{振込先\}/.test(t.body) && !bank) return { ok: false, reason: 'nobank' };
  const body = render(t.body, values);
  if (channel === 'line') return sendProlineText(env, fetcher, b.line_uid, body, 'send');
  if (!(await svcEnabled(db, 'customer_mail'))) return { ok: false, reason: 'mail_off' };
  if ((await lastKnownGasVersion(db)) < 2) return { ok: false, reason: 'gas' };
  if (!b.email) return { ok: false, reason: 'noemail' };
  return gasCall(env, fetcher, { action: 'remind', to: b.email, subject: render(t.subject, values).replace(/\n/g, ' '), body });
}

// 1件送る。claim 済み（status='sending'）の行を受け取る
async function deliver(env, fetcher, d, now, { force = false } = {}) {
  const db = env.DB;
  const finish = (status, extra = {}) =>
    db
      .prepare('UPDATE deliveries SET status = ?2, channel = ?3, error = ?4, sent_at = ?5, attempts = ?6, send_at = ?7 WHERE id = ?1')
      .bind(d.id, status, extra.channel || null, extra.error || null, extra.sent_at || null, extra.attempts ?? d.attempts, extra.send_at || d.send_at)
      .run();
  const b = await getBooking(db, d.booking_id);
  const t = await getTemplate(db, d.template_id);
  if (!b || b.status !== 'confirmed') return finish('cancelled'), { ok: false, reason: 'cancelled' };
  if (!t || (!t.enabled && !force)) return finish('skipped', { error: 'template_off' }), { ok: false, reason: 'template_off' };
  if (t.cond === 'unpaid' && b.paid_at) return finish('skipped', { error: 'paid' }), { ok: false, reason: 'paid' };
  const channels = await chooseChannel(env, t, b, now);
  if (!channels.length) return finish('skipped', { error: 'noline' }), { ok: false, reason: 'noline' };
  let last = { ok: false, reason: 'unknown' };
  for (const ch of channels) {
    last = await sendBy(env, fetcher, ch, t, b);
    if (last.ok) {
      await finish('sent', { channel: ch, sent_at: now.toISOString(), attempts: d.attempts + 1 });
      const col = t.key && LEGACY_MARK[t.key];
      if (col) await db.prepare(`UPDATE bookings SET ${col} = ?2 WHERE id = ?1`).bind(b.id, now.toISOString()).run();
      return { ok: true, channel: ch };
    }
  }
  const attempts = d.attempts + 1;
  const reason = String(last.reason || 'unknown').slice(0, 60);
  // 振込先が未登録など、待っても直らない理由はすぐ失敗にする
  const permanent = ['nobank', 'noemail', 'mail_off', 'config', 'uid'].includes(reason);
  if (attempts < MAX_ATTEMPTS && !permanent) {
    await finish('scheduled', { error: reason, attempts, send_at: new Date(now.getTime() + RETRY_MS).toISOString() });
  } else {
    await finish('failed', { error: reason, attempts });
  }
  return { ok: false, reason };
}

async function claim(db, id, now) {
  const res = await db
    .prepare("UPDATE deliveries SET status = 'sending', sent_at = ?2 WHERE id = ?1 AND status IN ('scheduled', 'failed')")
    .bind(id, now.toISOString())
    .run();
  return (res.meta && res.meta.changes) === 1;
}

// 時刻が来た予定を送る（bookingId を渡すと、その予約の分だけ）
export async function processDue(env, fetcher, now = new Date(), { bookingId = null, limit = 40 } = {}) {
  const db = env.DB;
  if (!db) return { sent: 0, failed: 0 };
  // 途中で止まった送信（30分以上「送信中」のまま）は、二重送信を避けて失敗扱いにする
  await db
    .prepare("UPDATE deliveries SET status = 'failed', error = 'unknown' WHERE status = 'sending' AND sent_at < ?1")
    .bind(new Date(now.getTime() - 30 * 60000).toISOString())
    .run();
  const { results } = bookingId
    ? await db
        .prepare("SELECT * FROM deliveries WHERE status = 'scheduled' AND send_at <= ?1 AND booking_id = ?2 ORDER BY send_at LIMIT ?3")
        .bind(now.toISOString(), bookingId, limit)
        .all()
    : await db.prepare("SELECT * FROM deliveries WHERE status = 'scheduled' AND send_at <= ?1 ORDER BY send_at LIMIT ?2").bind(now.toISOString(), limit).all();
  let sent = 0;
  let failed = 0;
  for (const d of results) {
    if (!(await claim(db, d.id, now))) continue;
    const r = await deliver(env, fetcher, d, now);
    if (r.ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

// 管理画面から：今すぐ送る／再送する
export async function sendNow(env, fetcher, deliveryId, now = new Date()) {
  const db = env.DB;
  const d = await db.prepare('SELECT * FROM deliveries WHERE id = ?1').bind(deliveryId).first();
  if (!d || !['scheduled', 'failed', 'skipped'].includes(d.status)) return { ok: false, reason: 'notfound' };
  if (d.status === 'skipped') await db.prepare("UPDATE deliveries SET status = 'scheduled' WHERE id = ?1").bind(d.id).run();
  if (!(await claim(db, d.id, now))) return { ok: false, reason: 'busy' };
  return deliver(env, fetcher, { ...d, attempts: 0 }, now);
}

// 管理画面の予約カードから：テンプレート（key）の内容を今すぐ送る（送信済みでも、もう一度送る）
export async function sendTemplateFor(env, fetcher, bookingId, key, now = new Date()) {
  const db = env.DB;
  await ensureTemplates(db, now);
  const t = await db.prepare('SELECT * FROM templates WHERE key = ?1').bind(key).first();
  const b = await getBooking(db, bookingId);
  if (!t || !b || b.status !== 'confirmed') return { ok: false, reason: 'notfound' };
  await db
    .prepare(
      "INSERT INTO deliveries (booking_id, template_id, send_at, status) VALUES (?1, ?2, ?3, 'scheduled') ON CONFLICT (booking_id, template_id) DO UPDATE SET status = 'scheduled', send_at = excluded.send_at, attempts = 0, error = NULL",
    )
    .bind(b.id, t.id, now.toISOString())
    .run();
  const d = await db.prepare('SELECT * FROM deliveries WHERE booking_id = ?1 AND template_id = ?2').bind(b.id, t.id).first();
  if (!(await claim(db, d.id, now))) return { ok: false, reason: 'busy' };
  return deliver(env, fetcher, { ...d, attempts: 0 }, now, { force: true });
}

export async function stopDelivery(db, deliveryId) {
  const res = await db.prepare("UPDATE deliveries SET status = 'skipped', error = 'stopped' WHERE id = ?1 AND status = 'scheduled'").bind(deliveryId).run();
  return (res.meta && res.meta.changes) === 1;
}

// 管理画面の一覧
export async function listDeliveries(db, view, limit = 100) {
  const where = {
    scheduled: "d.status IN ('scheduled', 'sending')",
    sent: "d.status = 'sent'",
    failed: "d.status IN ('failed', 'skipped')",
  }[view] || "d.status IN ('scheduled', 'sending')";
  const order = view === 'scheduled' || !view ? 'd.send_at ASC' : 'COALESCE(d.sent_at, d.send_at) DESC';
  const { results } = await db
    .prepare(
      `SELECT d.*, t.name AS template_name, b.last_name, b.first_name, b.menu_id, b.date, b.time_label, b.line_uid
       FROM deliveries d JOIN templates t ON t.id = d.template_id JOIN bookings b ON b.id = d.booking_id
       WHERE ${where} ORDER BY ${order} LIMIT ?1`,
    )
    .bind(limit)
    .all();
  return results;
}

// LINEとの紐付けが済んだとき：予約直後のお知らせ（「ご予約が確定しました」など）を、LINEにもお届けする
//  ・メールで送り済みのもの → LINEにも1回だけ送る（channel を 'mail+line' にして二度送らない）
//  ・メールが使えず送れなかったもの → 送り直す（LINEで届く）
export async function resendAfterLink(env, fetcher, bookingId, now = new Date()) {
  const db = env.DB;
  const b = await getBooking(db, bookingId);
  if (!b || b.status !== 'confirmed' || !b.line_uid) return { sent: 0 };
  const { results } = await db
    .prepare(
      "SELECT d.* FROM deliveries d JOIN templates t ON t.id = d.template_id WHERE d.booking_id = ?1 AND t.timing = 'after_booking' AND t.enabled = 1 AND t.channel != 'mail'",
    )
    .bind(b.id)
    .all();
  let sent = 0;
  for (const d of results) {
    const t = await getTemplate(db, d.template_id);
    if (!t) continue;
    if (d.status === 'sent' && d.channel === 'mail') {
      if (!(await chooseChannel(env, t, b, now)).includes('line')) continue;
      const res = await db.prepare("UPDATE deliveries SET channel = 'mail+line' WHERE id = ?1 AND channel = 'mail'").bind(d.id).run();
      if ((res.meta && res.meta.changes) !== 1) continue;
      const r = await sendBy(env, fetcher, 'line', t, b);
      if (r.ok) sent++;
      else await db.prepare("UPDATE deliveries SET channel = 'mail' WHERE id = ?1").bind(d.id).run();
    } else if (['failed', 'skipped'].includes(d.status) && ['mail_off', 'gas', 'noemail', 'noline'].includes(d.error)) {
      await db.prepare("UPDATE deliveries SET status = 'scheduled', attempts = 0, error = NULL, send_at = ?2 WHERE id = ?1").bind(d.id, now.toISOString()).run();
      const r = await processDue(env, fetcher, now, { bookingId: b.id });
      sent += r.sent;
    }
  }
  return { sent };
}

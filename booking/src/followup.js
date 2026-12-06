// 予約のあとの自動のお仕事（Google Apps Script バージョン2 が必要）
//  ・お客さまへの前日リマインドメール（毎日18時）
//  ・Google カレンダーへの登録（予約が入ったとき／キャンセルで削除／毎晩、登録漏れを補う）
// どれも失敗しても予約そのものには影響させない。個人情報はログに出さない。

import { menuById, todayJst } from './menus.js';
import { jpDate, LINE_URL } from './ui.js';
import { gasCall, gasVersion } from './mail.js';
import { getSetting, setSetting, bookingsToRemind, markReminded, bookingsWithoutCalendar, setCalendarId, getBooking } from './db.js';

const pad = (n) => String(n).padStart(2, '0');
const isoJst = (date, min) => `${date}T${pad(Math.floor(min / 60))}:${pad(min % 60)}:00+09:00`;
const answersOf = (row) => {
  try {
    return JSON.parse(row.answers || '{}');
  } catch (e) {
    return {};
  }
};
const extraLines = (m, row) =>
  Object.entries(answersOf(row))
    .map(([k, v]) => {
      const q = (m.extraQuestions || []).find((x) => x.id === k);
      return q ? `${q.label}：${v}\n` : '';
    })
    .join('');

export function tomorrowJst(now = new Date()) {
  return todayJst(new Date(now.getTime() + 86400000));
}

// Apps Script がバージョン2以上か（確かめた結果を設定に残す）
export async function followupReady(env, fetcher) {
  const v = await gasVersion(env, fetcher);
  if (env.DB) await setSetting(env.DB, 'gas_version', String(v));
  return v >= 2;
}
export async function lastKnownGasVersion(db) {
  return Number(await getSetting(db, 'gas_version', '0')) || 0;
}

// ---- 前日リマインド ----

export function reminderContent(m, row) {
  const lines = [`■ レッスン：${m.name}`, `■ 日時：${jpDate(row.date)} ${row.time_label}`];
  if (m.place) lines.push(`■ 場所：${m.place}`);
  if (m.bring) lines.push(`■ ${m.bring}`);
  if (m.payNote) lines.push(`■ ${m.payNote}`);
  const shoot = extraLines(m, row).trim();
  if (shoot) lines.push(...shoot.split('\n').map((l) => `■ ${l}`));
  return {
    to: row.email,
    subject: `【MamaLima】明日のご予約のご案内（${jpDate(row.date)} ${row.time_label}）`,
    body:
      `${row.last_name} ${row.first_name} さま\n\n` +
      `MamaLimaのリサです。明日のご予約のご案内をお送りします。\n` +
      `お子さまとお会いできるのを楽しみにしています。\n\n` +
      `${lines.join('\n')}\n\n` +
      `お子さまの体調がすぐれないときや、ご都合が悪くなったときは、どうぞ無理をなさらず、\n` +
      `このメールへの返信か、LINE（${LINE_URL}）でお気軽にご連絡ください。\n\n` +
      `お気をつけてお越しください。\n\n` +
      `MamaLima\n`,
  };
}

// 翌日のご予約の方へリマインドを送る。送れた件数を返す。
export async function sendReminders(env, fetcher, now = new Date()) {
  const db = env.DB;
  if (!db || !(await followupReady(env, fetcher))) return { sent: 0, failed: 0, skipped: true };
  const rows = await bookingsToRemind(db, tomorrowJst(now));
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const m = menuById(row.menu_id);
    if (!m || !row.email) continue;
    const r = await gasCall(env, fetcher, { action: 'remind', ...reminderContent(m, row) });
    if (r.ok) {
      await markReminded(db, row.id, now.toISOString());
      sent++;
    } else failed++;
  }
  return { sent, failed, skipped: false };
}

// ---- Google カレンダー ----

export function calendarEvent(m, row) {
  return {
    title: `【予約】${m.name} ${row.last_name}さま`,
    start: isoJst(row.date, row.start_min),
    end: isoJst(row.date, row.end_min),
    location: m.place || '',
    description:
      `${m.name}\n${jpDate(row.date)} ${row.time_label}\n\n` +
      `お名前：${row.last_name} ${row.first_name} さま\n` +
      `お子さま：${row.child_name}（${row.child_age}）\n` +
      `ご利用：${row.first_time === 'yes' ? '初めて' : '2回目以降'}\n` +
      `電話番号：${row.tel}\nメール：${row.email}\n` +
      extraLines(m, row) +
      `いま気になっていること：${row.memo || '（なし）'}\n`,
  };
}

export async function addToCalendar(env, fetcher, row) {
  const m = menuById(row.menu_id);
  if (!m || row.cal_event_id) return false;
  const r = await gasCall(env, fetcher, { action: 'cal_add', ...calendarEvent(m, row) });
  if (!r.ok || !r.data.id) return false;
  await setCalendarId(env.DB, row.id, String(r.data.id));
  return true;
}

// 予約が入ったとき
export async function addBookingToCalendar(env, fetcher, bookingId) {
  if (!env.DB || (await lastKnownGasVersion(env.DB)) < 2) return false;
  const row = await getBooking(env.DB, bookingId);
  return row ? addToCalendar(env, fetcher, row) : false;
}

// キャンセルしたとき
export async function removeFromCalendar(env, fetcher, bookingId) {
  if (!env.DB) return false;
  const row = await getBooking(env.DB, bookingId);
  if (!row || !row.cal_event_id) return false;
  const r = await gasCall(env, fetcher, { action: 'cal_del', id: row.cal_event_id });
  if (r.ok) await env.DB.prepare('UPDATE bookings SET cal_event_id = NULL WHERE id = ?1').bind(bookingId).run();
  return r.ok;
}

// 毎晩：登録できていない予約（バージョン2にする前の予約や、一時的な失敗）をまとめて登録する
export async function syncCalendar(env, fetcher, now = new Date()) {
  if (!env.DB || !(await followupReady(env, fetcher))) return 0;
  let n = 0;
  for (const row of await bookingsWithoutCalendar(env.DB, todayJst(now))) {
    if (await addToCalendar(env, fetcher, row)) n++;
  }
  return n;
}

// 予約のあとの自動のお仕事（Google Apps Script バージョン2 が必要）
//  ・Google カレンダーへの登録（予約が入ったとき／キャンセルで削除／毎晩、登録漏れを補う）
// どれも失敗しても予約そのものには影響させない。個人情報はログに出さない。

import { menuById, todayJst } from './menus.js';
import { jpDate, personName } from './ui.js';
import { gasCall, gasVersion } from './mail.js';
import { getSetting, setSetting, bookingsWithoutCalendar, setCalendarId, getBooking } from './db.js';
import { logIntegration } from './proline.js';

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

// ---- Google カレンダー ----

export function calendarEvent(m, row) {
  return {
    title: `【予約】${m.name} ${row.last_name}さま`,
    start: isoJst(row.date, row.start_min),
    end: isoJst(row.date, row.end_min),
    location: m.place || '',
    description:
      `${m.name}\n${jpDate(row.date)} ${row.time_label}\n\n` +
      `お名前：${personName(row.last_name, row.first_name)} さま\n` +
      (row.child_name ? `お子さま：${row.child_name}（${row.child_age}）\n` : '') +
      `ご利用：${row.first_time === 'yes' ? '初めて' : '2回目以降'}\n` +
      (row.tel ? `電話番号：${row.tel}\n` : '') +
      `メール：${row.email}\n` +
      extraLines(m, row) +
      `いま気になっていること：${row.memo || '（なし）'}\n`,
  };
}

export async function addToCalendar(env, fetcher, row) {
  const m = menuById(row.menu_id);
  if (!m || m.noCalendar || row.cal_event_id) return false;
  const r = await gasCall(env, fetcher, { action: 'cal_add', ...calendarEvent(m, row) });
  if (!r.ok || !r.data.id) return false;
  await setCalendarId(env.DB, row.id, String(r.data.id));
  return true;
}

// 予約が入ったとき
const calendarOn = async (db) => (await getSetting(db, 'svc_calendar', '1')) !== '0';

export async function addBookingToCalendar(env, fetcher, bookingId) {
  if (!env.DB || (await lastKnownGasVersion(env.DB)) < 2 || !(await calendarOn(env.DB))) return false;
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

// カレンダーに入れる予定なのに、まだ入っていない予約（セミナーなど、カレンダーに入れないメニューは除く）
export async function calendarPending(db, today) {
  return (await bookingsWithoutCalendar(db, today)).filter((r) => !(menuById(r.menu_id) || {}).noCalendar);
}

// 毎晩：登録できていない予約（バージョン2にする前の予約や、一時的な失敗）をまとめて登録する
export async function syncCalendar(env, fetcher, now = new Date()) {
  if (!env.DB || !(await calendarOn(env.DB))) return 0;
  if (!(await followupReady(env, fetcher))) {
    await logIntegration(env.DB, 'calendar', 'sync', false, 'gas_check');
    return 0;
  }
  let n = 0;
  const rows = await calendarPending(env.DB, todayJst(now));
  for (const row of rows) {
    if (await addToCalendar(env, fetcher, row)) n++;
  }
  await logIntegration(env.DB, 'calendar', 'sync', n === rows.length, `${n}/${rows.length}`);
  return n;
}

// 銀行振込のお手伝い
//  ・予約が入ったら、金額と期限（お申し込みから5日以内・レッスン前日まで）を記録する
//  ・振込先のお知らせ・入金のお願いは、配信予約（deliveries.js）のテンプレートが送る
//  ・管理画面で「入金済み」を付けられる
// 振込先はホームページには出さず、データベース（設定 bank_info）に保存し、ご予約の方へのメッセージにだけ載せる。

import { menuById, todayJst } from './menus.js';
import { getSetting, getBooking } from './db.js';

export const PAY_DAYS = 5; // お申し込みから5日以内（特定商取引法に基づく表記）

export const yen = (n) => `${Number(n).toLocaleString('ja-JP')}円`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// お振込み金額（振込のレッスンでなければ 0）
export function amountFor(m, answers = {}) {
  const t = m && m.transfer;
  if (!t) return 0;
  if (t.byAnswer) return Number((t.amounts || {})[answers[t.byAnswer]]) || 0;
  return Number(t.amount) || 0;
}

// お振込み期限：お申し込みから5日後。ただしレッスンがそれより早ければレッスンの前日（申込日より前にはしない）
export function dueDate(createdDate, lessonDate) {
  let due = addDays(createdDate, PAY_DAYS);
  const before = addDays(lessonDate, -1);
  if (before < due) due = before;
  if (due < createdDate) due = createdDate;
  return due;
}

export async function getBankInfo(db) {
  return String((await getSetting(db, 'bank_info', '')) || '').trim();
}

const answersOf = (row) => {
  try {
    return JSON.parse(row.answers || '{}');
  } catch (e) {
    return {};
  }
};

// 予約が入ったとき：金額と期限を記録する（お知らせは配信予約「振込のご案内」が送る）
export async function startTransfer(db, bookingId, now = new Date()) {
  const row = await getBooking(db, bookingId);
  if (!row) return false;
  const amount = amountFor(menuById(row.menu_id), answersOf(row));
  if (!amount) return false;
  await db.prepare('UPDATE bookings SET amount = ?2, pay_due = ?3 WHERE id = ?1').bind(row.id, amount, dueDate(todayJst(now), row.date)).run();
  return true;
}

export async function setPaid(db, id, paid, now = new Date()) {
  const res = await db
    .prepare("UPDATE bookings SET paid_at = ?2 WHERE id = ?1 AND status = 'confirmed' AND amount > 0")
    .bind(id, paid ? now.toISOString() : null)
    .run();
  return (res.meta && res.meta.changes) === 1;
}

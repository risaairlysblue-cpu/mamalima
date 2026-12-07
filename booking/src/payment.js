// 銀行振込のお手伝い（Google Apps Script バージョン2 が必要）
//  1. 予約が入ったら、お客さまに振込先と期限をメールでお知らせする
//  2. 管理画面で「入金済み」を付けられる
//  3. 期限の前日18時に、まだ入金済みになっていない方へ「入金のお願い」を送る（管理画面でオンにしたときだけ）
// 振込先はホームページには出さず、Cloudflare のデータベース（設定 bank_info）に保存し、ご予約の方へのメールにだけ載せる。

import { menuById, todayJst } from './menus.js';
import { jpDate, LINE_URL } from './ui.js';
import { gasCall } from './mail.js';
import { getSetting, getBooking } from './db.js';
import { lastKnownGasVersion, followupReady, tomorrowJst } from './followup.js';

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

function details(m, row) {
  const lines = [`■ レッスン：${m.name}`, `■ 日時：${jpDate(row.date)} ${row.time_label}`];
  for (const [k, v] of Object.entries(answersOf(row))) {
    const q = (m.extraQuestions || []).find((x) => x.id === k);
    if (q) lines.push(`■ ${q.label}：${v}`);
  }
  const monthly = m.transfer && m.transfer.monthly && answersOf(row)[m.transfer.byAnswer] === m.transfer.monthly;
  lines.push(`■ お振込み金額：${yen(row.amount)}（税込）${monthly ? '　※初回分' : ''}`);
  lines.push(`■ お振込み期限：${jpDate(row.pay_due)}まで`);
  return { text: lines.join('\n'), monthly };
}

const bankBlock = (bank) =>
  `【振込先】\n${bank}\n\n` +
  `※ お振込み手数料は、ご負担をお願いしております。\n` +
  `※ ご予約のお名前でお振込みください。お名前が異なる場合は、このメールへの返信でお知らせください。\n`;

// 1. 振込先のお知らせ
export function paymentGuideMail(m, row, bank) {
  const { text, monthly } = details(m, row);
  return {
    to: row.email,
    subject: `【MamaLima】ご予約ありがとうございます（お振込みのご案内）`,
    body:
      `${row.last_name} ${row.first_name} さま\n\n` +
      `MamaLimaのリサです。\n` +
      `このたびはご予約いただき、ありがとうございます。\n` +
      `お振込みについてご案内いたします。\n\n` +
      `${text}\n\n` +
      bankBlock(bank) +
      (monthly ? `※ 2回目以降のお支払いは、あらためてご案内いたします。\n` : '') +
      `\nご不明な点や、ご都合が変わったときは、このメールへの返信か、LINE（${LINE_URL}）でお気軽にご連絡ください。\n` +
      `お会いできるのを楽しみにしています。\n\n` +
      `MamaLima\n`,
  };
}

// 3. 入金のお願い
export function nudgeMail(m, row, bank) {
  const { text } = details(m, row);
  return {
    to: row.email,
    subject: `【MamaLima】お振込みについてのご案内`,
    body:
      `${row.last_name} ${row.first_name} さま\n\n` +
      `MamaLimaのリサです。\n` +
      `${jpDate(row.date)}の${m.name}のご予約、ありがとうございます。\n\n` +
      `お振込み期限が近づいてまいりましたので、念のためご案内をお送りしました。\n` +
      `すでにお手続きいただいている場合は、行き違いですので、どうぞお気になさらないでください。\n\n` +
      `${text}\n\n` +
      bankBlock(bank) +
      `\nご都合やご事情があるときは、どうぞ遠慮なく、このメールへの返信か、LINE（${LINE_URL}）でご連絡ください。\n\n` +
      `MamaLima\n`,
  };
}

// お客さまへ送る（送れたら記録する列名 col に日時を入れる）
async function sendToCustomer(env, fetcher, row, build, col, now) {
  const m = menuById(row.menu_id);
  const bank = await getBankInfo(env.DB);
  if (!m || !row.email || !(row.amount > 0) || !bank) return { ok: false, reason: bank ? 'skip' : 'nobank' };
  const r = await gasCall(env, fetcher, { action: 'remind', ...build(m, row, bank) });
  if (r.ok) await env.DB.prepare(`UPDATE bookings SET ${col} = ?2 WHERE id = ?1`).bind(row.id, now.toISOString()).run();
  return r;
}

// 予約が入ったとき：金額と期限を記録して、振込先をお知らせする
export async function startTransfer(env, fetcher, bookingId, now = new Date()) {
  const db = env.DB;
  const row = await getBooking(db, bookingId);
  if (!row) return { ok: false, reason: 'notfound' };
  const m = menuById(row.menu_id);
  const amount = amountFor(m, answersOf(row));
  if (!amount) return { ok: false, reason: 'skip' };
  const due = dueDate(todayJst(now), row.date);
  await db.prepare('UPDATE bookings SET amount = ?2, pay_due = ?3 WHERE id = ?1').bind(row.id, amount, due).run();
  if ((await lastKnownGasVersion(db)) < 2) return { ok: false, reason: 'gas' };
  return sendToCustomer(env, fetcher, { ...row, amount, pay_due: due }, paymentGuideMail, 'pay_mail_at', now);
}

// 管理画面から：振込先のお知らせを（もう一度）送る
export async function resendGuide(env, fetcher, bookingId, now = new Date()) {
  const row = await getBooking(env.DB, bookingId);
  if (!row || row.status !== 'confirmed') return { ok: false, reason: 'notfound' };
  return sendToCustomer(env, fetcher, row, paymentGuideMail, 'pay_mail_at', now);
}

// 管理画面から：入金のお願いを送る
export async function sendNudge(env, fetcher, bookingId, now = new Date()) {
  const row = await getBooking(env.DB, bookingId);
  if (!row || row.status !== 'confirmed' || row.paid_at) return { ok: false, reason: 'notfound' };
  return sendToCustomer(env, fetcher, row, nudgeMail, 'nudged_at', now);
}

export async function setPaid(db, id, paid, now = new Date()) {
  const res = await db
    .prepare("UPDATE bookings SET paid_at = ?2 WHERE id = ?1 AND status = 'confirmed' AND amount > 0")
    .bind(id, paid ? now.toISOString() : null)
    .run();
  return (res.meta && res.meta.changes) === 1;
}

export const nudgeAuto = async (db) => (await getSetting(db, 'nudge_auto', '0')) === '1';

// 毎日18時：お振込み期限が明日で、まだ入金済みになっていない方へ「入金のお願い」
// （管理画面でオンにしたときだけ。今日お申し込みの方と、すでに送った方には送らない）
export async function sendNudges(env, fetcher, now = new Date()) {
  const db = env.DB;
  if (!db || !(await nudgeAuto(db))) return { sent: 0, skipped: true };
  if (!(await followupReady(env, fetcher))) return { sent: 0, skipped: true };
  const today = todayJst(now);
  const { results } = await db
    .prepare(
      "SELECT * FROM bookings WHERE status = 'confirmed' AND amount > 0 AND paid_at IS NULL AND nudged_at IS NULL AND pay_due = ?1 ORDER BY id",
    )
    .bind(tomorrowJst(now))
    .all();
  let sent = 0;
  for (const row of results) {
    if (todayJst(new Date(row.created_at)) === today) continue;
    if ((await sendToCustomer(env, fetcher, row, nudgeMail, 'nudged_at', now)).ok) sent++;
  }
  return { sent, skipped: false };
}

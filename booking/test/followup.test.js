import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { REMIND_CRON } from '../src/index.js';
import { reminderContent, calendarEvent, sendReminders, syncCalendar, tomorrowJst } from '../src/followup.js';
import { menuById } from '../src/menus.js';
import { makeD1 } from './d1.js';

const GAS = 'https://script.google.com/macros/s/AKfyTEST/exec';
const KEY = 'a'.repeat(64);

// 予約を1件入れる
function addBooking(DB, { date, menu = 'personal', email = 'mama@example.com', status = 'confirmed', start = 600, end = 690, label = '10:00〜11:30' }) {
  DB.raw
    .prepare(
      `INSERT INTO bookings (request_id, menu_id, date, time_label, start_min, end_min, resource, status, last_name, first_name, email, tel, child_name, child_age, memo, answers, first_time, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'teacher', ?, '山田', '花子', ?, '090-0000-0000', 'たろう', '7ヶ月', '寝返りが片方だけ', '{}', 'yes', '2026-12-01T00:00:00Z')`,
    )
    .run(crypto.randomUUID(), menu, date, label, start, end, status, email);
}

// Apps Script のふり。version: 1 = 古いスクリプト、2 = 新しいスクリプト
function fakeGas(version = 2) {
  const calls = [];
  let n = 0;
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith(GAS)) return new Response('[]');
    if (!init.method || init.method === 'GET') {
      if (version < 2) return new Response('MamaLima 予約通知：動作中');
      return Response.json(u.includes(`key=${KEY}`) ? { ok: true, v: 2 } : { ok: false, error: 'key' });
    }
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.action === 'cal_add') return Response.json({ ok: true, id: `ev${++n}@google.com` });
    return Response.json({ ok: true });
  };
  return { fetcher, calls };
}

const envWith = (DB) => ({ DB, NOTIFY_MAIL_URL: GAS, NOTIFY_MAIL_KEY: KEY, ADMIN_PASSWORD: 'pw-123456789' });
const NOW = new Date('2026-12-07T09:00:00Z'); // 日本時間 12/7 18:00

test('リマインド文：レッスン名・日時・連絡先が入り、電話番号などは入らない', () => {
  const r = reminderContent(menuById('photo'), {
    date: '2026-12-08', time_label: '10:00〜11:45', last_name: '山田', first_name: '花子', email: 'mama@example.com', tel: '090', memo: 'ひみつ',
    answers: JSON.stringify({ shoot: '前半（10:00〜10:20）' }),
  });
  assert.equal(r.to, 'mama@example.com');
  assert.match(r.subject, /明日のご予約/);
  assert.match(r.body, /山田 花子 さま/);
  assert.match(r.body, /MamaLimaのリサです/);
  assert.match(r.body, /奈良おもちゃ美術館/);
  assert.match(r.body, /バスタオル/);
  assert.match(r.body, /前半/);
  assert.doesNotMatch(r.body, /090|ひみつ/);
});

test('前日リマインド：翌日の確定済みの予約だけに1回ずつ送る', async () => {
  const DB = makeD1();
  addBooking(DB, { date: '2026-12-08' });
  addBooking(DB, { date: '2026-12-08', status: 'cancelled', start: 780, end: 870, label: '13:00〜14:30' });
  addBooking(DB, { date: '2026-12-09' });
  const { fetcher, calls } = fakeGas(2);
  assert.equal(tomorrowJst(NOW), '2026-12-08');
  const r = await sendReminders(envWith(DB), fetcher, NOW);
  assert.equal(r.sent, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'remind');
  assert.equal(calls[0].to, 'mama@example.com');
  // もう一度動いても、二重には送らない
  const again = await sendReminders(envWith(DB), fetcher, NOW);
  assert.equal(again.sent, 0);
  assert.equal(calls.length, 1);
});

test('前日リマインド：Apps Script が古いままなら送らない（講師に誤って届かないように）', async () => {
  const DB = makeD1();
  addBooking(DB, { date: '2026-12-08' });
  const { fetcher, calls } = fakeGas(1);
  const r = await sendReminders(envWith(DB), fetcher, NOW);
  assert.equal(r.skipped, true);
  assert.equal(calls.length, 0);
});

test('18時の定期実行でリマインドが送られる', async () => {
  const DB = makeD1();
  const d = tomorrowJst();
  addBooking(DB, { date: d });
  const { fetcher, calls } = fakeGas(2);
  await worker.scheduled({ cron: REMIND_CRON }, envWith(DB), {}, fetcher);
  assert.equal(calls.filter((c) => c.action === 'remind').length, 1);
});

test('カレンダー：予定の時刻は日本時間、タイトルはレッスン名とお名前', () => {
  const ev = calendarEvent(menuById('free'), {
    date: '2026-12-08', time_label: '10:30〜11:00', start_min: 630, end_min: 660, last_name: '山田', first_name: '花子', child_name: 'たろう',
    child_age: '7ヶ月', first_time: 'yes', tel: '090', email: 'mama@example.com', memo: '', answers: '{}',
  });
  assert.equal(ev.title, '【予約】無料発達相談 山田さま');
  assert.equal(ev.start, '2026-12-08T10:30:00+09:00');
  assert.equal(ev.end, '2026-12-08T11:00:00+09:00');
});

test('カレンダー：登録漏れを補い、二重には登録しない。キャンセルで削除する', async () => {
  const DB = makeD1();
  addBooking(DB, { date: '2099-01-05' });
  addBooking(DB, { date: '2099-01-06', status: 'cancelled' });
  const { fetcher, calls } = fakeGas(2);
  const env = envWith(DB);
  assert.equal(await syncCalendar(env, fetcher), 1);
  assert.equal(await syncCalendar(env, fetcher), 0);
  const row = DB.raw.prepare('SELECT id, cal_event_id FROM bookings WHERE date = ?').get('2099-01-05');
  assert.equal(row.cal_event_id, 'ev1@google.com');

  // 管理画面からキャンセル → カレンダーからも削除
  const { removeFromCalendar } = await import('../src/followup.js');
  DB.raw.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(row.id);
  assert.equal(await removeFromCalendar(env, fetcher, row.id), true);
  assert.deepEqual(calls.at(-1), { action: 'cal_del', id: 'ev1@google.com' });
  assert.equal(DB.raw.prepare('SELECT cal_event_id FROM bookings WHERE id = ?').get(row.id).cal_event_id, null);
});

test('新しい予約が入ると、カレンダーにも登録される（Apps Script 確認済みのとき）', async () => {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  DB.raw.exec("INSERT INTO settings (key, value) VALUES ('gas_version', '2')");
  const calendar = [{ date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] }];
  const gas = fakeGas(2);
  const fetcher = async (url, init) => (String(url).startsWith(GAS) ? gas.fetcher(url, init) : new Response(JSON.stringify(calendar)));
  const form = new URLSearchParams({
    slot: '2099-01-05|10:00〜11:30', lastName: '山田', firstName: '花子', email: 'mama@example.com', tel: '090-0000-0000',
    childName: 'たろう', childAge: '7ヶ月', memo: '', firstTime: 'yes', agree: 'yes', rid: crypto.randomUUID(),
  });
  const res = await worker.fetch(
    new Request('https://booking.test/lesson/personal', { method: 'POST', body: form, headers: { Origin: 'https://booking.test' } }),
    envWith(DB), {}, fetcher,
  );
  assert.equal(res.status, 200);
  assert.ok(gas.calls.some((c) => c.action === 'cal_add' && c.title === '【予約】マンツーマン単発レッスン 山田さま'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { menuById, slotsFor } from '../src/menus.js';
import { syncCalendar } from '../src/followup.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const GAS = 'https://script.google.com/macros/s/AKfyTEST/exec';
const calendar = [
  { date: '2099-12-26', kind: 'seminar', title: '子育ての土台づくりセミナー', time: '21:00〜22:30', price: 0 },
  { date: '2099-12-28', kind: 'seminar', title: '子育ての土台づくりセミナー', time: '10:00〜11:30', price: 0 },
  { date: '2099-12-28', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] },
];
function setup() {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  DB.raw.exec("INSERT INTO settings (key, value) VALUES ('gas_version', '2')");
  const gas = [];
  const fetcher = async (url, init = {}) => {
    if (String(url).startsWith(GAS)) {
      if (!init.method || init.method === 'GET') return Response.json({ ok: true, v: 2 });
      gas.push(JSON.parse(init.body));
      return Response.json({ ok: true, id: 'ev' });
    }
    return new Response(JSON.stringify(calendar));
  };
  return { DB, gas, fetcher, env: { DB, ADMIN_PASSWORD: 'pw-123456789', NOTIFY_MAIL_URL: GAS, NOTIFY_MAIL_KEY: 'e'.repeat(64) } };
}
const book = (t, slot, email = 'mama@example.com', menu = 'seminar') =>
  worker.fetch(
    new Request(`${ORIGIN}/lesson/${menu}`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ slot, lastName: '山田', firstName: '花子', email, tel: '090-0000-0000', childName: 'たろう', childBirth: '2026-05-01', memo: '', firstTime: 'yes', agree: 'yes', style: '対面', rid: crypto.randomUUID() }),
    }),
    t.env, {}, t.fetcher,
  );
const count = (t, status = 'confirmed') => t.DB.raw.prepare('SELECT COUNT(*) n FROM bookings WHERE status = ?').get(status).n;

test('セミナー：2つの日程から選べて、残り席は出さない', async () => {
  const s = slotsFor(menuById('seminar'), '2099-12-01', calendar, []);
  assert.deepEqual(s.map((x) => [x.date, x.times[0].label]), [['2099-12-26', '21:00〜22:30'], ['2099-12-28', '10:00〜11:30']]);
  const t = setup();
  const html = await (await worker.fetch(new Request(`${ORIGIN}/lesson/seminar`), t.env, {}, t.fetcher)).text();
  assert.match(html, /子育ての土台づくりセミナー/);
  assert.match(html, /顔出しなし/);
  assert.doesNotMatch(html, /残り\d+席/);
});

test('セミナー：定員なし。何人でも予約でき、先生の個別レッスンの枠もふさがない', async () => {
  const t = setup();
  for (let i = 0; i < 30; i++) await book(t, '2099-12-28|10:00〜11:30', `m${i}@example.com`);
  assert.equal(count(t), 30);
  // 同じ時間の個別の枠（無料相談）は予約できる
  await book(t, '2099-12-28|10:00〜10:30', 'x@example.com', 'free');
  assert.equal(count(t), 31);
});

test('セミナー：参加者ごとにGoogleカレンダーへは登録しない（ほかのレッスンは登録する）', async () => {
  const t = setup();
  await book(t, '2099-12-26|21:00〜22:30');
  await book(t, '2099-12-28|10:00〜10:30', 'x@example.com', 'free');
  t.gas.length = 0;
  t.DB.raw.exec('UPDATE bookings SET cal_event_id = NULL');
  assert.equal(await syncCalendar(t.env, t.fetcher), 1);
  assert.equal(t.gas.filter((g) => g.action === 'cal_add').length, 1);
  assert.equal(t.DB.raw.prepare("SELECT cal_event_id FROM bookings WHERE menu_id = 'seminar'").get().cal_event_id, null);
});

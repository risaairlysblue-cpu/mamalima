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

test('セミナーの入力：お名前はニックネーム1つ、電話番号とお子さまのお名前はなし（生年月日は伺う）', async () => {
  const t = setup();
  const html = await (await worker.fetch(new Request(`${ORIGIN}/lesson/seminar`), t.env, {}, t.fetcher)).text();
  assert.match(html, /ニックネームでも大丈夫です/);
  assert.doesNotMatch(html, /name="firstName"|name="tel"|name="childName"/);
  assert.match(html, /name="childBirth"/);
  // ふだんのレッスンは今までどおり
  const free = await (await worker.fetch(new Request(`${ORIGIN}/lesson/free`), t.env, {}, t.fetcher)).text();
  assert.match(free, /name="firstName"[\s\S]*name="tel"[\s\S]*name="childName"/);

  const res = await worker.fetch(
    new Request(`${ORIGIN}/lesson/seminar`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ slot: '2099-12-26|21:00〜22:30', lastName: 'はなママ', email: 'mama@example.com', childBirth: '2026-05-01', firstTime: 'yes', agree: 'yes', rid: crypto.randomUUID() }),
    }),
    t.env, {}, t.fetcher,
  );
  const done = await res.text();
  assert.equal(res.status, 200, done);
  assert.match(done, /はなママ さま/);
  const b = t.DB.raw.prepare('SELECT * FROM bookings').get();
  assert.equal(b.last_name, 'はなママ');
  assert.equal(b.first_name, '');
  assert.equal(b.tel, '');
  assert.equal(b.child_name, '');
  assert.ok(b.child_age);
  const mail = t.gas.find((x) => x.subject && /MamaLima予約/.test(x.subject));
  assert.ok(mail);
  assert.match(mail.subject, /（はなママ さま）/);
  assert.doesNotMatch(mail.body, /電話番号|お子さま：/);
});

test('セミナー：ニックネームが空だと申し込めない', async () => {
  const t = setup();
  const res = await worker.fetch(
    new Request(`${ORIGIN}/lesson/seminar`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ slot: '2099-12-26|21:00〜22:30', lastName: '', email: 'mama@example.com', childBirth: '2026-05-01', firstTime: 'yes', agree: 'yes', rid: crypto.randomUUID() }),
    }),
    t.env, {}, t.fetcher,
  );
  assert.equal(res.status, 400);
  assert.match(await res.text(), /入力内容をご確認ください：お名前/);
});

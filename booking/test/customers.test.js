import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { deleteExpired } from '../src/db.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const calendar = [{ date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }] }];

function setup() {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  const fetcher = async () => new Response(JSON.stringify(calendar));
  return { DB, env: { DB, ADMIN_PASSWORD: 'pw-123456789' }, fetcher };
}
const book = (t, { email = 'mama@example.com', slot = '2099-01-05|10:00〜10:30', childName = 'たろう', childBirth = '2026-05-01', lastName = '山田' } = {}) =>
  worker.fetch(
    new Request(`${ORIGIN}/lesson/free`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ slot, lastName, firstName: '花子', email, tel: '090-1111-2222', childName, childBirth, memo: '', firstTime: 'yes', agree: 'yes', style: '対面', rid: crypto.randomUUID() }),
    }),
    t.env, {}, t.fetcher,
  );
const admin = async (t, path, form, cookie = true) => {
  const c = cookie ? `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}` : '';
  const init = form ? { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN, Cookie: c } } : { headers: { Cookie: c } };
  return worker.fetch(new Request(ORIGIN + path, init), t.env, {}, t.fetcher);
};
// 過去の来訪を1件入れる（予約フォームは過去の日を受け付けないので直接）
const pastVisit = (t, customerId, date, extra = {}) =>
  t.DB.raw
    .prepare(
      `INSERT INTO bookings (request_id, menu_id, date, time_label, start_min, end_min, resource, status, last_name, first_name, email, tel, child_name, child_age, memo, answers, first_time, created_at, customer_id, amount, paid_at)
       VALUES (?, 'personal', ?, '10:00〜11:30', 600, 690, 'teacher', 'confirmed', '山田', '花子', 'mama@example.com', '090-1111-2222', 'たろう', '5ヶ月', '', '{}', 'yes', '2026-01-01T00:00:00Z', ?, ?, ?)`,
    )
    .run(crypto.randomUUID(), date, customerId, extra.amount || 0, extra.paid_at || null);

test('顧客の一覧：ログインしていないと見られない', async () => {
  const t = setup();
  await book(t);
  const res = await admin(t, '/admin/customers', null, false);
  assert.equal(res.headers.get('Location'), '/admin');
});

test('顧客の一覧と詳細：来られた回数・今の月齢・お支払い合計・履歴', async () => {
  const t = setup();
  await book(t);
  const cid = t.DB.raw.prepare('SELECT customer_id FROM bookings').get().customer_id;
  pastVisit(t, cid, '2026-10-01', { amount: 12000, paid_at: '2026-09-20T00:00:00Z' });
  pastVisit(t, cid, '2026-11-01');
  await book(t, { email: 'other@example.com', slot: '2099-01-05|13:00〜13:30', childName: 'はなこ', lastName: '佐藤' });

  let html = await (await admin(t, '/admin/customers')).text();
  assert.match(html, /山田 花子 さま/);
  assert.match(html, /佐藤 花子 さま/);
  assert.match(html, /2回/);
  assert.match(html, /たろう（今 \d+ヶ月）/);

  html = await (await admin(t, '/admin/customers?q=はなこ')).text();
  assert.match(html, /佐藤/);
  assert.doesNotMatch(html, /山田 花子 さま/);
  html = await (await admin(t, '/admin/customers?q=0901111')).text();
  assert.match(html, /2人/);

  html = await (await admin(t, `/admin/customers/${cid}`)).text();
  assert.match(html, /来られた回数<\/dt><dd>2回/);
  assert.match(html, /12,000/);
  assert.match(html, /次のご予約/);
  assert.match(html, /生年月日 2026年5月1日/);
  assert.equal((await admin(t, '/admin/customers/9999')).headers.get('Location'), '/admin/customers?done=notfound_c');
});

test('メモを保存できる。HTMLとして表示されない。長すぎる分は切る', async () => {
  const t = setup();
  await book(t);
  const cid = t.DB.raw.prepare('SELECT customer_id FROM bookings').get().customer_id;
  const res = await admin(t, '/admin/customers/note', { id: String(cid), note: '午前希望 <script>x</script>' });
  assert.equal(res.headers.get('Location'), `/admin/customers/${cid}?done=notesaved`);
  const html = await (await admin(t, `/admin/customers/${cid}`)).text();
  assert.match(html, /午前希望 &lt;script&gt;/);
  assert.match(await (await admin(t, '/admin/customers')).text(), /メモあり/);
  await admin(t, '/admin/customers/note', { id: String(cid), note: 'あ'.repeat(2000) });
  assert.equal(t.DB.raw.prepare('SELECT length(note) n FROM customers').get().n, 1000);
});

test('予約一覧からお客さまのページへ行ける', async () => {
  const t = setup();
  await book(t);
  const cid = t.DB.raw.prepare('SELECT customer_id FROM bookings').get().customer_id;
  const html = await (await admin(t, '/admin?view=all')).text();
  assert.match(html, new RegExp(`/admin/customers/${cid}`));
});

test('予約が1年なくなると、お客さまの記録とメモも消える', async () => {
  const t = setup();
  t.DB.raw.prepare("INSERT INTO customers (email, note, created_at) VALUES ('old@example.com', 'メモ', '2025-01-01')").run();
  const cid = t.DB.raw.prepare('SELECT id FROM customers').get().id;
  pastVisit(t, cid, '2025-01-10');
  await deleteExpired(t.DB, '2026-12-07');
  assert.equal(t.DB.raw.prepare('SELECT COUNT(*) n FROM customers').get().n, 0);
});

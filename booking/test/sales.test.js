import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { cashPrice, summarize } from '../src/sales.js';
import { menuById } from '../src/menus.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';

function setup() {
  const DB = makeD1();
  return { DB, env: { DB, ADMIN_PASSWORD: 'pw-123456789' }, fetcher: async () => new Response('[]') };
}
const add = (t, { menu = 'personal', date = '2026-11-10', status = 'confirmed', amount = 0, paid_at = null, pay_due = null, last = '山田', memo = '' } = {}) =>
  t.DB.raw
    .prepare(
      `INSERT INTO bookings (request_id, menu_id, date, time_label, start_min, end_min, resource, status, last_name, first_name, email, tel, child_name, child_age, memo, answers, first_time, created_at, amount, paid_at, pay_due)
       VALUES (?, ?, ?, '10:00〜11:30', 600, 690, 'teacher', ?, ?, '花子', 'mama@example.com', '090-1111-2222', 'たろう', '5ヶ月', ?, '{}', 'yes', '2026-10-01T00:00:00Z', ?, ?, ?)`,
    )
    .run(crypto.randomUUID(), menu, date, status, last, memo, amount, paid_at, pay_due);
const admin = async (t, path, cookie = true) =>
  worker.fetch(new Request(ORIGIN + path, { headers: { Cookie: cookie ? `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}` : '' } }), t.env, {}, t.fetcher);

test('当日払いの目安は料金表から。振込のレッスンは対象外', () => {
  assert.equal(cashPrice(menuById('photo')), 3000);
  assert.equal(cashPrice(menuById('group')), 6000);
  assert.equal(cashPrice(menuById('free')), 0);
  assert.equal(cashPrice(menuById('personal')), null);
});

test('月の集計：入金済み・未入金・当日払い。キャンセルは入れず、入金済みのキャンセルは別に出す', () => {
  const rows = [
    { menu_id: 'personal', status: 'confirmed', amount: 12000, paid_at: 'x' },
    { menu_id: 'personal', status: 'confirmed', amount: 12000, paid_at: null },
    { menu_id: 'photo', status: 'confirmed', amount: 0 },
    { menu_id: 'photo', status: 'cancelled', amount: 0 },
    { menu_id: 'massage', status: 'cancelled', amount: 3000, paid_at: 'x' },
    { menu_id: 'free', status: 'confirmed', amount: 0 },
  ];
  const { total, lessons } = summarize(rows, '2026-12-07');
  assert.deepEqual(total, { count: 4, paid: 12000, unpaid: 12000, cash: 3000, refund: 3000 });
  assert.deepEqual(lessons.map((l) => [l.id, l.count]), [['free', 1], ['personal', 2], ['photo', 1]]);
});

test('売上のページ：ログインが必要。月を切り替えられ、未入金の一覧が出る', async () => {
  const t = setup();
  add(t, { amount: 12000, paid_at: '2026-11-01T00:00:00Z' });
  add(t, { amount: 12000, pay_due: '2026-11-05', last: '佐藤' });
  add(t, { menu: 'photo', date: '2026-11-20' });
  add(t, { date: '2026-12-10', amount: 12000 });
  assert.equal((await admin(t, '/admin/sales', false)).headers.get('Location'), '/admin');
  const html = await (await admin(t, '/admin/sales?month=2026-11')).text();
  assert.match(html, /2026年11月/);
  assert.match(html, /合計の見込み/);
  assert.match(html, /27,000円/);
  assert.match(html, /未入金のご予約/);
  assert.match(html, /佐藤 花子 さま/);
  assert.match(html, /期限を過ぎています/);
  assert.match(html, /month=2026-10/);
  assert.match(html, /month=2026-12/);
  // おかしな月は今月に
  assert.equal((await admin(t, '/admin/sales?month=2026-13')).status, 200);
});

test('CSV：電話番号・メール・ご相談の内容は入れない。式として動かないようにする', async () => {
  const t = setup();
  add(t, { amount: 12000, paid_at: '2026-11-01T00:00:00Z', memo: 'ひみつの相談' });
  add(t, { last: '=HYPERLINK("x")' });
  assert.equal((await admin(t, '/admin/sales.csv?month=2026-11', false)).headers.get('Location'), '/admin');
  const res = await admin(t, '/admin/sales.csv?month=2026-11');
  assert.match(res.headers.get('Content-Type'), /text\/csv/);
  assert.match(res.headers.get('Content-Disposition'), /mamalima-sales-2026-11\.csv/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]); // Excelで文字化けしないように
  const csv = new TextDecoder().decode(bytes);
  assert.match(csv, /レッスン日,時間,レッスン/);
  assert.match(csv, /12000,入金済み,2026-11-01/);
  assert.doesNotMatch(csv, /090|example\.com|ひみつ/);
  assert.match(csv, /"'=HYPERLINK\(""x""\) 花子"/);
});

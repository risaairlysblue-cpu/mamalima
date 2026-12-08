import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { notifyText } from '../src/index.js';
import { menuById } from '../src/menus.js';
import { render, placeholderValues } from '../src/templates.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const calendar = [
  { date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] },
  { date: '2099-01-20', kind: 'aroma', title: 'アロマ認定講師講座', time: '10:00〜15:00' },
];
function setup() {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  return { DB, env: { DB, ADMIN_PASSWORD: 'pw-123456789' }, fetcher: async () => new Response(JSON.stringify(calendar)) };
}
const post = (t, path, form) =>
  worker.fetch(new Request(ORIGIN + path, { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN } }), t.env, {}, t.fetcher);
const base = { lastName: '山田', firstName: '花子', email: 'mama@example.com', tel: '090-0000-0000', memo: '', firstTime: 'yes', agree: 'yes' };
const row = (t) => t.DB.raw.prepare('SELECT * FROM bookings ORDER BY id DESC LIMIT 1').get();

test('マンツーマン：対面かオンラインかを選ぶ（選ばないと予約できない）', async () => {
  const t = setup();
  const page = await (await worker.fetch(new Request(`${ORIGIN}/lesson/personal`), t.env, {}, t.fetcher)).text();
  assert.match(page, /受講のしかた/);
  assert.match(page, /オンライン（Zoom）/);
  const form = { ...base, slot: '2099-01-05|10:00〜11:30', childName: 'たろう', childBirth: '2026-05-01', rid: crypto.randomUUID() };
  assert.match(await (await post(t, '/lesson/personal', form)).text(), /受講のしかた/);
  assert.equal(row(t), undefined);
  await post(t, '/lesson/personal', { ...form, rid: crypto.randomUUID(), style: 'オンライン（Zoom）' });
  assert.deepEqual(JSON.parse(row(t).answers), { style: 'オンライン（Zoom）' });
  assert.equal(row(t).amount, 12000);
});

test('アロマ講座：お子さまの情報は聞かず、郵送先・受講の形式・オイルを聞く。34,100円の振込', async () => {
  const t = setup();
  const page = await (await worker.fetch(new Request(`${ORIGIN}/lesson/aroma`), t.env, {}, t.fetcher)).text();
  assert.doesNotMatch(page, /お子さまの生年月日/);
  assert.match(page, /キットの郵送先ご住所/);
  assert.match(page, /ご質問・ご要望/);
  const form = {
    ...base, slot: '2099-01-20|10:00〜15:00', rid: crypto.randomUUID(),
    format: 'オンライン（1日で受講）', oil: '持っている', address: '〒630-0000 奈良県テスト市1-2-3',
  };
  const done = await (await post(t, '/lesson/aroma', form)).text();
  assert.match(done, /ご予約ありがとうございます/);
  assert.doesNotMatch(done, /テスト市/); // 画面には住所を出さない
  const b = row(t);
  assert.equal(b.child_name, '');
  assert.equal(b.amount, 34100);
  assert.equal(JSON.parse(b.answers).address, '〒630-0000 奈良県テスト市1-2-3');

  // 先生へのLINE・お客さまのお知らせ・確認ページには住所を出さない／管理画面には出す
  const m = menuById('aroma');
  const line = notifyText(m, { date: b.date, time: b.time_label, lastName: '山田', firstName: '花子', childAge: '', firstTime: 'yes', answers: JSON.parse(b.answers) }, ORIGIN);
  assert.doesNotMatch(line, /テスト市|お子さま/);
  assert.match(line, /受講の形式：オンライン/);
  assert.doesNotMatch(render('{追加の質問}', placeholderValues(b)), /テスト市/);
  const my = await (await worker.fetch(new Request(`${ORIGIN}/my/b/${b.manage_token}`), t.env, {}, t.fetcher)).text();
  assert.doesNotMatch(my, /テスト市|お子さま/);
  const cookie = `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}`;
  const adm = await (await worker.fetch(new Request(`${ORIGIN}/admin?view=all`, { headers: { Cookie: cookie } }), t.env, {}, t.fetcher)).text();
  assert.match(adm, /テスト市/);
});

test('アロマ講座：郵送先が空だと予約できない', async () => {
  const t = setup();
  const html = await (await post(t, '/lesson/aroma', { ...base, slot: '2099-01-20|10:00〜15:00', rid: crypto.randomUUID(), format: 'オンライン（1日で受講）', oil: '持っている', address: '' })).text();
  assert.match(html, /キットの郵送先ご住所/);
  assert.equal(row(t), undefined);
});

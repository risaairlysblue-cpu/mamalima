import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { amountFor, dueDate, setPaid } from '../src/payment.js';
import { processDue, scheduleAll } from '../src/deliveries.js';
import { render, placeholderValues, DEFAULT_TEMPLATES } from '../src/templates.js';
import { menuById } from '../src/menus.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { makeD1 } from './d1.js';

const GAS = 'https://script.google.com/macros/s/AKfyTEST/exec';
const KEY = 'b'.repeat(64);
const ORIGIN = 'https://booking.test';
const BANK = '〇〇銀行 〇〇支店\n普通 1234567\nママリマ リサ';
const calendar = [{ date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }] }];

function setup({ bank = BANK, gas = 2 } = {}) {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('gas_version', ?)").run(String(gas));
  if (bank) DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('bank_info', ?)").run(bank);
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(GAS)) {
      if (!init.method || init.method === 'GET') return Response.json({ ok: true, v: gas });
      const body = JSON.parse(init.body);
      calls.push(body);
      return Response.json(body.action === 'cal_add' ? { ok: true, id: 'ev@google.com' } : { ok: true });
    }
    return new Response(JSON.stringify(calendar));
  };
  const env = { DB, NOTIFY_MAIL_URL: GAS, NOTIFY_MAIL_KEY: KEY, ADMIN_PASSWORD: 'pw-123456789' };
  return { DB, env, calls, fetcher };
}

const book = (t, menu, extra = {}) => {
  const form = new URLSearchParams({
    slot: '2099-01-05|10:00〜11:30', lastName: '山田', firstName: '花子', email: 'mama@example.com', tel: '090-0000-0000',
    childName: 'たろう', childAge: '7ヶ月', memo: '', firstTime: 'yes', agree: 'yes', style: '対面', rid: crypto.randomUUID(), ...extra,
  });
  return worker.fetch(new Request(`${ORIGIN}/lesson/${menu}`, { method: 'POST', body: form, headers: { Origin: ORIGIN } }), t.env, {}, t.fetcher);
};
const row = (t) => t.DB.raw.prepare('SELECT * FROM bookings ORDER BY id DESC LIMIT 1').get();

const admin = async (t, path, form) => {
  const cookie = `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}`;
  const init = form
    ? { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN, Cookie: cookie } }
    : { headers: { Cookie: cookie } };
  return worker.fetch(new Request(ORIGIN + path, init), t.env, {}, t.fetcher);
};

test('金額：振込のレッスンだけ。3ヶ月サポートは選んだお支払い方法で変わる', () => {
  assert.equal(amountFor(menuById('personal')), 12000);
  assert.equal(amountFor(menuById('massage')), 3000);
  assert.equal(amountFor(menuById('support'), { plan: '月々のお支払い（30,000円×3回）' }), 30000);
  assert.equal(amountFor(menuById('support'), { plan: '一括払い（90,000円）' }), 90000);
  assert.equal(amountFor(menuById('free')), 0);
  assert.equal(amountFor(menuById('photo')), 0);
  assert.equal(amountFor(menuById('group')), 0);
});

test('期限：お申し込みから5日以内。レッスンが近ければレッスンの前日まで', () => {
  assert.equal(dueDate('2026-12-07', '2026-12-30'), '2026-12-12');
  assert.equal(dueDate('2026-12-07', '2026-12-10'), '2026-12-09');
  assert.equal(dueDate('2026-12-07', '2026-12-08'), '2026-12-07');
});

test('予約が入ると、金額と期限が記録され、お客さまに振込先が届く', async () => {
  const t = setup();
  const res = await book(t, 'personal');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /振込先を、ご入力のメールアドレス/);
  const r = row(t);
  assert.equal(r.amount, 12000);
  assert.ok(r.pay_due);
  assert.ok(r.pay_mail_at);
  const mail = t.calls.find((c) => c.action === 'remind');
  assert.equal(mail.to, 'mama@example.com');
  assert.match(mail.body, /MamaLimaのリサです/);
  assert.match(mail.body, /12,000円/);
  assert.match(mail.body, /普通 1234567/);
});

test('3ヶ月サポートの月々払いは、初回分30,000円で案内する', async () => {
  const t = setup();
  await book(t, 'support', { plan: '月々のお支払い（30,000円×3回）' });
  assert.equal(row(t).amount, 30000);
  const mail = t.calls.find((c) => c.action === 'remind');
  assert.match(mail.body, /30,000円（税込）　※初回分/);
  assert.match(mail.body, /2回目以降のお支払い/);
});

test('振込先が未登録なら、メールは送らず完了画面でも約束しない', async () => {
  const t = setup({ bank: '' });
  const res = await book(t, 'massage', { slot: '2099-01-05|10:00〜11:00' });
  assert.doesNotMatch(await res.text(), /振込先を、ご入力のメールアドレス/);
  assert.equal(row(t).amount, 3000);
  assert.equal(row(t).pay_mail_at, null);
  assert.equal(t.calls.filter((c) => c.action === 'remind').length, 0);
});

test('無料相談には振込のメールは送らない', async () => {
  const t = setup();
  await book(t, 'free', { slot: '2099-01-05|10:00〜10:30' });
  assert.equal(row(t).amount, 0);
  assert.equal(t.calls.filter((c) => c.action === 'remind').length, 0);
});

const tpl = (key) => DEFAULT_TEMPLATES.find((t) => t.key === key);
const nudgeOn = (t) => t.DB.raw.exec("UPDATE templates SET enabled = 1 WHERE key = 'pay_nudge'");

test('入金のお願い文：やさしい文面で、行き違いへの配慮がある', () => {
  const r = { menu_id: 'massage', date: '2099-01-05', time_label: '10:00〜11:30', last_name: '山田', first_name: '花子', answers: '{}', amount: 3000, pay_due: '2099-01-04' };
  const v = placeholderValues(r, { bank: BANK });
  const body = render(tpl('pay_nudge').body, v);
  assert.match(body, /行き違い/);
  assert.match(body, /3,000円/);
  assert.match(body, /このメールへの返信か、LINE/);
  assert.match(tpl('pay_guide').subject, /お振込みのご案内/);
  // LINEで送るときは「このLINE」
  assert.match(render(tpl('pay_nudge').body, placeholderValues(r, { bank: BANK, channel: 'line' })), /このLINEでご連絡/);
});

// 期限の前日18時（日本時間）
const nudgeTime = (r) => new Date(Date.parse(`${r.pay_due}T09:00:00Z`) - 86400000);

test('自動の入金のお願い：オンのときだけ、期限の前日18時に未入金の方へ1回だけ', async () => {
  const t = setup();
  await book(t, 'personal');
  const r = row(t);
  const now = nudgeTime(r);
  t.DB.raw.prepare('UPDATE bookings SET created_at = ? WHERE id = ?').run(new Date(now.getTime() - 3 * 86400000).toISOString(), r.id);
  const nudges = () => t.calls.filter((c) => c.action === 'remind' && /お振込みについて/.test(c.subject)).length;

  await scheduleAll(t.DB, new Date(now.getTime() - 3600000));
  await processDue(t.env, t.fetcher, now);
  assert.equal(nudges(), 0); // オフ（最初はオフ）
  nudgeOn(t);
  await scheduleAll(t.DB, new Date(now.getTime() - 3600000));
  await processDue(t.env, t.fetcher, now);
  assert.equal(nudges(), 1);
  await scheduleAll(t.DB, now);
  await processDue(t.env, t.fetcher, now);
  assert.equal(nudges(), 1); // 2回目は送らない
  assert.ok(row(t).nudged_at);
});

test('入金済みの方には、自動の入金のお願いは送らない', async () => {
  const t = setup();
  await book(t, 'personal');
  const r = row(t);
  const now = nudgeTime(r);
  t.DB.raw.prepare('UPDATE bookings SET created_at = ? WHERE id = ?').run(new Date(now.getTime() - 3 * 86400000).toISOString(), r.id);
  nudgeOn(t);
  await scheduleAll(t.DB, new Date(now.getTime() - 3600000));
  assert.equal(await setPaid(t.DB, r.id, true), true);
  await processDue(t.env, t.fetcher, now);
  assert.equal(t.calls.filter((c) => /お振込みについて/.test(c.subject || '')).length, 0);
  assert.equal(t.DB.raw.prepare("SELECT d.status FROM deliveries d JOIN templates t ON t.id = d.template_id WHERE t.key = 'pay_nudge'").get().status, 'skipped');
});

test('振込先が未登録で送れなかったご案内は、登録後に管理画面から送り直せる', async () => {
  const t = setup({ bank: '' });
  await book(t, 'personal');
  const id = row(t).id;
  const failed = t.DB.raw.prepare("SELECT d.id, d.status, d.error FROM deliveries d JOIN templates t ON t.id = d.template_id WHERE t.key = 'pay_guide'").get();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'nobank');
  let res = await admin(t, '/admin/bank', { bank: BANK });
  assert.equal(res.headers.get('Location'), '/admin/settings?done=banksaved');
  res = await admin(t, '/admin/deliveries/send', { id: String(failed.id) });
  assert.equal(res.headers.get('Location'), '/admin/deliveries?done=tsent');
  assert.ok(row(t).pay_mail_at);
  assert.equal(row(t).id, id);
});

test('管理画面：入金済み、入金のお願い、振込のご案内の再送', async () => {
  const t = setup();
  await book(t, 'personal');
  const id = row(t).id;
  let res = await admin(t, '/admin/send-template', { id: String(id), key: 'pay_guide' });
  assert.equal(res.headers.get('Location'), '/admin?done=tsent');
  res = await admin(t, '/admin/send-template', { id: String(id), key: 'pay_nudge' });
  assert.equal(res.headers.get('Location'), '/admin?done=tsent'); // テンプレートがオフでも、手動なら送れる
  assert.equal(t.calls.filter((c) => c.action === 'remind').length, 3);
  const page = await (await admin(t, '/admin')).text();
  assert.match(page, /未入金/);
  assert.match(page, /入金済みにする/);
  assert.match(page, /振込のご案内：送信済み（メール）/);
  res = await admin(t, '/admin/paid', { id: String(id), value: 'on' });
  assert.equal(res.headers.get('Location'), '/admin?done=paid');
  assert.match(await (await admin(t, '/admin')).text(), /入金済み<\/strong>/);
});

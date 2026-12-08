import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { canChange, canCancel } from '../src/mypage.js';
import { monthsOld, ageText, validBirth } from '../src/age.js';
import { todayJst } from '../src/menus.js';
import { makeD1 } from './d1.js';

const GAS = 'https://script.google.com/macros/s/AKfyTEST/exec';
const KEY = 'd'.repeat(64);
const ORIGIN = 'https://booking.test';
const calendar = [
  { date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }] },
  { date: '2099-01-12', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] },
];
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function setup() {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  DB.raw.exec("INSERT INTO settings (key, value) VALUES ('gas_version', '2')");
  const mails = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(GAS)) {
      if (!init.method || init.method === 'GET') return Response.json({ ok: true, v: 2 });
      const body = JSON.parse(init.body);
      mails.push(body);
      return Response.json(body.action === 'cal_add' ? { ok: true, id: 'ev@google.com' } : { ok: true });
    }
    return new Response(JSON.stringify(calendar));
  };
  const env = { DB, NOTIFY_MAIL_URL: GAS, NOTIFY_MAIL_KEY: KEY, ADMIN_PASSWORD: 'pw-123456789' };
  return { DB, env, mails, fetcher };
}

const get = (t, path, headers = {}) => worker.fetch(new Request(ORIGIN + path, { headers }), t.env, {}, t.fetcher);
const post = (t, path, form = {}, headers = {}) =>
  worker.fetch(new Request(ORIGIN + path, { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.9', ...headers } }), t.env, {}, t.fetcher);

const book = (t, { email = 'Mama@Example.com', slot = '2099-01-05|10:00〜10:30', childBirth = '2026-05-01' } = {}) =>
  post(t, '/lesson/free', {
    slot, lastName: '山田', firstName: '花子', email, tel: '090-0000-0000',
    childName: 'たろう', childBirth, memo: '寝返りが片方だけ', firstTime: 'yes', agree: 'yes', style: '対面', rid: crypto.randomUUID(),
  });
const row = (t) => t.DB.raw.prepare('SELECT * FROM bookings ORDER BY id DESC LIMIT 1').get();

// ---- 月齢 ----

test('生年月日から月齢を出す', () => {
  assert.equal(monthsOld('2026-05-07', '2026-12-07'), 7);
  assert.equal(monthsOld('2026-05-08', '2026-12-07'), 6);
  assert.equal(ageText('2026-05-07', '2026-12-07'), '7ヶ月');
  assert.equal(ageText('2025-09-01', '2026-12-07'), '1歳3ヶ月');
  assert.equal(ageText('2024-12-07', '2026-12-07'), '2歳');
  assert.equal(validBirth('2026-12-08', '2026-12-07'), false); // まだ生まれていない日
  assert.equal(validBirth('2026-12-07', '2026-12-07'), true);
  assert.equal(validBirth('2010-01-01', '2026-12-07'), false);
  assert.equal(validBirth('2026-02-30', '2026-12-07'), false);
});

test('予約すると生年月日・月齢・確認用の鍵・お客さまが記録される', async () => {
  const t = setup();
  const res = await book(t);
  const html = await res.text();
  const b = row(t);
  assert.equal(b.child_birth, '2026-05-01');
  assert.ok(b.child_age);
  assert.match(b.manage_token, /^[0-9a-f]{32}$/);
  assert.match(html, new RegExp(`/my/b/${b.manage_token}`));
  const c = t.DB.raw.prepare('SELECT * FROM customers WHERE id = ?').get(b.customer_id);
  assert.equal(c.email, 'mama@example.com');
  // 同じ方の2回目は同じお客さまにまとまる
  await book(t, { email: ' mama@example.com ', slot: '2099-01-05|13:00〜13:30' });
  assert.equal(row(t).customer_id, b.customer_id);
  assert.equal(t.DB.raw.prepare('SELECT COUNT(*) n FROM customers').get().n, 1);
});

// ---- ご予約の確認ページ ----

test('確認ページ：電話番号・メール・ご相談の内容は出さない。鍵が違えば開けない', async () => {
  const t = setup();
  await book(t);
  const b = row(t);
  const html = await (await get(t, `/my/b/${b.manage_token}`)).text();
  assert.match(html, /山田 花子 さま/);
  assert.match(html, /日時を変更する/);
  assert.match(html, /キャンセルする/);
  assert.doesNotMatch(html, /090-0000-0000|example\.com|寝返り/);
  assert.equal((await get(t, `/my/b/${'0'.repeat(32)}`)).status, 404);
  assert.equal((await get(t, '/my/b/abc')).status, 404);
});

test('3日前を過ぎると変更・キャンセルはできず、公式LINEをご案内する', async () => {
  const today = todayJst();
  const b = { status: 'confirmed', date: addDays(today, 3) };
  assert.equal(canChange(b, today), true);
  assert.equal(canChange({ ...b, date: addDays(today, 2) }, today), false);
  assert.equal(canCancel({ ...b, paid_at: 'x' }, today), false);

  const t = setup();
  await book(t);
  const tok = row(t).manage_token;
  t.DB.raw.prepare('UPDATE bookings SET date = ? WHERE manage_token = ?').run(addDays(today, 2), tok);
  const html = await (await get(t, `/my/b/${tok}`)).text();
  assert.doesNotMatch(html, /日時を変更する/);
  assert.match(html, /公式LINE/);
  const res = await post(t, `/my/b/${tok}/cancel`);
  assert.match(await res.text(), /このページからはキャンセルできません/);
  assert.equal(row(t).status, 'confirmed');
  await post(t, `/my/b/${tok}/change`, { slot: '2099-01-12|10:00〜10:30' });
  assert.equal(row(t).date, addDays(today, 2));
});

test('日時を変更できる。前日のお知らせは新しい日時で作り直し、先生とお客さまに連絡が行く', async () => {
  const t = setup();
  await book(t);
  const b = row(t);
  const page = await (await get(t, `/my/b/${b.manage_token}/change`)).text();
  assert.match(page, /今のご予約/);
  assert.match(page, /1月12日/);
  t.mails.length = 0;
  const res = await post(t, `/my/b/${b.manage_token}/change`, { slot: '2099-01-12|10:00〜10:30' });
  assert.match(await res.text(), /に変更しました/);
  const after = row(t);
  assert.equal(after.date, '2099-01-12');
  assert.equal(after.time_label, '10:00〜10:30');
  assert.equal(after.manage_token, b.manage_token);
  const d = t.DB.raw
    .prepare("SELECT d.send_at FROM deliveries d JOIN templates tp ON tp.id = d.template_id WHERE d.booking_id = ? AND tp.key = 'remind_day_before'")
    .all(after.id);
  assert.equal(d.length, 1);
  assert.match(d[0].send_at, /^2099-01-11/);
  assert.ok(t.mails.some((m) => /^mama@example.com$/i.test(m.to) && /変更/.test(m.subject)));
  assert.ok(t.mails.some((m) => !m.to && /日時の変更/.test(m.subject || '')));
});

test('ほかの方が入っている枠や、今と同じ枠には変更できない', async () => {
  const t = setup();
  await book(t, { email: 'other@example.com', slot: '2099-01-12|10:00〜10:30' });
  await book(t);
  const tok = row(t).manage_token;
  let html = await (await post(t, `/my/b/${tok}/change`, { slot: '2099-01-12|10:00〜10:30' })).text();
  assert.match(html, /ただいま選べません/);
  html = await (await post(t, `/my/b/${tok}/change`, { slot: '2099-01-05|10:00〜10:30' })).text();
  assert.match(html, /ただいま選べません/);
  assert.equal(row(t).date, '2099-01-05');
});

test('キャンセルできる。入金済みのご予約は公式LINEへ', async () => {
  const t = setup();
  await book(t);
  const tok = row(t).manage_token;
  const html = await (await post(t, `/my/b/${tok}/cancel`)).text();
  assert.match(html, /キャンセルを承りました/);
  assert.equal(row(t).status, 'cancelled');
  // 同じ枠がまた予約できる
  await book(t, { email: 'other@example.com' });
  assert.equal(row(t).status, 'confirmed');

  t.DB.raw.prepare("UPDATE bookings SET paid_at = 'x' WHERE id = ?").run(row(t).id);
  const tok2 = row(t).manage_token;
  assert.match(await (await get(t, `/my/b/${tok2}`)).text(), /入金済みのご予約のキャンセルは/);
  await post(t, `/my/b/${tok2}/cancel`);
  assert.equal(row(t).status, 'confirmed');
});

test('ほかのサイトからの送信は受け付けない', async () => {
  const t = setup();
  await book(t);
  const tok = row(t).manage_token;
  const res = await post(t, `/my/b/${tok}/cancel`, {}, { Origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.equal(row(t).status, 'confirmed');
});

// ---- メールでログイン ----

test('メールのリンクでログインして一覧が見られる。リンクは1回だけ', async () => {
  const t = setup();
  await book(t);
  t.mails.length = 0;
  let res = await post(t, '/my', { email: 'MAMA@example.com' });
  assert.match(await res.text(), /メールをご確認ください/);
  const mail = t.mails.find((m) => m.to === 'mama@example.com');
  const link = mail.body.match(/\/my\/login\/([0-9a-f]{32})/)[0];
  // リンクを開いただけでは使われない（メールの自動チェック対策）
  assert.match(await (await get(t, link)).text(), /ご予約の確認ページを開く/);
  res = await post(t, link);
  assert.equal(res.headers.get('Location'), '/my/home');
  const cookie = res.headers.get('Set-Cookie').split(';')[0];
  const home = await (await get(t, '/my/home', { Cookie: cookie })).text();
  assert.match(home, /これからのご予約/);
  assert.match(home, /1月5日/);
  assert.equal((await post(t, link)).status, 404);
  // ログインしていなければ一覧は見られない
  assert.equal((await get(t, '/my/home')).headers.get('Location'), '/my');
  assert.equal((await get(t, '/my/home', { Cookie: cookie.replace(/.$/, '0') })).headers.get('Location'), '/my');
});

test('ご予約のないアドレスでも同じ画面（メールは送らない）。申し込みは1時間5回まで', async () => {
  const t = setup();
  t.mails.length = 0;
  const html = await (await post(t, '/my', { email: 'nobody@example.com' })).text();
  assert.match(html, /メールをご確認ください/);
  assert.equal(t.mails.length, 0);
  for (let i = 0; i < 4; i++) await post(t, '/my', { email: 'nobody@example.com' });
  assert.match(await (await post(t, '/my', { email: 'nobody@example.com' })).text(), /少し時間をおいて/);
});

test('お知らせのテンプレートで確認ページのURLが使える', async () => {
  const { render, placeholderValues } = await import('../src/templates.js');
  const out = render('{予約の確認・変更}', placeholderValues({ menu_id: 'free', date: '2099-01-05', time_label: '10:00〜10:30', manage_token: 'f'.repeat(32), answers: '{}' }));
  assert.equal(out, `https://mamalima-booking.risa-airlys-blue.workers.dev/my/b/${'f'.repeat(32)}`);
});

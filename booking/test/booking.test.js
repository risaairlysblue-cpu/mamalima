import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { insertBooking, setSetting } from '../src/db.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const PASSWORD = 'test-password-123';

// テスト用のカレンダー（遠い未来の日付）
const calendar = [
  { date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }] },
  { date: '2099-01-06', kind: 'group', time: '10:00〜11:30', capacity: 4, remaining: 1 },
  { date: '2099-01-07', kind: 'collab', title: 'フォトベビマコラボ', time: '10:00〜11:45' },
];
const fetcher = async () => new Response(JSON.stringify(calendar));

function setup({ accepting = true } = {}) {
  const DB = makeD1();
  if (accepting) DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  return { DB, ADMIN_PASSWORD: PASSWORD };
}

const call = (env, path, { method = 'GET', form, origin = ORIGIN, cookie } = {}) => {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  const init = { method, headers };
  if (form) init.body = new URLSearchParams(form);
  return worker.fetch(new Request(ORIGIN + path, init), env, {}, fetcher);
};

let n = 0;
const rid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const person = (extra = {}) => ({
  lastName: '山田', firstName: '花子', email: 'hanako@example.com', tel: '090-1234-5678',
  childName: 'たろう', childAge: '7ヶ月', memo: '', firstTime: 'yes', agree: 'yes', style: '対面', rid: rid(), ...extra,
});
const count = (env) => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed'").get().n;
const fullLabels = (html) => [...html.matchAll(/class="slot full"><input[^>]*value="[^|]*\|([^"]+)"/g)].map((m) => m[1]);

test('予約受付が停止中のときは保存しない', async () => {
  const env = setup({ accepting: false });
  const page = await (await call(env, '/lesson/free')).text();
  assert.ok(page.includes('予約受付の準備中'));
  const res = await call(env, '/lesson/free', { method: 'POST', form: person({ slot: '2099-01-05|10:00〜10:30' }) });
  assert.equal(count(env), 0);
  assert.ok((await res.text()).includes('予約受付の準備中'));
});

test('予約できる。無料相談30分が埋まると、重なる3ヶ月サポート・単発・マッサージは満席になる', async () => {
  const env = setup();
  const res = await call(env, '/lesson/free', { method: 'POST', form: person({ slot: '2099-01-05|10:30〜11:00' }) });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('ご予約ありがとうございます'));
  assert.ok(html.includes('1月5日（月） 10:30〜11:00'));
  assert.equal(count(env), 1);

  assert.deepEqual(fullLabels(await (await call(env, '/lesson/support')).text()), ['10:00〜11:30']);
  assert.deepEqual(fullLabels(await (await call(env, '/lesson/personal')).text()), ['10:00〜11:30']);
  assert.deepEqual(fullLabels(await (await call(env, '/lesson/massage')).text()), ['10:00〜11:00', '10:30〜11:30']);
  assert.deepEqual(fullLabels(await (await call(env, '/lesson/free')).text()), ['10:30〜11:00']);

  // 満席の枠に申し込んでも保存されない（画面が古いままの場合など）
  const again = await call(env, '/lesson/support', { method: 'POST', form: person({ slot: '2099-01-05|10:00〜11:30', plan: '一括払い（90,000円）' }) });
  assert.equal(again.status, 409);
  assert.ok((await again.text()).includes('ほかの方のご予約が入りました'));
  assert.equal(count(env), 1);

  // 重ならない枠は予約できる
  const ok = await call(env, '/lesson/support', { method: 'POST', form: person({ slot: '2099-01-05|13:00〜14:30', plan: '一括払い（90,000円）' }) });
  assert.equal(ok.status, 200);
  assert.equal(count(env), 2);
});

test('同時に申し込まれても、重なる時間は1件しか保存されない', async () => {
  const env = setup();
  const base = { menuId: 'personal', date: '2099-01-05', lastName: 'a', firstName: 'b', email: 'a@b.c', tel: '0901234567', childName: 'c', childAge: '1', memo: '', firstTime: 'yes', createdAt: 'x' };
  const results = await Promise.all([
    insertBooking(env.DB, { ...base, requestId: rid(), time: '10:00〜11:30', start: 600, end: 690 }, { type: 'teacher' }),
    insertBooking(env.DB, { ...base, requestId: rid(), menuId: 'free', time: '11:00〜11:30', start: 660, end: 690 }, { type: 'teacher' }),
    insertBooking(env.DB, { ...base, requestId: rid(), menuId: 'massage', time: '10:30〜11:30', start: 630, end: 690 }, { type: 'teacher' }),
  ]);
  assert.deepEqual(results, [true, false, false]);
  // ちょうど隣り合う時間（11:30〜）は重ならない
  assert.equal(await insertBooking(env.DB, { ...base, requestId: rid(), time: '11:30〜12:00', start: 690, end: 720 }, { type: 'teacher' }), true);
});

test('定員制：残席がなくなると予約できない', async () => {
  const env = setup();
  let html = await (await call(env, '/lesson/group')).text();
  assert.ok(html.includes('残り1席'));
  assert.equal((await call(env, '/lesson/group', { method: 'POST', form: person({ slot: '2099-01-06|10:00〜11:30' }) })).status, 200);
  html = await (await call(env, '/lesson/group')).text();
  assert.deepEqual(fullLabels(html), ['10:00〜11:30']);
  assert.equal((await call(env, '/lesson/group', { method: 'POST', form: person({ slot: '2099-01-06|10:00〜11:30' }) })).status, 409);
  assert.equal(count(env), 1);
});

test('フォトベビマは定員4組、撮影の希望が必須', async () => {
  const env = setup();
  const noShoot = await call(env, '/lesson/photo', { method: 'POST', form: person({ slot: '2099-01-07|10:00〜11:45' }) });
  assert.equal(noShoot.status, 400);
  assert.ok((await noShoot.text()).includes('撮影のご希望'));
  for (let i = 0; i < 4; i++) {
    const r = await call(env, '/lesson/photo', { method: 'POST', form: person({ slot: '2099-01-07|10:00〜11:45', shoot: '後半（11:10〜11:45）' }) });
    assert.equal(r.status, 200);
  }
  const fifth = await call(env, '/lesson/photo', { method: 'POST', form: person({ slot: '2099-01-07|10:00〜11:45', shoot: 'どちらでも大丈夫' }) });
  assert.equal(fifth.status, 409);
  assert.equal(count(env), 4);
});

test('二重送信しても1件だけ保存され、完了画面が出る', async () => {
  const env = setup();
  const form = person({ slot: '2099-01-05|13:00〜13:30' });
  assert.equal((await call(env, '/lesson/free', { method: 'POST', form })).status, 200);
  const second = await call(env, '/lesson/free', { method: 'POST', form });
  assert.equal(second.status, 200);
  assert.ok((await second.text()).includes('ご予約ありがとうございます'));
  assert.equal(count(env), 1);
});

test('入力に不足があると保存せず、入力内容を残してお知らせする', async () => {
  const env = setup();
  const res = await call(env, '/lesson/free', {
    method: 'POST',
    form: person({ slot: '2099-01-05|10:00〜10:30', email: 'まちがい', agree: '', lastName: '<b>山田</b>' }),
  });
  assert.equal(res.status, 400);
  const html = await res.text();
  assert.ok(html.includes('メールアドレス'));
  assert.ok(html.includes('プライバシーポリシーへの同意'));
  assert.ok(html.includes('value="&lt;b&gt;山田&lt;/b&gt;"'));
  assert.ok(html.includes('value="2099-01-05|10:00〜10:30" data-label="1月5日（月） 10:00〜10:30" required checked'));
  assert.equal(count(env), 0);
});

test('カレンダーにない日時・ほかのサイトからの送信・ロボットの送信は受け付けない', async () => {
  const env = setup();
  assert.equal((await call(env, '/lesson/free', { method: 'POST', form: person({ slot: '2099-01-05|09:00〜09:30' }) })).status, 400);
  assert.equal((await call(env, '/lesson/free', { method: 'POST', form: person({ slot: '2099-01-06|10:00〜10:30' }) })).status, 400);
  assert.equal((await call(env, '/lesson/free', { method: 'POST', origin: 'https://evil.example', form: person({ slot: '2099-01-05|10:00〜10:30' }) })).status, 403);
  assert.equal((await call(env, '/lesson/free', { method: 'POST', origin: null, form: person({ slot: '2099-01-05|10:00〜10:30' }) })).status, 403);
  assert.equal((await call(env, '/lesson/free', { method: 'POST', form: person({ slot: '2099-01-05|10:00〜10:30', website: 'http://spam' }) })).status, 400);
  assert.equal(count(env), 0);
});

// ---------- 管理画面 ----------

async function login(env) {
  const res = await call(env, '/admin/login', { method: 'POST', form: { password: PASSWORD } });
  assert.equal(res.status, 303);
  return res.headers.get('Set-Cookie').split(';')[0];
}

test('管理画面：ログインしないと見られない・操作できない', async () => {
  const env = setup();
  const html = await (await call(env, '/admin')).text();
  assert.ok(html.includes('type="password"'));
  const res = await call(env, '/admin/accepting', { method: 'POST', form: { value: 'off' } });
  assert.equal(res.status, 303);
  assert.equal(env.DB.raw.prepare("SELECT value FROM settings WHERE key='accepting'").get().value, '1');
  assert.equal((await call(env, '/admin', { cookie: 'mlb_admin=9999999999999.abc' })).status, 200);
  assert.ok((await (await call(env, '/admin', { cookie: 'mlb_admin=9999999999999.abc' })).text()).includes('type="password"'));
});

test('管理画面：パスワードを5回まちがえると、しばらくログインできない', async () => {
  const env = setup();
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(env, '/admin/login', { method: 'POST', form: { password: 'wrong' } })).status, 401);
  }
  assert.equal((await call(env, '/admin/login', { method: 'POST', form: { password: PASSWORD } })).status, 429);
});

test('管理画面：予約の一覧・キャンセルで枠が空く・受付の開始と停止', async () => {
  const env = setup();
  await call(env, '/lesson/personal', { method: 'POST', form: person({ slot: '2099-01-05|10:00〜11:30', lastName: '<script>x</script>', memo: '寝返りが片方だけ' }) });
  const cookie = await login(env);
  assert.ok(cookie.startsWith('mlb_admin='));

  let html = await (await call(env, '/admin', { cookie })).text();
  assert.ok(html.includes('受付中'));
  assert.ok(html.includes('1月5日（月）'));
  assert.ok(html.includes('マンツーマン単発レッスン'));
  assert.ok(html.includes('寝返りが片方だけ'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!html.includes('<script>x</script>'));
  assert.deepEqual(fullLabels(await (await call(env, '/lesson/free')).text()), ['10:00〜10:30', '10:30〜11:00', '11:00〜11:30']);

  const id = env.DB.raw.prepare('SELECT id FROM bookings').get().id;
  const res = await call(env, '/admin/cancel', { method: 'POST', cookie, form: { id: String(id) } });
  assert.equal(res.headers.get('Location'), '/admin?done=cancelled');
  assert.deepEqual(fullLabels(await (await call(env, '/lesson/free')).text()), []);
  html = await (await call(env, '/admin?done=cancelled', { cookie })).text();
  assert.ok(html.includes('キャンセルにしました'));
  assert.ok(html.includes('キャンセル済み'));

  await call(env, '/admin/accepting', { method: 'POST', cookie, form: { value: 'off' } });
  assert.ok((await (await call(env, '/admin', { cookie })).text()).includes('停止中'));
  assert.ok((await (await call(env, '/lesson/free')).text()).includes('予約受付の準備中'));

  // ログアウト後は見られない
  const out = await call(env, '/admin/logout', { method: 'POST', cookie });
  assert.ok(out.headers.get('Set-Cookie').includes('Max-Age=0'));
});

test('管理画面：パスワードやデータベースが未設定なら使えない', async () => {
  const res = await worker.fetch(new Request(ORIGIN + '/admin'), {}, {}, fetcher);
  assert.equal(res.status, 503);
});

test('setSetting で受付のオン・オフを切り替えられる', async () => {
  const env = setup({ accepting: false });
  await setSetting(env.DB, 'accepting', '1');
  assert.ok(!(await (await call(env, '/lesson/free')).text()).includes('予約受付の準備中'));
});

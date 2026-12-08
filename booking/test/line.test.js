import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { notifyText } from '../src/index.js';
import { validSignature, issueLinkCode } from '../src/line.js';
import { deleteExpired } from '../src/db.js';
import { menuById } from '../src/menus.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const SECRET = 'line-channel-secret';
const calendar = [{ date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] }];

function setup() {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  const sent = [];
  const fetcher = async (url, init) => {
    if (String(url).startsWith('https://api.line.me/')) {
      sent.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
      return new Response('{}');
    }
    return new Response(JSON.stringify(calendar));
  };
  return { env: { DB, ADMIN_PASSWORD: 'pw-123456789', LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 'token-abc' }, sent, fetcher };
}

async function sign(body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))));
}

const webhook = async (t, text, { signature, userId = 'U-risa' } = {}) => {
  const body = JSON.stringify({ events: [{ type: 'message', replyToken: 'r1', source: { userId }, message: { type: 'text', text } }] });
  return worker.fetch(
    new Request(ORIGIN + '/line/webhook', { method: 'POST', body, headers: { 'X-Line-Signature': signature ?? (await sign(body)) } }),
    t.env, {}, t.fetcher,
  );
};
const getSetting = (t, k) => (t.env.DB.raw.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;

test('署名が正しくないLINEの通知は受け付けない', async () => {
  const t = setup();
  assert.equal((await webhook(t, '登録 123456', { signature: 'bad' })).status, 401);
  assert.equal(await validSignature(SECRET, 'abc', await sign('abc')), true);
  assert.equal(await validSignature(SECRET, 'abc', await sign('abd')), false);
});

test('正しいコードを送った人だけが通知先になる', async () => {
  const t = setup();
  // コード発行前は登録できない
  await webhook(t, '登録 123456', { userId: 'U-stranger' });
  assert.ok(!getSetting(t, 'line_notify_to'));
  assert.ok(t.sent[0].body.messages[0].text.includes('コードが違う'));

  const code = await issueLinkCode(t.env.DB);
  await webhook(t, '登録 000000'.replace('000000', code === '000000' ? '111111' : '000000'), { userId: 'U-stranger' });
  assert.ok(!getSetting(t, 'line_notify_to'));

  const res = await webhook(t, `登録 ${code}`);
  assert.equal(res.status, 200);
  assert.equal(getSetting(t, 'line_notify_to'), 'U-risa');
  assert.ok(t.sent.at(-1).body.messages[0].text.includes('通知先に登録しました'));
  // 使ったコードはもう使えない
  await webhook(t, `登録 ${code}`, { userId: 'U-stranger' });
  assert.equal(getSetting(t, 'line_notify_to'), 'U-risa');
});

test('コードの有効期限（30分）が切れると登録できない', async () => {
  const t = setup();
  const code = await issueLinkCode(t.env.DB, Date.now() - 31 * 60000);
  await webhook(t, `登録 ${code}`);
  assert.ok(!getSetting(t, 'line_notify_to'));
});

test('予約が入ると講師のLINEに通知（電話・メール・相談内容は送らない）', async () => {
  const t = setup();
  t.env.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('line_notify_to', 'U-risa')");
  const form = {
    slot: '2099-01-05|10:30〜11:00', lastName: '山田', firstName: '花子', email: 'hanako@example.com', tel: '090-1234-5678',
    childName: 'たろう', childAge: '7ヶ月', memo: 'ひみつの相談', firstTime: 'yes', agree: 'yes', style: '対面', rid: '00000000-0000-4000-8000-000000000001',
  };
  const res = await worker.fetch(new Request(ORIGIN + '/lesson/free', { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN } }), t.env, {}, t.fetcher);
  assert.equal(res.status, 200);
  const push = t.sent.find((x) => x.url.endsWith('/push'));
  assert.equal(push.body.to, 'U-risa');
  assert.equal(push.auth, 'Bearer token-abc');
  const text = push.body.messages[0].text;
  assert.ok(text.includes('1月5日（月） 10:30〜11:00'));
  assert.ok(text.includes('無料発達相談'));
  assert.ok(text.includes('山田 花子 さま'));
  assert.ok(text.includes('https://booking.test/admin'));
  for (const secret of ['090-1234-5678', 'hanako@example.com', 'ひみつの相談']) assert.ok(!text.includes(secret));
});

test('LINEへの通知に失敗しても予約は完了する', async () => {
  const t = setup();
  t.env.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('line_notify_to', 'U-risa')");
  const broken = async (url) => {
    if (String(url).startsWith('https://api.line.me/')) throw new Error('down');
    return new Response(JSON.stringify(calendar));
  };
  const form = { slot: '2099-01-05|10:00〜10:30', lastName: 'a', firstName: 'b', email: 'a@b.cd', tel: '0901234567', childName: 'c', childAge: '1ヶ月', firstTime: 'no', agree: 'yes', style: '対面', rid: '00000000-0000-4000-8000-000000000002' };
  const res = await worker.fetch(new Request(ORIGIN + '/lesson/free', { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN } }), t.env, {}, broken);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('ご予約ありがとうございます'));
});

test('フォトベビマの通知には撮影の希望も入る', () => {
  const text = notifyText(menuById('photo'), { date: '2026-12-16', time: '10:00〜11:45', lastName: 'a', firstName: 'b', childAge: '5ヶ月', firstTime: 'no', answers: { shoot: '前半（10:00〜10:20）' } }, ORIGIN);
  assert.ok(text.includes('撮影のご希望：前半（10:00〜10:20）'));
  assert.ok(text.includes('2回目以降'));
});

test('保管期間（予約日から1年）を過ぎた予約は削除される', async () => {
  const DB = makeD1();
  const ins = DB.raw.prepare("INSERT INTO bookings (request_id, menu_id, date, time_label, start_min, end_min, resource, last_name, first_name, email, tel, child_name, child_age, first_time, created_at) VALUES (?, 'free', ?, '10:00〜10:30', 600, 630, 'teacher', 'a', 'b', 'c', 'd', 'e', 'f', 'yes', 'x')");
  ins.run('r1', '2025-12-02');
  ins.run('r2', '2025-12-03');
  ins.run('r3', '2026-12-10');
  const r = await deleteExpired(DB, '2026-12-03');
  assert.equal(r.cutoff, '2025-12-03');
  assert.equal(r.deleted, 1);
  assert.deepEqual(DB.raw.prepare('SELECT request_id FROM bookings ORDER BY id').all().map((x) => x.request_id), ['r2', 'r3']);
});

// ---------- Gmail 通知 ----------
import { mailReady } from '../src/mail.js';
const MAIL_URL = 'https://script.google.com/macros/s/abc/exec?key=' + 'a'.repeat(64);

test('予約が入ると Gmail にも通知（連絡先・相談内容入り、返信先はお客さま）', async () => {
  const t = setup();
  t.env.NOTIFY_MAIL_URL = MAIL_URL;
  t.env.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('line_notify_to', 'U-risa')");
  const mails = [];
  const fetcher = async (url, init) => {
    if (url === MAIL_URL) { mails.push(JSON.parse(init.body)); return new Response('{"ok":true}'); }
    return t.fetcher(url, init);
  };
  const form = {
    slot: '2099-01-05|11:00〜11:30', lastName: '山田', firstName: '花子', email: 'hanako@example.com', tel: '090-1234-5678',
    childName: 'たろう', childAge: '7ヶ月', memo: '片足ハイハイ', firstTime: 'yes', agree: 'yes', style: '対面', rid: '00000000-0000-4000-8000-000000000009',
  };
  const res = await worker.fetch(new Request(ORIGIN + '/lesson/free', { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN } }), t.env, {}, fetcher);
  assert.equal(res.status, 200);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].replyTo, 'hanako@example.com');
  assert.ok(mails[0].subject.includes('1月5日（月） 11:00〜11:30'));
  for (const s of ['090-1234-5678', 'hanako@example.com', '片足ハイハイ', 'たろう（7ヶ月）', 'https://booking.test/admin']) assert.ok(mails[0].body.includes(s), s);
  assert.ok(t.sent.some((x) => x.url.endsWith('/push')), 'LINEにも届く');
});

test('メールの設定がない・まちがっているときは送らない', () => {
  assert.equal(mailReady({}), false);
  assert.equal(mailReady({ NOTIFY_MAIL_URL: 'https://evil.example/?key=' + 'a'.repeat(64) }), false);
  assert.equal(mailReady({ NOTIFY_MAIL_URL: 'https://script.google.com/macros/s/abc/exec' }), false);
  assert.equal(mailReady({ NOTIFY_MAIL_URL: MAIL_URL }), true);
});

test('実行ログの時刻や「情報」ごとコピーしても、URL部分を読み取れる', async () => {
  const { mailUrl, mailMisconfigured } = await import('../src/mail.js');
  assert.equal(mailUrl({ NOTIFY_MAIL_URL: `午後10:40:12\t情報\t${MAIL_URL}\n` }), MAIL_URL);
  assert.equal(mailUrl({ NOTIFY_MAIL_URL: ` ${MAIL_URL} ` }), MAIL_URL);
  assert.equal(mailMisconfigured({ NOTIFY_MAIL_URL: 'https://script.google.com/macros/s/abc/exec' }), true);
  assert.equal(mailMisconfigured({}), false);
});

test('メール設定の形式違いを、どこが違うか具体的に教える', async () => {
  const { mailProblem } = await import('../src/mail.js');
  assert.equal(mailProblem({ NOTIFY_MAIL_URL: MAIL_URL }), null);
  assert.ok(mailProblem({ NOTIFY_MAIL_URL: 'abc' }).includes('script.google.com'));
  assert.ok(mailProblem({ NOTIFY_MAIL_URL: 'https://script.google.com/macros/s/abc/exec' }).includes('NOTIFY_MAIL_KEY'));
  assert.ok(mailProblem({ NOTIFY_MAIL_URL: 'https://script.google.com/home/projects/abc/edit' }).includes('ウェブアプリのURL'));

});

test('ウェブアプリのURLだけ登録して、合言葉は NOTIFY_MAIL_KEY から付ける', async () => {
  const { mailUrl, mailReady } = await import('../src/mail.js');
  const key = 'b'.repeat(64);
  const exec = 'https://script.google.com/macros/s/AKfy-123_x/exec';
  assert.equal(mailUrl({ NOTIFY_MAIL_URL: exec, NOTIFY_MAIL_KEY: key }), `${exec}?key=${key}`);
  assert.equal(mailUrl({ NOTIFY_MAIL_URL: ` ${exec}\n`, NOTIFY_MAIL_KEY: key }), `${exec}?key=${key}`);
  assert.equal(mailUrl({ NOTIFY_MAIL_URL: 'https://script.google.com/a/macros/example.com/s/AK/exec', NOTIFY_MAIL_KEY: key }), `https://script.google.com/a/macros/example.com/s/AK/exec?key=${key}`);
  assert.equal(mailReady({ NOTIFY_MAIL_URL: exec, NOTIFY_MAIL_KEY: 'short' }), false);
  assert.equal(mailReady({ NOTIFY_MAIL_URL: 'https://evil.example/macros/s/x/exec', NOTIFY_MAIL_KEY: key }), false);
});


test('テストメールの失敗理由を見分ける', async () => {
  const { sendMailDetailed } = await import('../src/mail.js');
  const env = { NOTIFY_MAIL_URL: 'https://script.google.com/macros/s/AK/exec', NOTIFY_MAIL_KEY: 'c'.repeat(64) };
  const msg = { subject: 's', body: 'b' };
  const reply = (body, status = 200) => async () => new Response(body, { status });
  assert.deepEqual(await sendMailDetailed(env, reply('{"ok":true}'), msg), { ok: true });
  assert.equal((await sendMailDetailed(env, reply('{"ok":false,"error":"key"}'), msg)).reason, 'key');
  assert.equal((await sendMailDetailed(env, reply('<html>login</html>'), msg)).reason, 'html');
  assert.equal((await sendMailDetailed(env, reply('nf', 404), msg)).reason, 'notfound');
  assert.equal((await sendMailDetailed(env, reply('{"ok":false,"error":"json"}'), msg)).reason, 'script');
  assert.equal((await sendMailDetailed(env, async () => { throw new Error('x'); }, msg)).reason, 'network');
  assert.equal((await sendMailDetailed({}, reply(''), msg)).reason, 'config');
});

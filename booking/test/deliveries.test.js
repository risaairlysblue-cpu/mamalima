import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { processDue, scheduleAll, scheduleBooking, ensureTemplates } from '../src/deliveries.js';
import { sendTime, render, timingText } from '../src/templates.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { makeD1 } from './d1.js';

const GAS = 'https://script.google.com/macros/s/AKfyTEST/exec';
const KEY = 'c'.repeat(64);
const FORM = 'https://hpjouynr.autosns.app/fm/TESTFORM1';
const ORIGIN = 'https://booking.test';
const BANK = '〇〇銀行 〇〇支店\n普通 1234567\nママリマ リサ';
const calendar = [{ date: '2099-01-05', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }] }];

function setup({ proline = true, plReply = { status: '200', message: 'success' } } = {}) {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  DB.raw.exec("INSERT INTO settings (key, value) VALUES ('gas_version', '2')");
  DB.raw.prepare("INSERT INTO settings (key, value) VALUES ('bank_info', ?)").run(BANK);
  const mails = [];
  const lines = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(GAS)) {
      if (!init.method || init.method === 'GET') return Response.json({ ok: true, v: 2 });
      const body = JSON.parse(init.body);
      mails.push(body);
      return Response.json(body.action === 'cal_add' ? { ok: true, id: 'ev@google.com' } : { ok: true });
    }
    if (u.startsWith(FORM)) {
      lines.push({ uid: new URL(u).searchParams.get('uid'), text: JSON.parse(init.body)['form7-1'] });
      return Response.json(plReply);
    }
    return new Response(JSON.stringify(calendar));
  };
  const env = { DB, NOTIFY_MAIL_URL: GAS, NOTIFY_MAIL_KEY: KEY, ADMIN_PASSWORD: 'pw-123456789', ...(proline ? { PROLINE_FORM_URL: FORM } : {}) };
  return { DB, env, mails, lines, fetcher };
}

const book = (t, menu = 'free', { cookie = '', email = 'mama@example.com', slot = '2099-01-05|10:00〜10:30' } = {}) => {
  const form = new URLSearchParams({
    slot, lastName: '山田', firstName: '花子', email, tel: '090-0000-0000',
    childName: 'たろう', childAge: '7ヶ月', memo: '寝返りが片方だけ', firstTime: 'yes', agree: 'yes', style: '対面', rid: crypto.randomUUID(),
  });
  const headers = { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}) };
  return worker.fetch(new Request(`${ORIGIN}/lesson/${menu}`, { method: 'POST', body: form, headers }), t.env, {}, t.fetcher);
};
const row = (t) => t.DB.raw.prepare('SELECT * FROM bookings ORDER BY id DESC LIMIT 1').get();
const admin = async (t, path, form) => {
  const cookie = `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}`;
  const init = form ? { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN, Cookie: cookie } } : { headers: { Cookie: cookie } };
  return worker.fetch(new Request(ORIGIN + path, init), t.env, {}, t.fetcher);
};
const linkPage = (t, token, code) =>
  worker.fetch(
    new Request(`${ORIGIN}/line/link/${token}`, code === undefined ? {} : { method: 'POST', body: new URLSearchParams({ code }), headers: { Origin: ORIGIN } }),
    t.env, {}, t.fetcher,
  );

// ---- タイミング ----

test('送る日時：日本時間で計算する', () => {
  const b = { date: '2026-12-20', start_min: 600, end_min: 690, pay_due: '2026-12-12' };
  const iso = (t) => sendTime(t, b).toISOString();
  assert.equal(iso({ timing: 'days_before', offset: 1, at_time: '18:00' }), '2026-12-19T09:00:00.000Z');
  assert.equal(iso({ timing: 'days_before', offset: 0, at_time: '08:00' }), '2026-12-19T23:00:00.000Z');
  assert.equal(iso({ timing: 'hours_before', offset: 2 }), '2026-12-19T23:00:00.000Z');
  assert.equal(iso({ timing: 'after_end_hours', offset: 1 }), '2026-12-20T03:30:00.000Z');
  assert.equal(iso({ timing: 'after_end_days', offset: 3, at_time: '10:00' }), '2026-12-23T01:00:00.000Z');
  assert.equal(iso({ timing: 'pay_due_before', offset: 1, at_time: '18:00' }), '2026-12-11T09:00:00.000Z');
  assert.equal(iso({ timing: 'at', at_datetime: '2026-12-25T09:30' }), '2026-12-25T00:30:00.000Z');
  assert.equal(timingText({ timing: 'days_before', offset: 0, at_time: '08:00' }), '予約日当日 08:00');
});

test('差し込み：中身のない項目は行ごと省き、知らない {…} はそのまま', () => {
  assert.equal(render('A\n■ 場所：{開催場所}\nB {なにか}', { 開催場所: '' }), 'A\nB {なにか}');
});

// ---- LINEの紐付け ----

test('?pl=uid で来た方は Cookie に覚え、URLからは消す', async () => {
  const t = setup();
  const res = await worker.fetch(new Request(`${ORIGIN}/lesson/free?pl=ktbdzw`), t.env, {}, t.fetcher);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/lesson/free');
  assert.match(res.headers.get('Set-Cookie'), /^mlb_pl=ktbdzw;.*HttpOnly; Secure/);
  const bad = await worker.fetch(new Request(`${ORIGIN}/?pl=../x`), t.env, {}, t.fetcher);
  assert.equal(bad.headers.get('Set-Cookie'), null);
});

test('LINEから来た方：完了画面に番号、LINEには確認ページだけ。番号が合えば以後はLINEで届く', async () => {
  const t = setup();
  const res = await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const html = await res.text();
  const b = row(t);
  assert.equal(b.line_pending, 'ktbdzw');
  assert.equal(b.line_uid, null);
  assert.match(html, new RegExp(`<strong>${b.line_code}</strong>`));
  // LINEには予約の内容を書かない
  assert.equal(t.lines.length, 1);
  assert.match(t.lines[0].text, new RegExp(`/line/link/${b.line_token}`));
  assert.doesNotMatch(t.lines[0].text, /山田|無料発達相談|寝返り/);
  assert.doesNotMatch(t.lines[0].text, new RegExp(b.line_code));

  // 違う番号
  const wrong = b.line_code === '0000' ? '1111' : '0000';
  assert.match(await (await linkPage(t, b.line_token, wrong)).text(), /番号が違う/);
  // 正しい番号
  assert.match(await (await linkPage(t, b.line_token, b.line_code)).text(), /設定ができました/);
  assert.equal(row(t).line_uid, 'ktbdzw');
  assert.equal((await linkPage(t, b.line_token)).status, 404); // もう使えない

  // 次の予約は、同じメールアドレスならすぐLINEにつながり、リマインドはLINEで届く
  const res2 = await book(t, 'free', { cookie: 'mlb_pl=ktbdzw', slot: '2099-01-05|13:00〜13:30' });
  assert.doesNotMatch(await res2.text(), /4けた|この番号/);
  assert.equal(row(t).line_uid, 'ktbdzw');
  await scheduleAll(t.DB, new Date('2099-01-04T08:00:00Z'));
  const before = t.lines.length;
  await processDue(t.env, t.fetcher, new Date('2099-01-04T09:00:00Z'));
  const sent = t.lines.slice(before);
  assert.equal(sent.length, 2); // 1件目も確認済みになったので、どちらもLINEで
  assert.match(sent[0].text, /明日のご予約/);
  assert.match(sent[0].text, /このLINEでお気軽に/);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 0);
});

test('番号を5回まちがえると、そのページは使えなくなる', async () => {
  const t = setup();
  await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const b = row(t);
  const wrong = b.line_code === '0000' ? '1111' : '0000';
  for (let i = 0; i < 4; i++) await linkPage(t, b.line_token, wrong);
  assert.equal((await linkPage(t, b.line_token, wrong)).status, 404);
  assert.equal((await linkPage(t, b.line_token, b.line_code)).status, 404);
  assert.equal(row(t).line_uid, null);
});

test('ほかのメールアドレスでの予約は、前に確認済みのLINEでもあらためて確認する', async () => {
  const t = setup();
  await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const b = row(t);
  await linkPage(t, b.line_token, b.line_code);
  await book(t, 'free', { cookie: 'mlb_pl=ktbdzw', email: 'other@example.com', slot: '2099-01-05|13:00〜13:30' });
  assert.equal(row(t).line_uid, null);
  assert.equal(row(t).line_pending, 'ktbdzw');
});

test('プロライン連携をオフにすると、LINEの確認も送らない', async () => {
  const t = setup();
  t.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('svc_proline', '0')");
  const html = await (await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' })).text();
  assert.equal(t.lines.length, 0);
  assert.equal(row(t).line_pending, null);
  assert.doesNotMatch(html, /4けた/);
});

// ---- 送り方 ----

const linked = (t) => t.DB.raw.prepare("UPDATE bookings SET line_uid = 'ktbdzw'").run();
const remindAt = new Date('2099-01-04T09:00:00Z');

test('LINEの月の上限を超えたら、メールで送る', async () => {
  const t = setup();
  await book(t, 'free');
  linked(t);
  t.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('line_monthly_cap', '0')");
  await scheduleAll(t.DB, new Date('2099-01-04T08:00:00Z'));
  await processDue(t.env, t.fetcher, remindAt);
  assert.equal(t.lines.length, 0);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 1);
});

test('LINEが失敗したら、メールで送る', async () => {
  const t = setup({ plReply: { status: '500', message: 'error' } });
  await book(t, 'free');
  linked(t);
  await scheduleAll(t.DB, new Date('2099-01-04T08:00:00Z'));
  await processDue(t.env, t.fetcher, remindAt);
  assert.equal(t.lines.length, 1);
  const d = t.DB.raw.prepare("SELECT status, channel FROM deliveries WHERE status = 'sent' AND channel = 'mail'").all();
  assert.ok(d.length >= 1);
});

test('「LINEだけ」のテンプレートは、つながっていない方には送らない', async () => {
  const t = setup();
  await book(t, 'free');
  t.DB.raw.exec("UPDATE templates SET channel = 'line' WHERE key = 'remind_day_before'");
  await scheduleAll(t.DB, new Date('2099-01-04T08:00:00Z'));
  await processDue(t.env, t.fetcher, remindAt);
  assert.equal(t.lines.length, 0);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 0);
  assert.equal(t.DB.raw.prepare("SELECT d.error FROM deliveries d JOIN templates t ON t.id = d.template_id WHERE t.key = 'remind_day_before'").get().error, 'noline');
});

test('キャンセルすると、送る予定のお知らせも止まる', async () => {
  const t = setup();
  await book(t, 'free');
  const id = row(t).id;
  assert.equal(t.DB.raw.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'scheduled'").get().n, 1);
  const res = await admin(t, '/admin/cancel', { id: String(id) });
  assert.equal(res.headers.get('Location'), '/admin?done=cancelled');
  assert.equal(t.DB.raw.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'scheduled'").get().n, 0);
  await processDue(t.env, t.fetcher, remindAt);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 0);
});

test('再送待ちの予定は、毎晩の見直しで消えない', async () => {
  const t = setup();
  await book(t, 'free');
  t.DB.raw.exec("UPDATE deliveries SET attempts = 1, error = 'network', send_at = '2099-01-04T10:00:00.000Z'");
  await scheduleAll(t.DB, new Date('2099-01-04T09:30:00Z'));
  const d = t.DB.raw.prepare('SELECT status, send_at FROM deliveries').get();
  assert.equal(d.status, 'scheduled');
  assert.equal(d.send_at, '2099-01-04T10:00:00.000Z');
});

// ---- 管理画面 ----

test('管理画面：テンプレートを作る・保存すると予定ができる・テスト送信・削除', async () => {
  const t = setup();
  await book(t, 'free');
  let res = await admin(t, '/admin/templates/save', {
    name: 'レッスン後のお礼', enabled: '1', timing: 'after_end_hours', offset: '2', at_time: '18:00', channel: 'auto', menu: 'free', cond: '',
    subject: '【MamaLima】ありがとうございました', body: '{保護者氏名} さま\n\n本日は{レッスン名}にお越しいただき、ありがとうございました。',
  });
  const loc = res.headers.get('Location');
  assert.match(loc, /^\/admin\/templates\/\d+\?done=saved$/);
  const tid = Number(loc.match(/\d+/)[0]);
  const d = t.DB.raw.prepare('SELECT * FROM deliveries WHERE template_id = ?').get(tid);
  assert.equal(d.send_at, '2099-01-05T03:30:00.000Z'); // 10:30 終了の2時間後 = 12:30（日本時間）

  res = await admin(t, '/admin/templates/test', { id: String(tid), via: 'mail' });
  assert.equal(res.headers.get('Location'), `/admin/templates/${tid}?done=testsent`);
  const sample = t.mails.at(-1);
  assert.equal(sample.to, undefined); // MamaLima の Gmail（通知先）へ
  assert.match(sample.body, /見本/);
  assert.match(sample.body, /（お客さまの姓）/);

  const pageHtml = await (await admin(t, `/admin/templates/${tid}`)).text();
  assert.match(pageHtml, /レッスン後のお礼/);
  res = await admin(t, '/admin/templates/delete', { id: String(tid) });
  assert.equal(res.headers.get('Location'), '/admin/templates?done=deleted');
  assert.equal(t.DB.raw.prepare('SELECT COUNT(*) AS n FROM deliveries WHERE template_id = ?').get(tid).n, 0);
});

test('管理画面：最初からあるテンプレートは削除できない。入力が足りないと保存しない', async () => {
  const t = setup();
  await admin(t, '/admin/templates');
  const id = t.DB.raw.prepare("SELECT id FROM templates WHERE key = 'remind_day_before'").get().id;
  const res = await admin(t, '/admin/templates/delete', { id: String(id) });
  assert.equal(res.headers.get('Location'), '/admin/templates?done=notfound');
  const bad = await admin(t, '/admin/templates/save', { id: String(id), name: '', body: '' });
  assert.match(await bad.text(), /入力内容をご確認ください/);
  assert.ok(t.DB.raw.prepare('SELECT name FROM templates WHERE id = ?').get(id).name);
});

test('管理画面：配信予約の一覧から止める', async () => {
  const t = setup();
  await book(t, 'free');
  const id = t.DB.raw.prepare('SELECT id FROM deliveries').get().id;
  assert.match(await (await admin(t, '/admin/deliveries')).text(), /前日リマインド/);
  const res = await admin(t, '/admin/deliveries/stop', { id: String(id) });
  assert.equal(res.headers.get('Location'), '/admin/deliveries?done=stopped');
  await processDue(t.env, t.fetcher, remindAt);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 0);
  assert.match(await (await admin(t, '/admin/deliveries?view=failed')).text(), /手動で止めました/);
});

test('管理画面：各ページが開け、フォームのURLや個人情報をログに出さない', async () => {
  const t = setup();
  await book(t, 'free');
  for (const p of ['/admin', '/admin/deliveries', '/admin/templates', '/admin/templates/new', '/admin/integrations', '/admin/settings']) {
    const res = await admin(t, p);
    assert.equal(res.status, 200, p);
    assert.doesNotMatch(await res.text(), /TESTFORM1/, p);
  }
  const res = await admin(t, '/admin/svc', { name: 'calendar', value: 'off' });
  assert.equal(res.headers.get('Location'), '/admin/integrations?done=svc_off');
  assert.equal((await admin(t, '/admin/svc', { name: 'evil', value: 'off' })).headers.get('Location'), '/admin/integrations?done=notfound');
  assert.equal(t.DB.raw.prepare("SELECT value FROM settings WHERE key = 'svc_calendar'").get().value, '0');
});

test('先生への通知メールをオフにすると、予約の通知メールは送らない（お客さまへのお知らせは別）', async () => {
  const t = setup();
  t.DB.raw.exec("INSERT INTO settings (key, value) VALUES ('svc_teacher_mail', '0')");
  await book(t, 'personal', { slot: '2099-01-05|10:00〜11:30' });
  assert.equal(t.mails.filter((m) => m.action === 'notify' || (!m.action && !m.to)).length, 0);
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 1); // 振込のご案内
});

test('scheduleBooking：振込のないレッスンには振込のテンプレートを作らない', async () => {
  const t = setup();
  await book(t, 'free');
  await scheduleBooking(t.DB, row(t).id);
  const keys = t.DB.raw.prepare('SELECT t.key FROM deliveries d JOIN templates t ON t.id = d.template_id').all().map((r) => r.key);
  assert.deepEqual(keys, ['remind_day_before']);
});

// ---- 番号なしでつながる（予約した画面で、届いたLINEのリンクを開く） ----

const lkCookie = (res) => {
  const m = String(res.headers.get('Set-Cookie') || '').match(/mlb_lk=([0-9a-f]{32});[^,]*Path=\/line\/link;[^,]*HttpOnly; Secure/);
  return m ? `mlb_lk=${m[1]}` : null;
};
const openLink = (t, token, cookie) => worker.fetch(new Request(`${ORIGIN}/line/link/${token}`, { headers: cookie ? { Cookie: cookie } : {} }), t.env, {}, t.fetcher);

test('予約した画面で届いたLINEのリンクを開くと、番号なしでつながり、確定のお知らせがLINEにも届く', async () => {
  const t = setup();
  await ensureTemplates(t.DB);
  t.DB.raw.exec("UPDATE templates SET enabled = 1 WHERE key = 'booking_done'");
  const res = await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const cookie = lkCookie(res);
  assert.ok(cookie, 'done page sets the secret cookie');
  const html = await res.text();
  const b = row(t);
  assert.match(html, new RegExp(`<strong>${b.line_code}</strong>`)); // 念のため番号も出す
  // つながる前は、確定のお知らせはメールで届く
  assert.equal(t.mails.filter((m) => m.action === 'remind').length, 1);
  assert.equal(t.lines.length, 1); // LINEには確認のリンクだけ
  assert.doesNotMatch(t.lines[0].text, new RegExp(cookie.slice(7))); // 合言葉はLINEに書かない

  const page = await openLink(t, b.line_token, cookie);
  assert.match(await page.text(), /設定ができました/);
  assert.equal(row(t).line_uid, 'ktbdzw');
  assert.equal(row(t).line_secret, null);
  // 確定のお知らせがLINEにも1回だけ届く
  assert.equal(t.lines.length, 2);
  assert.match(t.lines[1].text, /山田/);
  const d = t.DB.raw.prepare("SELECT d.channel FROM deliveries d JOIN templates t ON t.id = d.template_id WHERE t.key = 'booking_done'").get();
  assert.equal(d.channel, 'mail+line');
  // もう一度開いても、二重には届かない
  assert.equal((await openLink(t, b.line_token, cookie)).status, 404);
  assert.equal(t.lines.length, 2);
  // 管理画面では「メール・LINE」と表示
  assert.match(await (await admin(t, '/admin/deliveries?view=sent')).text(), /メール・LINE/);
});

test('転送されたリンク：合言葉のない画面・違う合言葉では、番号を聞く（つながらない）', async () => {
  const t = setup();
  await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const b = row(t);
  assert.match(await (await openLink(t, b.line_token)).text(), /4けたの番号/);
  assert.match(await (await openLink(t, b.line_token, `mlb_lk=${'0'.repeat(32)}`)).text(), /4けたの番号/);
  assert.equal(row(t).line_uid, null);
  // 番号ではこれまでどおりつながる
  assert.match(await (await linkPage(t, b.line_token, b.line_code)).text(), /設定ができました/);
  assert.equal(row(t).line_uid, 'ktbdzw');
});

test('別の予約の合言葉では、つながらない', async () => {
  const t = setup();
  const first = await book(t, 'free', { cookie: 'mlb_pl=ktbdzw' });
  const cookieA = lkCookie(first);
  await book(t, 'free', { cookie: 'mlb_pl=zzzzzz', email: 'other@example.com', slot: '2099-01-05|13:00〜13:30' });
  const b = row(t);
  assert.match(await (await openLink(t, b.line_token, cookieA)).text(), /4けたの番号/);
  assert.equal(row(t).line_uid, null);
});

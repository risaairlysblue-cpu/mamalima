import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { diffEvents, readEventForm, insertSorted, bookingConflicts } from '../src/schedule.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { makeD1 } from './d1.js';

const ORIGIN = 'https://booking.test';
const TOKEN = 'github_pat_' + 'x'.repeat(40);
const API = 'https://api.github.com/repos/risaairlysblue-cpu/mamalima/contents/data/events.json';

const EVENTS = [
  { date: '2099-01-05', kind: 'private', title: '個別レッスン', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }], price: 12000 },
  { date: '2099-01-10', kind: 'group', title: 'グループレッスン', time: '10:00〜11:30', place: '講師自宅', price: 6000, capacity: 4, remaining: 4 },
];

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s, 'base64').toString('utf8');

// GitHub のふり
function fakeGitHub(events = EVENTS, { putStatus = 200 } = {}) {
  const state = { events: JSON.parse(JSON.stringify(events)), sha: 'sha1', puts: [] };
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(API)) {
      if (!init.method || init.method === 'GET') {
        return Response.json({ sha: state.sha, content: b64(JSON.stringify(state.events, null, 2)) });
      }
      const body = JSON.parse(init.body);
      state.puts.push({ body, headers: init.headers });
      if (putStatus !== 200) return new Response('{}', { status: putStatus });
      if (body.sha !== state.sha) return new Response('{}', { status: 409 });
      state.events = JSON.parse(unb64(body.content));
      state.sha = `sha${state.puts.length + 1}`;
      return Response.json({ content: { sha: state.sha }, commit: { sha: 'c1' } });
    }
    return new Response(JSON.stringify(state.events)); // 予約ページが読むホームページの日程
  };
  return { fetcher, state };
}

function setup(opts = {}) {
  const DB = makeD1();
  DB.raw.exec("UPDATE settings SET value = '1' WHERE key = 'accepting'");
  const gh = fakeGitHub(opts.events, opts);
  const env = { DB, ADMIN_PASSWORD: 'pw-123456789', ...(opts.noToken ? {} : { GITHUB_TOKEN: TOKEN }) };
  return { DB, env, ...gh };
}
const admin = async (t, path, form) => {
  const cookie = `${COOKIE}=${await makeSession(t.env.ADMIN_PASSWORD, Date.now())}`;
  const init = form ? { method: 'POST', body: new URLSearchParams(form), headers: { Origin: ORIGIN, Cookie: cookie } } : { headers: { Cookie: cookie } };
  return worker.fetch(new Request(ORIGIN + path, init), t.env, {}, t.fetcher);
};
const addBooking = (t, { menu = 'personal', date = '2099-01-05', label = '10:00〜11:30', start = 600, end = 690 } = {}) =>
  t.DB.raw
    .prepare(
      `INSERT INTO bookings (request_id, menu_id, date, time_label, start_min, end_min, resource, status, last_name, first_name, email, tel, child_name, child_age, memo, answers, first_time, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'teacher', 'confirmed', '山田', '花子', 'm@example.com', '090-0000-0000', 'たろう', '7ヶ月', '', '{}', 'yes', '2026-12-01T00:00:00Z')`,
    )
    .run(crypto.randomUUID(), menu, date, label, start, end);

const form = (over = {}) => ({
  date: '2099-01-20', kind: 'private', title: '個別レッスン', times: 'AM 10:00〜11:30\nPM 13:00〜14:30 満席', price: '12000', place: '', capacity: '', remaining: '', note: '',
  applyUrl: '', applyLabel: '', lineUrl: '', ...over,
});

// ---- しくみ ----

test('フォームから予定を作る：満席の枠、数字、項目の順番', () => {
  const { event, errors } = readEventForm(new URLSearchParams(form()));
  assert.deepEqual(errors, []);
  assert.deepEqual(event, {
    date: '2099-01-20', kind: 'private', title: '個別レッスン',
    sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30', full: true }], price: 12000,
  });
  const bad = readEventForm(new URLSearchParams(form({ date: '1/20', title: '', times: 'ごぜん', price: 'abc' })));
  assert.deepEqual(bad.errors, ['日付', 'タイトル', '時間帯（例：AM 10:00〜11:30）', '料金']);
  const g = readEventForm(new URLSearchParams(form({ kind: 'group', times: '10:00〜11:30', capacity: '4', remaining: '5' })));
  assert.ok(g.errors.includes('残り枠（定員より多くなっています）'));
  const js = readEventForm(new URLSearchParams(form({ applyUrl: 'javascript:alert(1)' })));
  assert.ok(js.errors.includes('申し込み先'));
});

test('変更点：追加・変更・削除がわかる', () => {
  const after = [{ ...EVENTS[0], sessions: [{ time: 'AM 10:00〜11:30', full: true }] }, { date: '2099-01-20', kind: 'aroma', title: 'アロマ', time: '10:00〜12:00' }];
  const d = diffEvents(EVENTS, after);
  assert.deepEqual(
    d.map((x) => x.type),
    ['change', 'remove', 'add'],
  );
  assert.deepEqual(insertSorted(EVENTS, { date: '2099-01-07' }).map((e) => e.date), ['2099-01-05', '2099-01-07', '2099-01-10']);
});

test('予約が入っている枠は、消したり時間を変えたりできない', async () => {
  const t = setup();
  addBooking(t, { menu: 'free', label: '13:00〜13:30', start: 780, end: 810 });
  // 削除
  assert.equal((await bookingConflicts(t.DB, EVENTS[0], null)).length, 1);
  // 午後の枠を消す
  assert.equal((await bookingConflicts(t.DB, EVENTS[0], { ...EVENTS[0], sessions: [{ time: 'AM 10:00〜11:30' }] })).length, 1);
  // 満席にするだけなら大丈夫
  assert.equal((await bookingConflicts(t.DB, EVENTS[0], { ...EVENTS[0], sessions: [EVENTS[0].sessions[0], { time: 'PM 13:00〜14:30', full: true }] })).length, 0);
  // 予約のない日はどれでも大丈夫
  assert.equal((await bookingConflicts(t.DB, EVENTS[1], null)).length, 0);
  // グループ：定員を予約数より少なくはできない・時間は変えられない
  addBooking(t, { menu: 'group', date: '2099-01-10', label: '10:00〜11:30' });
  addBooking(t, { menu: 'group', date: '2099-01-10', label: '10:00〜11:30' });
  assert.equal((await bookingConflicts(t.DB, EVENTS[1], { ...EVENTS[1], remaining: 1 })).length, 2);
  assert.equal((await bookingConflicts(t.DB, EVENTS[1], { ...EVENTS[1], remaining: 2 })).length, 0);
  assert.equal((await bookingConflicts(t.DB, EVENTS[1], { ...EVENTS[1], time: '13:00〜14:30' })).length, 2);
});

// ---- 管理画面 ----

test('日程の一覧が開ける。編集は下書きで、公開するまでホームページは変わらない', async () => {
  const t = setup();
  let res = await admin(t, '/admin/schedule?month=2099-01');
  let html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /1月5日/);
  assert.match(html, /グループレッスン/);
  assert.doesNotMatch(html, new RegExp(TOKEN));

  // 新しい予定を追加
  res = await admin(t, '/admin/schedule/save', form());
  assert.equal(res.headers.get('Location'), '/admin/schedule?month=2099-01&done=sch_saved');
  assert.equal(t.state.puts.length, 0);
  html = await (await admin(t, '/admin/schedule?month=2099-01')).text();
  assert.match(html, /まだ公開していない変更があります（1件）/);

  // 公開の確認 → 公開
  html = await (await admin(t, '/admin/schedule/publish')).text();
  assert.match(html, /追加/);
  assert.match(html, /1月20日/);
  res = await admin(t, '/admin/schedule/publish', {});
  assert.equal(res.headers.get('Location'), '/admin/schedule?done=sch_published');
  assert.equal(t.state.puts.length, 1);
  assert.equal(t.state.puts[0].body.sha, 'sha1');
  assert.equal(t.state.puts[0].body.branch, 'claude/wix-hp-rebuild-jxtcmb');
  assert.match(t.state.puts[0].headers.Authorization, /^Bearer /);
  assert.deepEqual(t.state.events.map((e) => e.date), ['2099-01-05', '2099-01-10', '2099-01-20']);
  // 下書きは空になる
  assert.doesNotMatch(await (await admin(t, '/admin/schedule?month=2099-01')).text(), /まだ公開していない変更/);
});

test('満席ボタンで枠を満席にでき、公開すると予約ページでも選べなくなる', async () => {
  const t = setup();
  const res = await admin(t, '/admin/schedule/full', { i: '0', d: '2099-01-05', s: '1' });
  assert.equal(res.headers.get('Location'), '/admin/schedule?month=2099-01&done=sch_saved');
  await admin(t, '/admin/schedule/publish', {});
  assert.equal(t.state.events[0].sessions[1].full, true);
  const page = await (await worker.fetch(new Request(`${ORIGIN}/lesson/free`), t.env, {}, t.fetcher)).text();
  assert.match(page, /13:00〜13:30/);
  assert.match(page, /disabled/);
});

test('予約が入っている予定は、管理画面からも削除できない', async () => {
  const t = setup();
  addBooking(t);
  const res = await admin(t, '/admin/schedule/delete', { i: '0', d: '2099-01-05' });
  assert.equal(res.headers.get('Location'), '/admin/schedule/edit?i=0&d=2099-01-05&done=sch_booked');
  const edit = await admin(t, '/admin/schedule/save', form({ i: '0', d: '2099-01-05', date: '2099-01-05', times: 'PM 13:00〜14:30' }));
  assert.match(await edit.text(), /ご予約が1件入っています/);
  assert.equal(t.DB.raw.prepare("SELECT value FROM settings WHERE key = 'schedule_draft'").get(), undefined);
});

test('編集のあとにホームページの日程が変わっていたら、上書きしない', async () => {
  const t = setup();
  await admin(t, '/admin/schedule/save', form());
  t.state.sha = 'sha-other'; // ほかの方法で更新された
  const html = await (await admin(t, '/admin/schedule/publish')).text();
  assert.match(html, /別の方法で変わっています/);
  const res = await admin(t, '/admin/schedule/publish', {});
  assert.equal(res.headers.get('Location'), '/admin/schedule/publish?done=sch_gh_conflict');
  assert.deepEqual(t.state.events.map((e) => e.date), ['2099-01-05', '2099-01-10']);
});

test('GitHubの鍵がなくても、一覧と下書きは使える（公開はできない）', async () => {
  const t = setup({ noToken: true });
  assert.equal((await admin(t, '/admin/schedule?month=2099-01')).status, 200);
  await admin(t, '/admin/schedule/save', form());
  const html = await (await admin(t, '/admin/schedule/publish')).text();
  assert.match(html, /GITHUB_TOKEN/);
  assert.doesNotMatch(html, /ホームページに公開する<\/button>/);
  assert.equal((await admin(t, '/admin/schedule/publish', {})).headers.get('Location'), '/admin/schedule/publish?done=sch_gh_config');
});

test('下書きを取り消せる・複製で新しい予定を作れる', async () => {
  const t = setup();
  await admin(t, '/admin/schedule/save', form());
  await admin(t, '/admin/schedule/discard', {});
  assert.doesNotMatch(await (await admin(t, '/admin/schedule?month=2099-01')).text(), /まだ公開していない変更/);
  const html = await (await admin(t, '/admin/schedule/new?from=1&d=2099-01-10')).text();
  assert.match(html, /value="グループレッスン"/);
  assert.match(html, /name="date" type="date" required value=""/);
});

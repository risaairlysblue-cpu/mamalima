import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { esc, jpDate } from '../src/index.js';
import { menus, slotsFor, todayJst } from '../src/menus.js';

// テストではホームページに通信せず、公開時点のコピーを使う
const offline = async () => { throw new Error('offline'); };
const get = (path, method = 'GET', fetcher = offline) => worker.fetch(new Request('https://example.test' + path, { method }), {}, {}, fetcher);

test('一覧ページに全メニューへのリンクが出る', async () => {
  const res = await get('/');
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const m of menus) assert.ok(html.includes(`href="/lesson/${m.id}"`), m.id);
  assert.ok(html.includes('noindex'));
});

test('各レッスンの専用ページが開く（末尾スラッシュ可）', async () => {
  for (const m of menus) {
    assert.equal((await get(`/lesson/${m.id}`)).status, 200, m.id);
    assert.equal((await get(`/lesson/${m.id}/`)).status, 200, m.id);
  }
});

test('日付見出しの下に時間ボタンが並ぶ（プルダウンではない）', async () => {
  const photo = menus.find((m) => m.id === 'photo');
  const html = (await (await get('/lesson/photo')).text());
  if (slotsFor(photo).length) {
    assert.ok(html.includes('<h2>12月16日（水）</h2>'));
    assert.ok(html.includes('10:00〜11:45'));
  }
  assert.ok(!html.includes('<select'));
  assert.ok(html.includes('奈良おもちゃ美術館'));
  assert.ok(html.includes('type="radio" name="shoot"'));
});

const cal = [
  { date: '2026-12-03', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] },
  { date: '2026-12-14', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30', full: true }, { time: 'PM 13:00〜14:30' }] },
  { date: '2026-12-07', kind: 'private', sessions: [{ time: 'AM 10:00〜11:30' }] },
  { date: '2026-12-24', kind: 'group', time: '10:00〜11:30', remaining: 0 },
  { date: '2026-12-10', kind: 'school', time: 'AM' },
];

test('カレンダーから日程を作る（今日以前は出さない・日付順・満席・AM/PM除去）', () => {
  const personal = menus.find((m) => m.id === 'personal');
  const s = slotsFor(personal, '2026-12-03', cal);
  assert.deepEqual(s.map((x) => x.date), ['2026-12-07', '2026-12-14']);
  assert.deepEqual(s[1].times, [{ label: '10:00〜11:30', full: true }, { label: '13:00〜14:30', full: false }]);
  const group = menus.find((m) => m.id === 'group');
  assert.equal(slotsFor(group, '2026-12-03', cal)[0].times[0].full, true);
  assert.deepEqual(slotsFor(menus.find((m) => m.id === 'massage'), '2026-12-03', cal), []);
});

test('日本時間の今日', () => {
  assert.equal(todayJst(new Date('2026-12-03T15:30:00Z')), '2026-12-04');
  assert.equal(todayJst(new Date('2026-12-03T14:59:00Z')), '2026-12-03');
});

test('フォームは無効化されていて送信できない', async () => {
  const html = await (await get('/lesson/massage')).text();
  assert.ok(html.includes('ご予約いただける日程はありません'));
  assert.match(html, /<button class="submit" disabled>/);
});

test('存在しないページは404、POSTは405', async () => {
  assert.equal((await get('/lesson/unknown')).status, 404);
  assert.equal((await get('/nothing')).status, 404);
  assert.equal((await get('/', 'POST')).status, 405);
});

test('曜日の自動計算と文字の安全処理', () => {
  assert.equal(jpDate('2026-12-16'), '12月16日（水）');
  assert.equal(jpDate('2026-12-20'), '12月20日（日）');
  assert.equal(esc('<a href="x">&\''), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
});

test('ホームページのカレンダーを読めたら、その内容で日程を出す', async () => {
  const live = [{ date: '2099-01-05', kind: 'group', time: '10:00〜11:30', remaining: 2 }];
  const fake = async (url) => {
    assert.ok(url.includes('github.io/mamalima/data/events.json'));
    return new Response(JSON.stringify(live));
  };
  const res = await get('/lesson/group', 'GET', fake);
  assert.equal(res.headers.get('X-Calendar-Source'), 'live');
  const html = await res.text();
  assert.ok(html.includes('1月5日（月）'));
  assert.ok(html.includes('残り2席'));
});

test('ホームページが読めないときは公開時点のコピーを使う', async () => {
  const res = await get('/lesson/group', 'GET', async () => new Response('err', { status: 500 }));
  assert.equal(res.headers.get('X-Calendar-Source'), 'fallback');
  assert.equal(res.status, 200);
});


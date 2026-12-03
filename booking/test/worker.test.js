import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { esc, jpDate } from '../src/index.js';
import { menus } from '../src/menus.js';

const get = (path, method = 'GET') => worker.fetch(new Request('https://example.test' + path, { method }));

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
  const html = await (await get('/lesson/photo')).text();
  assert.ok(html.includes('<h2>12月16日（水）</h2>'));
  assert.ok(html.includes('class="slot"'));
  assert.ok(html.includes('10:00〜12:00'));
  assert.ok(!html.includes('<select'));
  assert.ok(html.includes('前半を希望'));
  assert.ok(html.includes('type="radio" name="shoot"'));
});

test('仮日程には注意書きが付く', async () => {
  const html = await (await get('/lesson/personal')).text();
  assert.ok(html.includes('仮日程'));
  assert.ok(html.includes('12月14日（月）'));
});

test('フォームは無効化されていて送信できない', async () => {
  const html = await (await get('/lesson/free')).text();
  assert.ok(html.includes('日程は準備中'));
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { sendProlineText, prolineFormUrl } from '../src/proline.js';
import { makeSession, COOKIE } from '../src/auth.js';
import { makeD1 } from './d1.js';

const FORM = 'https://hpjouynr.autosns.app/fm/TESTFORM1';
const ORIGIN = 'https://booking.test';

function fake(reply = { status: '200', message: 'success' }, status = 200) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify(reply), { status });
  };
  return { fetcher, calls };
}

test('URLの形式：プロラインのフォームURLだけを受け付ける（余分な ? 以降は外す）', () => {
  assert.equal(prolineFormUrl({ PROLINE_FORM_URL: `${FORM}?uid=abc` }), FORM);
  assert.equal(prolineFormUrl({ PROLINE_FORM_URL: 'https://example.com/fm/x' }), null);
  assert.equal(prolineFormUrl({}), null);
});

test('本文をフォームのフィールドに入れて、uid 付きで送る。成功は記録に残る（本文は残さない）', async () => {
  const DB = makeD1();
  const { fetcher, calls } = fake();
  const r = await sendProlineText({ DB, PROLINE_FORM_URL: FORM }, fetcher, 'ktbdzw', 'こんにちは、山田さま', 'test');
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, `${FORM}?uid=ktbdzw`);
  assert.deepEqual(calls[0].body, { dataType: 'json', 'form7-1': 'こんにちは、山田さま' });
  const log = DB.raw.prepare('SELECT * FROM integration_log').all();
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, 1);
  assert.doesNotMatch(JSON.stringify(log), /山田/);
});

test('フィールド名は管理画面の設定を使う', async () => {
  const DB = makeD1();
  DB.raw.exec("INSERT INTO settings (key, value) VALUES ('proline_field', 'form9-2')");
  const { fetcher, calls } = fake();
  await sendProlineText({ DB, PROLINE_FORM_URL: FORM }, fetcher, 'ktbdzw', 'テスト');
  assert.ok('form9-2' in calls[0].body);
});

test('失敗：プロラインのエラー内容を短く記録する', async () => {
  const DB = makeD1();
  const { fetcher } = fake({ status: '400', message: 'validation error form', error_description: 'already answered' }, 400);
  const r = await sendProlineText({ DB, PROLINE_FORM_URL: FORM }, fetcher, 'ktbdzw', 'テスト');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'already answered');
});

test('未設定・おかしなユーザーIDでは送らない', async () => {
  const DB = makeD1();
  const { fetcher, calls } = fake();
  assert.equal((await sendProlineText({ DB }, fetcher, 'ktbdzw', 'x')).reason, 'config');
  assert.equal((await sendProlineText({ DB, PROLINE_FORM_URL: FORM }, fetcher, '../x', 'x')).reason, 'uid');
  assert.equal(calls.length, 0);
});

test('管理画面からテスト送信できる', async () => {
  const DB = makeD1();
  const env = { DB, ADMIN_PASSWORD: 'pw-123456789', PROLINE_FORM_URL: FORM };
  const { fetcher, calls } = fake();
  const cookie = `${COOKIE}=${await makeSession(env.ADMIN_PASSWORD, Date.now())}`;
  const res = await worker.fetch(
    new Request(`${ORIGIN}/admin/proline/test`, { method: 'POST', body: new URLSearchParams({ uid: 'ktbdzw' }), headers: { Origin: ORIGIN, Cookie: cookie } }),
    env, {}, fetcher,
  );
  assert.equal(res.headers.get('Location'), '/admin/integrations?done=pl_ok');
  assert.match(calls[0].body['form7-1'], /テスト/);
  const page = await (await worker.fetch(new Request(`${ORIGIN}/admin/integrations`, { headers: { Cookie: cookie } }), env, {}, fetcher)).text();
  assert.match(page, /プロライン（お客さまへのLINE）<\/span><span class="tag">連携中/);
  assert.match(page, /成功（テスト）/);
  assert.doesNotMatch(page, /TESTFORM1/); // フォームのURLは画面に出さない
});

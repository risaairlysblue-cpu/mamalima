// お客さま用LINE（プロラインフリー経由）
// プロラインの「予約システム連携（送信用）」フォームに、本文を代理登録する。
// フォームの完了メッセージが本文の差し込み（[[form7-1]]）だけになっているので、本文がそのままお客さまのLINEに届く。
// 公式マニュアル：https://autosns.co.jp/manual/start/external/receive_request
//
// 必要な Secret：PROLINE_FORM_URL（https://〇〇.autosns.app/fm/フォームID）
//   このURLを知っていれば誰にでも送れてしまうので、ソースや画面には出さない。
// 設定（管理画面）：proline_field（本文のフィールド名。初期値 form7-1）

import { getSetting } from './db.js';

const FORM_RE = /^https:\/\/[a-z0-9-]+\.autosns\.app\/fm\/[A-Za-z0-9]+$/;
export const UID_RE = /^[A-Za-z0-9]{4,32}$/;
const FIELD_RE = /^form\d+-\d+$/;

export function prolineFormUrl(env) {
  const v = String(env.PROLINE_FORM_URL || '').trim().split(/[?#]/)[0].replace(/\/+$/, '');
  return FORM_RE.test(v) ? v : null;
}
export const prolineReady = (env) => !!prolineFormUrl(env);
export const prolineMisconfigured = (env) => !!(env.PROLINE_FORM_URL && !prolineFormUrl(env));

export async function prolineField(db) {
  const f = db ? String((await getSetting(db, 'proline_field', 'form7-1')) || '') : 'form7-1';
  return FIELD_RE.test(f) ? f : 'form7-1';
}

// 連携の記録（成功・失敗と短い理由だけ。本文やお名前は残さない）
export async function logIntegration(db, service, action, ok, detail = '', now = new Date()) {
  if (!db) return;
  try {
    await db.batch([
      db.prepare('INSERT INTO integration_log (service, action, ok, detail, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(service, action, ok ? 1 : 0, String(detail).slice(0, 80), now.toISOString()),
      db.prepare('DELETE FROM integration_log WHERE at < ?1').bind(new Date(now.getTime() - 90 * 86400000).toISOString()),
    ]);
  } catch (e) {
    console.log('integration log failed');
  }
}

export async function recentLogs(db, service, limit = 10) {
  const { results } = await db.prepare('SELECT ok, action, detail, at FROM integration_log WHERE service = ?1 ORDER BY id DESC LIMIT ?2').bind(service, limit).all();
  return results;
}

// LINEに送る。結果は { ok, reason }（reason はお客さまの情報を含まない短い記号）
export async function sendProlineText(env, fetcher, uid, text, action = 'send') {
  const db = env.DB;
  const done = async (ok, reason = '') => {
    await logIntegration(db, 'proline', action, ok, reason);
    return ok ? { ok: true } : { ok: false, reason };
  };
  const base = prolineFormUrl(env);
  if (!base) return done(false, 'config');
  if (!UID_RE.test(String(uid || ''))) return done(false, 'uid');
  const body = String(text || '').trim().slice(0, 4500);
  if (!body) return done(false, 'empty');
  let res;
  try {
    res = await fetcher(`${base}?uid=${encodeURIComponent(uid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataType: 'json', [await prolineField(db)]: body }),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    return done(false, 'network');
  }
  let data = null;
  try {
    data = JSON.parse(await res.text());
  } catch (e) {
    return done(false, `http${res.status}`);
  }
  if (res.ok && data && String(data.status) === '200') return done(true);
  const why = data && (typeof data.error_description === 'string' ? data.error_description : data.message);
  return done(false, String(why || `http${res.status}`).replace(/[^\w .-]/g, '').slice(0, 60));
}

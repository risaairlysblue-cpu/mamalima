// Gmail への通知（Google Apps Script 経由。booking/gas/notify.gs を参照）
// 必要な Secret：NOTIFY_MAIL_URL（Apps Script のウェブアプリURL + ?key=合言葉）
// 講師へのお知らせのほか、バージョン2からはお客さまへの前日リマインドと Google カレンダー登録もここを通す。

import { logIntegration } from './proline.js';

// Apps Script のウェブアプリURL（…/exec）
const EXEC_RE = /https:\/\/script\.google\.com\/(?:a\/macros\/[^/\s]+|macros)\/s\/[^/\s?]+\/exec/;
const KEY_RE = /^[0-9a-fA-F]{32,}$/;

// 送り先URL（合言葉つき）を作る
//  ・NOTIFY_MAIL_URL に「…/exec?key=合言葉」まで入っていれば、それを使う（前後の余分な文字は無視）
//  ・NOTIFY_MAIL_URL が「…/exec」だけなら、NOTIFY_MAIL_KEY の合言葉を付ける
export function mailUrl(env) {
  const v = String(env.NOTIFY_MAIL_URL || '');
  const full = v.match(/https:\/\/script\.google\.com\/[^\s?]+\?key=[0-9a-fA-F]{32,}/);
  if (full) return full[0];
  const exec = v.match(EXEC_RE);
  const key = String(env.NOTIFY_MAIL_KEY || '').trim();
  if (exec && KEY_RE.test(key)) return `${exec[0]}?key=${key}`;
  return null;
}
export const mailReady = (env) => !!mailUrl(env);
// 登録はされているが、形式が違う
export const mailMisconfigured = (env) => !!(env.NOTIFY_MAIL_URL && !mailUrl(env));

// Apps Script にお願いを送って、結果と失敗の理由を返す（理由はお客さまの情報を含まない短い記号）
// カレンダーの登録・削除は、成功・失敗と短い理由だけを「連携の記録」に残す（お名前や内容は残さない）
const LOGGED = { cal_add: 'cal_add', cal_del: 'cal_del' };
export async function gasCall(env, fetcher, payload) {
  const r = await gasCallRaw(env, fetcher, payload);
  const act = LOGGED[payload.action];
  if (act && env.DB) await logIntegration(env.DB, 'calendar', act, r.ok, r.ok ? '' : r.detail || r.reason);
  return r;
}

async function gasCallRaw(env, fetcher, payload) {
  if (!mailReady(env)) return { ok: false, reason: 'config' };
  let res;
  try {
    res = await fetcher(mailUrl(env), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.log(`gas ${payload.action || 'notify'} failed: network`); // 個人情報はログに出さない
    return { ok: false, reason: 'network' };
  }
  if (res.status === 404) return { ok: false, reason: 'notfound' };
  if (!res.ok) return { ok: false, reason: 'http', detail: `http${res.status}` };
  let data = null;
  let text = '';
  try {
    text = await res.text();
    data = JSON.parse(text);
  } catch (e) {
    // Apps Script のエラー画面（中身は残さず、権限の問題かどうかだけ見分ける）
    const perm = /permission|authoriz|権限|承認/i.test(text);
    console.log(`gas ${payload.action || 'notify'} failed: ${perm ? 'permission' : 'not json'}`);
    return { ok: false, reason: 'html', detail: perm ? 'permission' : 'html' };
  }
  if (data && data.ok === true) return { ok: true, data };
  const reason = data && data.error === 'key' ? 'key' : 'script';
  const detail = /^[a-z_]{1,20}$/.test(String((data && data.error) || '')) ? `script_${data.error}` : reason;
  console.log(`gas ${payload.action || 'notify'} failed: ${detail}`);
  return { ok: false, reason, detail };
}

// 講師へのお知らせメール
export async function sendMailDetailed(env, fetcher, { subject, body, replyTo }) {
  const r = await gasCall(env, fetcher, { subject, body, replyTo });
  return r.ok ? { ok: true } : r;
}

// Apps Script のバージョンを確かめる（2以上ならリマインド・カレンダーに対応）。
// 古いスクリプトは JSON を返さないので 1 とみなす。届かなければ 0。
export async function gasVersion(env, fetcher) {
  if (!mailReady(env)) return 0;
  try {
    const res = await fetcher(`${mailUrl(env)}&action=ping`, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!res.ok) return 0;
    const text = await res.text();
    try {
      const d = JSON.parse(text);
      return d && d.ok === true ? Number(d.v) || 1 : 0;
    } catch (e) {
      return text.includes('MamaLima') ? 1 : 0;
    }
  } catch (e) {
    return 0;
  }
}

export async function sendMail(env, fetcher, msg) {
  return (await sendMailDetailed(env, fetcher, msg)).ok;
}

// 形式が違うときに、どこが違うかを教える（値そのものは表示しない）
export function mailProblem(env) {
  const v = String(env.NOTIFY_MAIL_URL || '');
  if (!v || mailUrl(env)) return null;
  if (!v.includes('script.google.com')) return 'Apps Script のURL（https://script.google.com/…）が入っていません。';
  if (!EXEC_RE.test(v)) return 'Apps Script の「ウェブアプリのURL」（https://script.google.com/macros/s/…/exec）ではないようです。「デプロイ」→「デプロイを管理」に出るURLを登録してください。';
  return '合言葉（NOTIFY_MAIL_KEY）が登録されていません。';
}

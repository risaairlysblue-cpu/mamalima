// LINE通知（通知専用のLINE公式アカウント → 講師のLINEへ）
// 必要な Secrets（Cloudflare の「変数とシークレット」に登録。ソースには書かない）
//   LINE_CHANNEL_SECRET        … LINE Developers の「チャネルシークレット」
//   LINE_CHANNEL_ACCESS_TOKEN  … LINE Developers の「チャネルアクセストークン（長期）」
//
// 通知先の登録：管理画面で「登録コードを発行」→ 通知用アカウントに「登録 123456」と送る。
// コードを知っている人だけが通知先になれるので、ほかの人が友だち追加しても予約情報は届かない。

import { getSetting, setSetting } from './db.js';

const API = 'https://api.line.me/v2/bot/message';
const enc = new TextEncoder();
const CODE_MINUTES = 30;

export const lineReady = (env) => !!(env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN);

// LINE から届いた通知が本物かどうか（署名）を確認する
export async function validSignature(secret, body, signature) {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  const expected = btoa(String.fromCharCode(...sig));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

async function callLine(env, fetcher, path, payload) {
  const res = await fetcher(`${API}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

export async function pushText(env, fetcher, to, text) {
  if (!lineReady(env) || !to) return false;
  try {
    return await callLine(env, fetcher, 'push', { to, messages: [{ type: 'text', text: text.slice(0, 4900) }] });
  } catch (e) {
    console.log('LINE push failed'); // 個人情報はログに出さない
    return false;
  }
}

// 新しい予約・キャンセルを講師に知らせる（失敗しても予約そのものには影響させない）
export async function notifyAdmin(env, fetcher, text) {
  if (!lineReady(env) || !env.DB) return false;
  const to = await getSetting(env.DB, 'line_notify_to');
  return pushText(env, fetcher, to, text);
}

// 通知先を登録するためのコード（6けた・30分有効）を発行する
export async function issueLinkCode(db, now = Date.now()) {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  const code = String(n).padStart(6, '0');
  await setSetting(db, 'line_link_code', code);
  await setSetting(db, 'line_link_exp', String(now + CODE_MINUTES * 60000));
  return code;
}

export async function linkStatus(db, now = Date.now()) {
  const to = await getSetting(db, 'line_notify_to');
  const code = await getSetting(db, 'line_link_code');
  const exp = Number(await getSetting(db, 'line_link_exp', '0'));
  return { linked: !!to, code: code && exp > now ? code : null, exp };
}

export async function unlink(db) {
  await setSetting(db, 'line_notify_to', '');
}

// LINE からの Webhook（通知用アカウントにメッセージが届いたとき）
export async function handleWebhook(request, env, fetcher, now = Date.now()) {
  const body = await request.text();
  if (!lineReady(env) || !(await validSignature(env.LINE_CHANNEL_SECRET, body, request.headers.get('X-Line-Signature')))) {
    return new Response('Unauthorized', { status: 401 });
  }
  let events = [];
  try {
    events = JSON.parse(body).events || [];
  } catch (e) {
    return new Response('Bad Request', { status: 400 });
  }
  const db = env.DB;
  for (const ev of events) {
    if (!ev.replyToken) continue;
    let reply = 'こちらは MamaLima の予約通知専用アカウントです。';
    if (ev.type === 'message' && ev.message && ev.message.type === 'text' && ev.source && ev.source.userId && db) {
      const m = ev.message.text.replace(/\s+/g, ' ').trim().match(/^登録 ?(\d{6})$/);
      if (m) {
        const { code } = await linkStatus(db, now);
        if (code && m[1] === code) {
          await setSetting(db, 'line_notify_to', ev.source.userId);
          await setSetting(db, 'line_link_code', '');
          reply = '通知先に登録しました。新しい予約が入ると、このLINEにお知らせします。';
        } else {
          reply = '登録コードが違うか、有効期限（30分）が切れています。管理画面でコードを発行し直してください。';
        }
      }
    }
    try {
      await callLine(env, fetcher, 'reply', { replyToken: ev.replyToken, messages: [{ type: 'text', text: reply }] });
    } catch (e) {
      console.log('LINE reply failed');
    }
  }
  return new Response('OK');
}

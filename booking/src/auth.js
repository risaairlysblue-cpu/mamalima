// 管理画面のログイン
// パスワードは Cloudflare の Secrets（ADMIN_PASSWORD）に保存し、ソースには書かない。
// ログイン状態は、パスワードから作った署名付きの Cookie で確認する。
// パスワードを変えると、それまでのログインはすべて無効になる。

const enc = new TextEncoder();
const SESSION_HOURS = 12;
export const COOKIE = 'mlb_admin';

export async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 長さが同じ文字列を、かかる時間が変わらない方法で比べる
export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function passwordOk(secret, input) {
  if (!secret || typeof input !== 'string') return false;
  const [a, b] = await Promise.all([hmacHex('pw-check', secret), hmacHex('pw-check', input)]);
  return sameText(a, b);
}

export async function makeSession(secret, now = Date.now()) {
  const exp = now + SESSION_HOURS * 3600 * 1000;
  return `${exp}.${await hmacHex(secret, 'admin:' + exp)}`;
}

export async function sessionOk(secret, value, now = Date.now()) {
  if (!secret || !value) return false;
  const [exp, sig] = String(value).split('.');
  if (!exp || !sig || Number(exp) < now) return false;
  return sameText(sig, await hmacHex(secret, 'admin:' + exp));
}

export function readCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

export function sessionCookie(value, maxAge = SESSION_HOURS * 3600) {
  return `${COOKIE}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

// 接続元を記録するときは、IPアドレスそのものではなく変換した値だけを保存する
export function ipHash(secret, ip) {
  return hmacHex(secret || 'no-secret', 'ip:' + (ip || 'unknown'));
}

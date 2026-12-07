// お客さまのLINE（プロラインのユーザーID）と予約の紐付け
//
//  1. プロラインのリッチメニューなどから「予約システムのURL?pl=[[uid]]」で来た方は、uid を Cookie に覚える
//  2. その方が予約すると、uid を「確認待ち」として予約に記録する
//     ・前に同じメールアドレスと uid の組み合わせを確認済みなら、すぐ確認済みにする
//  3. 確認待ちのときは、そのLINEに「確認ページ」のリンクを送り（予約の内容は書かない）、
//     予約完了画面に出した4けたの番号を入れてもらう。番号が合えば確認済み
//  → URLが転送されて別の方の uid が入っていても、番号を知らない人には紐付かない
//     （プロラインの公式マニュアルでも、uid 付きURLの転送による取り違えが注意されている）

import { UID_RE, prolineReady, sendProlineText } from './proline.js';
import { getSetting, getBooking } from './db.js';
import { esc, page, sameOrigin, LINE_URL } from './ui.js';

export const PL_COOKIE = 'mlb_pl';
const MAX_TRIES = 5;
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');

export function readUid(request) {
  const m = String(request.headers.get('Cookie') || '').match(/(?:^|;\s*)mlb_pl=([A-Za-z0-9]{4,32})(?:;|$)/);
  return m ? m[1] : null;
}

// ?pl=uid 付きで来たら Cookie に覚えて、uid のないURLに移る（URLに残さない）
export function captureUid(request) {
  const url = new URL(request.url);
  const uid = url.searchParams.get('pl');
  if (uid === null) return null;
  url.searchParams.delete('pl');
  const headers = { Location: url.pathname + url.search, 'Cache-Control': 'no-store' };
  if (UID_RE.test(uid)) headers['Set-Cookie'] = `${PL_COOKIE}=${uid}; Path=/; Max-Age=${60 * 60 * 24 * 60}; HttpOnly; Secure; SameSite=Lax`;
  return new Response(null, { status: 303, headers });
}

const normEmail = (e) => String(e || '').trim().toLowerCase();

// 予約が保存されたあと：確認済みにするか、確認待ちにして番号を発行する
// 返り値：{ state: 'linked' | 'pending' | 'none', code }
export async function linkOnBooking(env, bookingId, uid, now = new Date()) {
  const db = env.DB;
  if (!uid || !UID_RE.test(uid) || !prolineReady(env) || (await getSetting(db, 'svc_proline', '1')) === '0') return { state: 'none' };
  const b = await getBooking(db, bookingId);
  if (!b) return { state: 'none' };
  const known = await db.prepare('SELECT 1 FROM line_links WHERE uid = ?1 AND email = ?2').bind(uid, normEmail(b.email)).first();
  if (known) {
    await db.prepare('UPDATE bookings SET line_uid = ?2 WHERE id = ?1').bind(b.id, uid).run();
    await db.prepare('UPDATE line_links SET verified_at = ?3 WHERE uid = ?1 AND email = ?2').bind(uid, normEmail(b.email), now.toISOString()).run();
    return { state: 'linked' };
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
  await db
    .prepare('UPDATE bookings SET line_pending = ?2, line_code = ?3, line_token = ?4, line_tries = 0 WHERE id = ?1')
    .bind(b.id, uid, code, hex(16))
    .run();
  return { state: 'pending', code };
}

// 確認待ちの方のLINEへ、確認ページのリンクを送る（予約の内容は書かない）
export async function sendLinkMessage(env, fetcher, bookingId, origin) {
  const b = await getBooking(env.DB, bookingId);
  if (!b || !b.line_pending || !b.line_token) return { ok: false, reason: 'notpending' };
  const text =
    'MamaLimaです。ご予約ありがとうございます。\n\n' +
    'このLINEでも、ご予約のお知らせ（前日のご案内など）をお受け取りいただけます。\n' +
    'ご希望の方は、下のページを開いて、予約完了画面に表示された4けたの番号を入力してください。\n' +
    `${origin}/line/link/${b.line_token}\n\n` +
    'お心当たりがない場合は、このメッセージはそのままにしてください。';
  return sendProlineText(env, fetcher, b.line_pending, text, 'link');
}

const linkPage = (title, body, status = 200) => page(`${title} | MamaLima`, `<h1>${esc(title)}</h1>${body}`, { status });

const findByToken = (db, token) =>
  /^[0-9a-f]{32}$/.test(token) ? db.prepare("SELECT * FROM bookings WHERE line_token = ?1 AND status = 'confirmed'").bind(token).first() : null;

const expired = () =>
  linkPage(
    'このページは使えません',
    `<p class="lead">有効期限が切れたか、すでに設定が済んでいます。</p><p class="center">ご不明な点は、<a href="${LINE_URL}">公式LINE</a>からお気軽にご連絡ください。</p>`,
    404,
  );

export async function handleLinkPage(request, env, token, now = new Date()) {
  const db = env.DB;
  const b = db && (await findByToken(db, token));
  if (!b || b.line_tries >= MAX_TRIES) return expired();
  const form = (msg = '') =>
    linkPage(
      'LINEでのお知らせ',
      (msg ? `<p class="error" role="alert">${esc(msg)}</p>` : '') +
        `<p class="lead">予約完了画面に表示された4けたの番号を入力してください。</p>` +
        `<form method="post" class="box"><label for="code">4けたの番号</label>` +
        `<input id="code" name="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="one-time-code" required>` +
        `<button class="btn">このLINEで受け取る</button></form>` +
        `<p class="after">番号がわからないときは、<a href="${LINE_URL}">公式LINE</a>からお気軽にご連絡ください。メールでのお知らせは、これまでどおり届きます。</p>`,
    );
  if (request.method !== 'POST') return form();
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const code = String((await request.formData()).get('code') || '').trim();
  if (code !== b.line_code) {
    await db.prepare('UPDATE bookings SET line_tries = line_tries + 1 WHERE id = ?1').bind(b.id).run();
    if (b.line_tries + 1 >= MAX_TRIES) return expired();
    return form('番号が違うようです。もう一度ご確認ください。');
  }
  await db.batch([
    db.prepare('UPDATE bookings SET line_uid = line_pending, line_pending = NULL, line_code = NULL, line_token = NULL WHERE id = ?1').bind(b.id),
    db
      .prepare('INSERT INTO line_links (uid, email, verified_at) VALUES (?1, ?2, ?3) ON CONFLICT (uid, email) DO UPDATE SET verified_at = excluded.verified_at')
      .bind(b.line_pending, normEmail(b.email), now.toISOString()),
  ]);
  return linkPage(
    '設定ができました',
    '<p class="lead">これから、ご予約のお知らせをLINEでもお送りします。</p><p class="center">お会いできるのを楽しみにしています。</p>',
  );
}

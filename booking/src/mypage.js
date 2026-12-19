// お客さまのマイページ（/my）
//  ・ご予約ごとの確認ページ /my/b/{鍵}（予約完了画面・お知らせに載せるリンク。鍵を知っている方だけが開ける）
//  ・メールアドレスでのログイン /my → メールに届くリンク（30分・1回だけ）→ ご予約の一覧
//  ・レッスンの3日前まで：日時の変更・キャンセルができる（入金済みのキャンセルは公式LINEで）
// 電話番号・メール・ご相談の内容は、このページには表示しない（リンクが転送されても困らないように）。

import { menuById, slotsFor, baseSeats, todayJst, answerLines } from './menus.js';
import { loadEvents } from './events.js';
import { getBooking, changeBookingSlot, cancelBooking, confirmedBookings, normEmail, recentFailures, recordFailure } from './db.js';
import { hmacHex, sameText, readCookie, ipHash } from './auth.js';
import { esc, jpDate, page, sameOrigin, LINE_URL, personName } from './ui.js';
import { gasCall, sendMail } from './mail.js';
import { notifyAdmin } from './line.js';
import { addBookingToCalendar, removeFromCalendar, lastKnownGasVersion } from './followup.js';
import { scheduleBooking, svcEnabled } from './deliveries.js';
import { dueDate, yen } from './payment.js';

export const CHANGE_DAYS = 3; // レッスンの3日前まで
const LOGIN_MINUTES = 30;
const SESSION_DAYS = 7;
const MY_COOKIE = 'mlb_my';
const MAX_REQUESTS = 5; // 1時間あたりのログインリンクの申し込み

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store', ...headers } });
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');
const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

const myPage = (title, body, status = 200, headers = {}) => page(`${title} | MamaLima`, body, { status, headers });

export const canChange = (b, today = todayJst()) => b.status === 'confirmed' && b.date >= addDays(today, CHANGE_DAYS);
export const canCancel = (b, today = todayJst()) => canChange(b, today) && !b.paid_at;

const findByManage = (db, tok) => (/^[0-9a-f]{32}$/.test(tok) ? db.prepare('SELECT * FROM bookings WHERE manage_token = ?1').bind(tok).first() : null);

// ---- ログイン ----

async function makeMySession(secret, email, now = Date.now()) {
  const exp = now + SESSION_DAYS * 86400000;
  return `${b64u(email)}.${exp}.${await hmacHex(secret, `my:${email}:${exp}`)}`;
}
async function mySession(secret, request, now = Date.now()) {
  const v = readCookie(request, MY_COOKIE);
  if (!secret || !v) return null;
  const [e, exp, sig] = v.split('.');
  if (!e || !exp || !sig || Number(exp) < now) return null;
  let email;
  try {
    email = unb64u(e);
  } catch (err) {
    return null;
  }
  return sameText(sig, await hmacHex(secret, `my:${email}:${exp}`)) ? email : null;
}
const myCookie = (value, maxAge) => `${MY_COOKIE}=${value}; Path=/my; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function customerMailReady(env) {
  return (await svcEnabled(env.DB, 'customer_mail')) && (await lastKnownGasVersion(env.DB)) >= 2;
}

function loginForm(msg = '') {
  return myPage(
    'ご予約の確認',
    `<h1>ご予約の確認</h1>` +
      (msg ? `<p class="error" role="alert">${esc(msg)}</p>` : '') +
      `<p class="lead">ご予約のときに入力したメールアドレスを入れてください。ご予約の確認ページを開くためのリンクをお送りします。</p>` +
      `<form method="post" action="/my" class="box"><label for="em">メールアドレス</label>` +
      `<input id="em" name="email" type="email" maxlength="120" autocomplete="email" required>` +
      `<button class="btn">リンクを受け取る</button></form>` +
      `<p class="after">メールが届かないときや、わからないことがあるときは、<a href="${LINE_URL}">公式LINE</a>からお気軽にご連絡ください。</p>`,
  );
}

async function requestLogin(request, env, fetcher) {
  const db = env.DB;
  const secret = env.ADMIN_PASSWORD;
  const now = Date.now();
  const who = await ipHash(secret, `my:${request.headers.get('CF-Connecting-IP')}`);
  if ((await recentFailures(db, who, now - 3600000)) >= MAX_REQUESTS) {
    return loginForm('お手続きが続いたため、少し時間をおいてからお試しください。');
  }
  await recordFailure(db, who, now);
  const email = normEmail((await request.formData()).get('email'));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return loginForm('メールアドレスをご確認ください。');
  const has = await db.prepare("SELECT 1 FROM bookings WHERE lower(trim(email)) = ?1 AND status = 'confirmed' LIMIT 1").bind(email).first();
  if (has && (await customerMailReady(env))) {
    const token = hex(16);
    await db
      .prepare('INSERT INTO my_logins (token_hash, email, expires_at) VALUES (?1, ?2, ?3)')
      .bind(await hmacHex(secret, `mylogin:${token}`), email, now + LOGIN_MINUTES * 60000)
      .run();
    const origin = new URL(request.url).origin;
    await gasCall(env, fetcher, {
      action: 'remind',
      to: email,
      subject: '【MamaLima】ご予約の確認ページのご案内',
      body:
        'MamaLimaです。\nご予約の確認ページを開くためのリンクをお送りします。\n\n' +
        `${origin}/my/login/${token}\n\n` +
        `※ このリンクは${LOGIN_MINUTES}分間、1回だけ使えます。\n` +
        '※ お心当たりがない場合は、このメールはそのままにしてください。\n\nMamaLima',
    });
  }
  // ご予約があるかどうかは画面に出さない（ほかの方に知られないように）
  return myPage(
    'メールをご確認ください',
    `<h1>メールをご確認ください</h1><p class="lead">ご予約のあるメールアドレスでしたら、確認ページのリンクをお送りしました。</p>` +
      `<div class="box"><p>リンクは${LOGIN_MINUTES}分間使えます。届かないときは、迷惑メールのフォルダもご確認ください。</p>` +
      `<p>それでも届かないときは、<a href="${LINE_URL}">公式LINE</a>からお気軽にご連絡ください。</p></div>`,
  );
}

async function useLogin(request, env, token) {
  const db = env.DB;
  const secret = env.ADMIN_PASSWORD;
  const bad = () =>
    myPage(
      'このリンクは使えません',
      `<h1>このリンクは使えません</h1><p class="lead">有効期限が切れたか、すでに使われたリンクです。</p><p class="center"><a href="/my">もう一度リンクを受け取る</a></p>`,
      404,
    );
  if (!/^[0-9a-f]{32}$/.test(token)) return bad();
  const hash = await hmacHex(secret, `mylogin:${token}`);
  const row = await db.prepare('SELECT * FROM my_logins WHERE token_hash = ?1').bind(hash).first();
  if (!row || row.used_at || row.expires_at < Date.now()) return bad();
  // メールのリンクの自動チェックで使われてしまわないよう、ボタンを押してから開く
  if (request.method !== 'POST') {
    return myPage(
      'ご予約の確認',
      `<h1>ご予約の確認</h1><form method="post"><button class="btn">ご予約の確認ページを開く</button></form>`,
    );
  }
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const res = await db.prepare('UPDATE my_logins SET used_at = ?2 WHERE token_hash = ?1 AND used_at IS NULL').bind(hash, Date.now()).run();
  if ((res.meta && res.meta.changes) !== 1) return bad();
  return redirect('/my/home', { 'Set-Cookie': myCookie(await makeMySession(secret, row.email), SESSION_DAYS * 86400) });
}

// ---- ご予約の一覧・詳細 ----

const statusText = (b, today) =>
  b.status === 'cancelled' ? 'キャンセル済み' : b.date < today ? 'ご参加ありがとうございました' : 'ご予約中';

async function homePage(env, email) {
  const today = todayJst();
  const { results } = await env.DB
    .prepare("SELECT * FROM bookings WHERE lower(trim(email)) = ?1 AND date >= ?2 ORDER BY date DESC, start_min DESC LIMIT 30")
    .bind(email, addDays(today, -180))
    .all();
  const upcoming = results.filter((b) => b.status === 'confirmed' && b.date >= today).reverse();
  const others = results.filter((b) => !(b.status === 'confirmed' && b.date >= today));
  const item = (b) => {
    const m = menuById(b.menu_id) || { name: b.menu_id };
    return `<a class="menu" href="/my/b/${esc(b.manage_token)}"><strong>${esc(jpDate(b.date))} ${esc(b.time_label)}</strong><span>${esc(m.name)}・${esc(statusText(b, today))}　›</span></a>`;
  };
  const body =
    `<h1>ご予約の確認</h1>` +
    `<h2>これからのご予約</h2>` +
    (upcoming.length ? upcoming.map(item).join('') : '<p class="center">これからのご予約はありません。</p><p class="center"><a href="/">レッスンを予約する</a></p>') +
    (others.length ? `<h2>これまでのご予約</h2>${others.map(item).join('')}` : '') +
    `<form method="post" action="/my/logout" class="center" style="margin-top:24px"><button class="small-btn">このページを閉じる（ログアウト）</button></form>`;
  return myPage('ご予約の確認', body);
}

function bookingPage(b, flash = '') {
  const m = menuById(b.menu_id) || { name: b.menu_id };
  const today = todayJst();
  let answers = {};
  try {
    answers = JSON.parse(b.answers || '{}');
  } catch (e) {}
  const extra = answerLines(m, answers)
    .map((a) => `<li>${esc(a.label)}：${esc(a.value)}</li>`)
    .join('');
  const pay =
    b.amount > 0
      ? `<li>お振込み：${esc(yen(b.amount))}（${b.paid_at ? '入金を確認しました' : `お振込み期限 ${esc(jpDate(b.pay_due || b.date))}`}）</li>`
      : m.payNote
        ? `<li>${esc(m.payNote)}</li>`
        : '';
  let actions = '';
  if (b.status === 'confirmed' && b.date >= today) {
    if (canChange(b, today)) {
      actions =
        `<p class="center"><a class="small-btn" style="text-decoration:none;display:inline-block" href="/my/b/${esc(b.manage_token)}/change">日時を変更する</a></p>` +
        (canCancel(b, today)
          ? `<form method="post" action="/my/b/${esc(b.manage_token)}/cancel" class="center" style="margin-top:10px" data-confirm="${esc(`${jpDate(b.date)} ${b.time_label}のご予約をキャンセルしますか？`)}"><button class="small-btn">キャンセルする</button></form>`
          : `<p class="small center">入金済みのご予約のキャンセルは、ご返金のご案内があるため、<a href="${LINE_URL}">公式LINE</a>からご連絡ください。</p>`) +
        `<p class="small center">日時の変更・キャンセルは、レッスンの${CHANGE_DAYS}日前（${esc(jpDate(addDays(b.date, -CHANGE_DAYS)))}）までできます。</p>`;
    } else {
      actions = `<p class="center">レッスンの${CHANGE_DAYS}日前を過ぎたため、日時の変更やキャンセルは<a href="${LINE_URL}">公式LINE</a>からご連絡ください。お子さまの体調など、どうぞ無理をなさらずお気軽にどうぞ。</p>`;
    }
  }
  const body =
    (flash ? `<p class="notice" role="status">${esc(flash)}</p>` : '') +
    `<h1>ご予約の確認</h1>` +
    `<div class="box done"><ul>` +
    `<li><strong>${esc(m.name)}</strong></li>` +
    `<li>${esc(jpDate(b.date))} ${esc(b.time_label)}</li>` +
    (m.place ? `<li>${esc(m.place)}</li>` : '') +
    `<li>${esc(personName(b.last_name, b.first_name))} さま${b.child_name ? `／お子さま ${esc(b.child_name)} さん` : ''}</li>${extra}${pay}` +
    `<li>状態：<strong>${esc(statusText(b, today))}</strong></li></ul>` +
    (m.bring && b.status === 'confirmed' ? `<p>${esc(m.bring)}</p>` : '') +
    `</div>${actions}` +
    `<p class="center" style="margin-top:20px"><a href="/my">ほかのご予約も見る</a>　<a href="/">レッスン一覧</a></p>`;
  return myPage('ご予約の確認', body);
}

function rebookSlots(m, events, bookings, b, today) {
  // 自分の予約は数えない（今の枠も空きとして計算し、画面では「今のご予約」と表示する）
  const others = bookings.filter((x) => !(x.id === b.id));
  return slotsFor(m, today, events, others).filter((s) => s.date >= today);
}

async function loadForChange(env, fetcher, b) {
  const m = menuById(b.menu_id);
  const today = todayJst();
  const { events } = await loadEvents(fetcher);
  const { results } = await env.DB
    .prepare("SELECT id, menu_id, date, time_label FROM bookings WHERE status = 'confirmed' AND date >= ?1")
    .bind(today)
    .all();
  const bookings = results.map((r) => ({ id: r.id, menuId: r.menu_id, date: r.date, time: r.time_label }));
  return { m, events, slots: rebookSlots(m, events, bookings, b, today) };
}

function changePage(b, slots, error = '') {
  const m = menuById(b.menu_id);
  const current = `${b.date}|${b.time_label}`;
  const list = slots
    .map((s) => {
      const btns = s.times
        .map((t) => {
          const v = `${s.date}|${t.label}`;
          if (v === current) return `<label class="slot full"><input type="radio" disabled>${esc(t.label)}<small>今のご予約</small></label>`;
          if (t.full) return `<label class="slot full"><input type="radio" disabled>${esc(t.label)}<small>満席</small></label>`;
          return `<label class="slot"><input type="radio" name="slot" value="${esc(v)}" data-label="${esc(`${jpDate(s.date)} ${t.label}`)}" required>${esc(t.label)}</label>`;
        })
        .join('');
      return `<h2>${esc(jpDate(s.date))}</h2><div class="times">${btns}</div>`;
    })
    .join('');
  const body =
    `<a href="/my/b/${esc(b.manage_token)}">‹ ご予約の確認へ戻る</a><h1>日時の変更</h1>` +
    `<p class="lead">${esc(m.name)}<br>今のご予約：${esc(jpDate(b.date))} ${esc(b.time_label)}</p>` +
    (error ? `<p class="error" role="alert">${esc(error)}</p>` : '') +
    (list
      ? `<form method="post"><p class="lead">新しい日時をお選びください。</p>${list}<p id="selected" aria-live="polite"></p><button class="submit">この日時に変更する</button></form>`
      : `<p class="notice">いまご予約いただける、ほかの日時はありません。ご希望の日時があれば、<a href="${LINE_URL}">公式LINE</a>からお気軽にご相談ください。</p>`);
  return myPage('日時の変更', body);
}

// ---- 変更・キャンセルのあとのお仕事（失敗しても変更そのものは完了） ----

async function tellTeacher(env, fetcher, text, subject, origin) {
  const db = env.DB;
  await Promise.all([
    (await svcEnabled(db, 'teacher_line')) ? notifyAdmin(env, fetcher, `${text}\n\n詳しくは管理画面でご確認ください。\n${origin}/admin`).catch(() => false) : false,
    (await svcEnabled(db, 'teacher_mail')) ? sendMail(env, fetcher, { subject, body: `${text}\n\n管理画面：${origin}/admin\n` }).catch(() => false) : false,
  ]);
}

async function tellCustomer(env, fetcher, b, subject, body) {
  if (!b.email || !(await customerMailReady(env))) return false;
  return gasCall(env, fetcher, { action: 'remind', to: b.email, subject, body }).catch(() => false);
}

async function afterChange(env, fetcher, before, origin) {
  const db = env.DB;
  const after = await getBooking(db, before.id);
  const m = menuById(after.menu_id);
  // 振込期限：新しいレッスン日に合わせる（入金前のときだけ）
  if (after.amount > 0 && !after.paid_at) {
    let due = dueDate(todayJst(new Date(after.created_at)), after.date);
    if (due < todayJst()) due = todayJst();
    await db.prepare('UPDATE bookings SET pay_due = ?2 WHERE id = ?1').bind(after.id, due).run();
  }
  // 日付で決まるお知らせ（前日リマインドなど）は、新しい日時で作り直す
  await db
    .prepare("DELETE FROM deliveries WHERE booking_id = ?1 AND template_id IN (SELECT id FROM templates WHERE timing NOT IN ('after_booking'))")
    .bind(after.id)
    .run();
  await db.prepare('UPDATE bookings SET reminded_at = NULL WHERE id = ?1').bind(after.id).run();
  await scheduleBooking(db, after.id).catch(() => false);
  await removeFromCalendar(env, fetcher, after.id).catch(() => false);
  await addBookingToCalendar(env, fetcher, after.id).catch(() => false);
  const line = `${m.name}\n${jpDate(before.date)} ${before.time_label}\n　↓\n${jpDate(after.date)} ${after.time_label}`;
  await tellTeacher(env, fetcher, `【ご予約の変更（お客さまの操作）】\n${line}\n${personName(after.last_name, after.first_name)} さま`, `【MamaLima予約】日時の変更 ${personName(after.last_name, after.first_name)} さま`, origin);
  await tellCustomer(
    env, fetcher, after,
    '【MamaLima】ご予約の日時を変更しました',
    `${personName(after.last_name, after.first_name)} さま\n\nMamaLimaのリサです。\nご予約の日時の変更を承りました。\n\n■ ${line.replace(/\n/g, '\n')}\n\n` +
      `ご予約の確認：${origin}/my/b/${after.manage_token}\n\nお会いできるのを楽しみにしています。\n\nMamaLima`,
  );
}

async function afterCancel(env, fetcher, b, origin) {
  const m = menuById(b.menu_id);
  await scheduleBooking(env.DB, b.id).catch(() => false);
  await removeFromCalendar(env, fetcher, b.id).catch(() => false);
  const line = `${m.name}\n${jpDate(b.date)} ${b.time_label}`;
  await tellTeacher(env, fetcher, `【ご予約のキャンセル（お客さまの操作）】\n${line}\n${personName(b.last_name, b.first_name)} さま`, `【MamaLima予約】キャンセル ${personName(b.last_name, b.first_name)} さま`, origin);
  await tellCustomer(
    env, fetcher, b,
    '【MamaLima】ご予約のキャンセルを承りました',
    `${personName(b.last_name, b.first_name)} さま\n\nMamaLimaのリサです。\n次のご予約のキャンセルを承りました。\n\n■ ${line}\n\n` +
      `ご連絡ありがとうございました。またお子さまとお会いできる日を楽しみにしています。\n\nMamaLima`,
  );
}

const run = (ctx, p) => (ctx && ctx.waitUntil ? ctx.waitUntil(p) : p);

// ---- 入り口 ----

export async function handleMy(request, env, path, fetcher, ctx) {
  const db = env.DB;
  if (!db || !env.ADMIN_PASSWORD) return myPage('ご予約の確認', '<h1>ご予約の確認</h1><p class="notice">ただいま準備中です。</p>', 503);
  const method = request.method;
  if (method === 'POST' && !sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const origin = new URL(request.url).origin;

  if (path === '/my') {
    if (method === 'POST') return requestLogin(request, env, fetcher);
    if (await mySession(env.ADMIN_PASSWORD, request)) return redirect('/my/home');
    return loginForm();
  }
  const lg = path.match(/^\/my\/login\/([^/]+)$/);
  if (lg) return useLogin(request, env, lg[1]);
  if (path === '/my/logout') return redirect('/my', { 'Set-Cookie': myCookie('', 0) });
  if (path === '/my/home') {
    const email = await mySession(env.ADMIN_PASSWORD, request);
    return email ? homePage(env, email) : redirect('/my');
  }

  const hit = path.match(/^\/my\/b\/([0-9a-f]{32})(?:\/(change|cancel))?$/);
  const b = hit && (await findByManage(db, hit[1]));
  if (!b) {
    return myPage('ご予約が見つかりません', `<h1>ご予約が見つかりませんでした</h1><p class="center"><a href="/my">メールアドレスで確認する</a></p>`, 404);
  }
  const action = hit[2];
  const today = todayJst();
  if (!action) return bookingPage(b);

  if (action === 'cancel') {
    if (method !== 'POST') return redirect(`/my/b/${b.manage_token}`);
    if (!canCancel(b, today)) return bookingPage(b, 'このご予約は、このページからはキャンセルできません。公式LINEからご連絡ください。');
    if (!(await cancelBooking(db, b.id, new Date().toISOString()))) return bookingPage(await getBooking(db, b.id));
    await run(ctx, afterCancel(env, fetcher, b, origin));
    return bookingPage(await getBooking(db, b.id), 'キャンセルを承りました。ご連絡ありがとうございました。');
  }

  // 日時の変更
  if (!canChange(b, today)) return bookingPage(b, `レッスンの${CHANGE_DAYS}日前を過ぎたため、このページからは変更できません。公式LINEからご連絡ください。`);
  const { m, events, slots } = await loadForChange(env, fetcher, b);
  if (method !== 'POST') return changePage(b, slots);
  const chosen = String((await request.formData()).get('slot') || '');
  const [date, label] = chosen.split('|');
  const day = slots.find((s) => s.date === date);
  const t = day && day.times.find((x) => x.label === label);
  if (!t || t.full || chosen === `${b.date}|${b.time_label}`) return changePage(b, slots, '選ばれた日時は、ただいま選べません。別の日時をお選びください。');
  let rule = { type: 'teacher' };
  if (m.seated) {
    const ev = events.find((e) => m.calendar(e) && e.date === date);
    rule = { type: 'seats', cap: baseSeats(m, ev || {}) };
  }
  const ok = await changeBookingSlot(db, b.id, { date, time: label, start: t.start, end: t.end }, rule, new Date().toISOString());
  if (!ok) return changePage(b, (await loadForChange(env, fetcher, b)).slots, '選ばれた日時は、ほかの方のご予約が入りました。別の日時をお選びください。');
  await run(ctx, afterChange(env, fetcher, b, origin));
  return bookingPage(await getBooking(db, b.id), `${jpDate(date)} ${label} に変更しました。確認のメールもお送りします。`);
}

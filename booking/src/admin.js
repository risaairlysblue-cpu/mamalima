// 管理画面（/admin）
// ・ログイン（パスワードは Cloudflare の Secrets「ADMIN_PASSWORD」）
// ・予約受付の開始／停止
// ・予約の一覧（今後の予約・過去の予約）とキャンセル

import { menuById, todayJst } from './menus.js';
import { isAccepting, setSetting, listBookings, cancelBooking, recentFailures, recordFailure } from './db.js';
import { passwordOk, makeSession, sessionOk, readCookie, sessionCookie, ipHash, COOKIE } from './auth.js';
import { esc, jpDate, page, sameOrigin } from './ui.js';
import { lineReady, linkStatus, issueLinkCode, unlink, notifyAdmin } from './line.js';
import { mailReady, mailMisconfigured, mailProblem, sendMailDetailed } from './mail.js';
import { followupReady, lastKnownGasVersion, removeFromCalendar, reminderContent, tomorrowJst } from './followup.js';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store', ...headers } });

function loginPage(message = '', status = 200) {
  return page(
    '管理画面ログイン | MamaLima',
    `<h1>管理画面</h1>${message ? `<p class="error" role="alert">${esc(message)}</p>` : ''}` +
      `<form method="post" action="/admin/login" class="box"><label for="pw">パスワード</label>` +
      `<input id="pw" name="password" type="password" autocomplete="current-password" required>` +
      `<button class="btn">ログイン</button></form>`,
    { status },
  );
}

// 日本時間の日時表示
const jpTime = (iso) => {
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

function bookingCard(b) {
  const m = menuById(b.menu_id);
  const answers = Object.entries(JSON.parse(b.answers || '{}'))
    .map(([k, v]) => {
      const q = ((m && m.extraQuestions) || []).find((x) => x.id === k);
      return `<dt>${esc(q ? q.label : k)}</dt><dd>${esc(v)}</dd>`;
    })
    .join('');
  const cancelled = b.status === 'cancelled';
  return (
    `<div class="card${cancelled ? ' cancelled' : ''}"><div class="head"><span>${esc(b.time_label)}　${esc(m ? m.name : b.menu_id)}</span>` +
    (cancelled ? '<span class="tag">キャンセル済み</span>' : '') +
    `</div><dl>` +
    `<dt>お名前</dt><dd>${esc(b.last_name)} ${esc(b.first_name)} さま</dd>` +
    `<dt>お子さま</dt><dd>${esc(b.child_name)}（${esc(b.child_age)}）</dd>` +
    `<dt>ご利用</dt><dd>${b.first_time === 'yes' ? '初めて' : '2回目以降'}</dd>` +
    `<dt>電話番号</dt><dd><a href="tel:${esc(b.tel)}">${esc(b.tel)}</a></dd>` +
    `<dt>メール</dt><dd><a href="mailto:${esc(b.email)}">${esc(b.email)}</a></dd>` +
    answers +
    (b.memo ? `<dt>気になること</dt><dd>${esc(b.memo)}</dd>` : '') +
    `<dt>申込日時</dt><dd>${esc(jpTime(b.created_at))}</dd>` +
    (cancelled && b.cancelled_at ? `<dt>キャンセル</dt><dd>${esc(jpTime(b.cancelled_at))}</dd>` : '') +
    `</dl>` +
    (cancelled
      ? ''
      : `<form method="post" action="/admin/cancel" data-confirm="${esc(`${jpDate(b.date)} ${b.time_label} ${b.last_name}さまのご予約をキャンセルにしますか？\nキャンセルにすると、この枠はまた予約できるようになります。`)}"><input type="hidden" name="id" value="${esc(b.id)}"><p class="center" style="margin:10px 0 0"><button class="small-btn">キャンセルにする</button></p></form>`) +
    `</div>`
  );
}

async function lineBox(env) {
  if (!lineReady(env)) {
    return '<div class="card"><strong>LINE通知：未設定</strong><p style="margin:6px 0 0;font-size:13px">Cloudflare に LINE のチャネルシークレットとアクセストークンを登録すると使えます。</p></div>';
  }
  const st = await linkStatus(env.DB);
  const codeHtml = st.code
    ? `<p class="notice" style="margin:10px 0 0">通知用のLINEアカウントに「<strong>登録 ${esc(st.code)}</strong>」と送ってください（30分有効）。送ったあと、このページを開き直すと「登録済み」になります。</p>`
    : '';
  const btn = (action, label, confirmText) =>
    `<form method="post" action="/admin/line/${action}"${confirmText ? ` data-confirm="${esc(confirmText)}"` : ''}><button class="small-btn">${label}</button></form>`;
  return (
    `<div class="card"><div class="row"><span>LINE通知：<strong>${st.linked ? '登録済み' : '通知先が未登録'}</strong></span>` +
    `<div class="row">${st.linked ? btn('test', 'テスト通知を送る') + btn('unlink', '通知を解除', 'LINE通知を解除しますか？') : btn('code', '登録コードを発行')}</div></div>${codeHtml}</div>`
  );
}

async function followBox(env) {
  if (!mailReady(env)) return '';
  const v = await lastKnownGasVersion(env.DB);
  const status = v >= 2 ? '動いています' : v === 1 ? 'Apps Script の更新が必要です' : 'まだ確認していません';
  const note =
    v >= 2
      ? '毎日18時に、翌日ご予約の方へリマインドメールを送ります。予約は Google カレンダーにも登録されます。'
      : 'Apps Script を新しいコード（バージョン2）に更新すると使えるようになります。更新したら「確認する」を押してください。';
  return (
    `<div class="card"><div class="row"><span>前日リマインド・カレンダー登録：<strong>${status}</strong></span>` +
    `<div class="row"><form method="post" action="/admin/gas/check"><button class="small-btn">確認する</button></form>` +
    `<form method="post" action="/admin/remind/sample"><button class="small-btn">リマインドの見本を受け取る</button></form></div></div>` +
    `<p style="margin:6px 0 0;font-size:13px">${note}</p></div>`
  );
}

function mailBox(env) {
  if (mailMisconfigured(env)) {
    return `<div class="card"><strong>メール通知：登録の形式が違うようです</strong><p style="margin:6px 0 0;font-size:13px">${esc(mailProblem(env))}</p></div>`;
  }
  if (!mailReady(env)) {
    return '<div class="card"><strong>メール通知：未設定</strong><p style="margin:6px 0 0;font-size:13px">Google Apps Script の設定（NOTIFY_MAIL_URL）を登録すると、Gmail にも届きます。</p></div>';
  }
  return '<div class="card"><div class="row"><span>メール通知：<strong>設定済み</strong></span><form method="post" action="/admin/mail/test"><button class="small-btn">テストメールを送る</button></form></div></div>';
}

async function dashboard(env, view, flash) {
  const db = env.DB;
  const today = todayJst();
  const accepting = await isAccepting(db);
  const past = view === 'past';
  const from = past ? new Date(Date.parse(today) - 90 * 86400000).toISOString().slice(0, 10) : today;
  const to = past ? new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10) : '9999-12-31';
  const rows = await listBookings(db, from, to);
  if (past) rows.reverse();
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  const list = [...byDate.entries()]
    .map(([d, items]) => {
      const n = items.filter((x) => x.status === 'confirmed').length;
      return `<h2>${esc(jpDate(d))}<span class="left">${n}件</span></h2>${items.map(bookingCard).join('')}`;
    })
    .join('');
  const body =
    (flash ? `<p class="notice" role="status">${esc(flash)}</p>` : '') +
    `<h1>管理画面</h1>` +
    `<div class="card"><div class="row"><span>予約受付：<strong>${accepting ? '受付中' : '停止中'}</strong></span>` +
    `<form method="post" action="/admin/accepting" data-confirm="${accepting ? '予約受付を停止しますか？\n予約ページから申し込めなくなります。' : '予約受付を開始しますか？\n予約ページから申し込めるようになります。'}">` +
    `<input type="hidden" name="value" value="${accepting ? 'off' : 'on'}"><button class="small-btn">${accepting ? '受付を停止する' : '受付を開始する'}</button></form></div>` +
    `<p style="margin:8px 0 0;font-size:13px">日程は、ホームページのカレンダーから自動で表示されます。</p></div>` +
    (await lineBox(env)) +
    mailBox(env) +
    (await followBox(env)) +
    `<div class="row" style="margin-top:14px"><span>${past ? '過去90日の予約' : '今日以降の予約'}</span>` +
    `<a href="/admin${past ? '' : '?view=past'}">${past ? '今日以降の予約を見る' : '過去の予約を見る'}</a></div>` +
    (list || `<p class="center" style="margin:30px 0">${past ? '過去90日の予約はありません。' : 'まだ予約はありません。'}</p>`) +
    `<div class="row" style="margin-top:30px"><a href="/" target="_blank" rel="noopener">予約ページを見る</a>` +
    `<form method="post" action="/admin/logout"><button class="small-btn">ログアウト</button></form></div>`;
  return page('管理画面 | MamaLima', body, { wide: true });
}

const FLASH = {
  gasok: '前日リマインドとカレンダー登録が使えるようになりました。',
  gasold: 'Apps Script がまだ新しいコード（バージョン2）になっていないようです。「デプロイを管理」→ 鉛筆 →「新バージョン」でデプロイしたか確認してください。',
  samplesent: 'リマインドメールの見本を、MamaLima の Gmail に送りました。',
  mailfail_key: 'テストメールを送れませんでした（合言葉が一致しません）。Apps Script に最新のコードを貼り付けて保存し、「新しいデプロイ」で出たURLを NOTIFY_MAIL_URL に登録しているか確認してください。',
  mailfail_html: 'テストメールを送れませんでした（Apps Script がログイン画面かエラー画面を返しました）。デプロイの「アクセスできるユーザー」が「全員」になっているか、デプロイ時の許可が済んでいるか確認してください。',
  mailfail_notfound: 'テストメールを送れませんでした（URLが見つかりません）。デプロイを削除・アーカイブしていないか、NOTIFY_MAIL_URL が最新のURLか確認してください。',
  mailfail_http: 'テストメールを送れませんでした（Apps Script からエラーが返りました）。しばらくしてから、もう一度お試しください。',
  mailfail_script: 'テストメールを送れませんでした（Apps Script の中でエラーが起きました）。Apps Script の「実行数」でエラーの内容を確認してください。',
  mailfail_network: 'テストメールを送れませんでした（Apps Script から返事がありませんでした）。しばらくしてから、もう一度お試しください。',
  mailfail_config: 'メール通知の設定が完了していません。',
  mailsent: 'テストメールを送りました。Gmailに届いたか確認してください（迷惑メールフォルダもご確認ください）。', mailfail: 'テストメールを送れませんでした。Apps Script の設定を確認してください。', linesent: 'テスト通知を送りました。LINEに届いたか確認してください。', linefail: 'テスト通知を送れませんでした。LINEの設定（トークン・通知先）を確認してください。', unlinked: 'LINE通知を解除しました。', code: '登録コードを発行しました。', on: '予約受付を開始しました。', off: '予約受付を停止しました。', cancelled: 'キャンセルにしました。', notfound: 'その予約は見つからないか、すでにキャンセル済みです。' };

export async function handleAdmin(request, env, path, fetcher) {
  const secret = env.ADMIN_PASSWORD;
  const db = env.DB;
  if (!secret || !db) {
    return page('管理画面 | MamaLima', '<h1>管理画面</h1><p class="notice">管理画面の設定（パスワードまたはデータベース）がまだ完了していません。</p>', { status: 503 });
  }
  const url = new URL(request.url);
  const loggedIn = await sessionOk(secret, readCookie(request, COOKIE));

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (path !== '/admin') return redirect('/admin');
    if (!loggedIn) return loginPage();
    return dashboard(env, url.searchParams.get('view'), FLASH[url.searchParams.get('done')]);
  }
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });

  if (path === '/admin/login') {
    const now = Date.now();
    const who = await ipHash(secret, request.headers.get('CF-Connecting-IP'));
    if ((await recentFailures(db, who, now - LOCK_MINUTES * 60000)) >= MAX_FAILURES) {
      return loginPage(`パスワードを${MAX_FAILURES}回まちがえたため、${LOCK_MINUTES}分ほど時間をおいてからお試しください。`, 429);
    }
    const form = await request.formData();
    if (await passwordOk(secret, String(form.get('password') || ''))) {
      return redirect('/admin', { 'Set-Cookie': sessionCookie(await makeSession(secret, now)) });
    }
    await recordFailure(db, who, now);
    return loginPage('パスワードが違います。', 401);
  }

  if (!loggedIn) return redirect('/admin');

  if (path === '/admin/logout') return redirect('/admin', { 'Set-Cookie': sessionCookie('', 0) });

  const form = await request.formData();
  if (path === '/admin/accepting') {
    const on = form.get('value') === 'on';
    await setSetting(db, 'accepting', on ? '1' : '0');
    return redirect(`/admin?done=${on ? 'on' : 'off'}`);
  }
  if (path === '/admin/line/code') {
    await issueLinkCode(db);
    return redirect('/admin?done=code');
  }
  if (path === '/admin/line/test') {
    const ok = await notifyAdmin(env, fetcher, '【テスト】MamaLima 予約通知のテストです。新しい予約が入ると、このようにお知らせします。');
    return redirect(`/admin?done=${ok ? 'linesent' : 'linefail'}`);
  }
  if (path === '/admin/mail/test') {
    const r = await sendMailDetailed(env, fetcher, { subject: '【テスト】MamaLima 予約通知', body: 'MamaLima 予約通知のテストメールです。\n新しい予約が入ると、このようにお知らせします。' });
    return redirect(`/admin?done=${r.ok ? 'mailsent' : 'mailfail_' + r.reason}`);
  }
  if (path === '/admin/line/unlink') {
    await unlink(db);
    return redirect('/admin?done=unlinked');
  }
  if (path === '/admin/cancel') {
    const id = Number(form.get('id'));
    const ok = Number.isInteger(id) && (await cancelBooking(db, id, new Date().toISOString()));
    if (ok) await removeFromCalendar(env, fetcher, id).catch(() => false);
    return redirect(`/admin?done=${ok ? 'cancelled' : 'notfound'}`);
  }
  if (path === '/admin/gas/check') {
    const ok = await followupReady(env, fetcher);
    return redirect(`/admin?done=${ok ? 'gasok' : 'gasold'}`);
  }
  if (path === '/admin/remind/sample') {
    const sample = reminderContent(menuById('personal'), {
      date: tomorrowJst(), time_label: '10:00〜11:30', last_name: '（お客さまの姓）', first_name: '（名）', email: '', answers: '{}',
    });
    const r = await sendMailDetailed(env, fetcher, { subject: `【見本】${sample.subject}`, body: `※ お客さまに届くリマインドメールの見本です（実際の予約ではありません）。\n\n${'-'.repeat(30)}\n${sample.body}` });
    return redirect(`/admin?done=${r.ok ? 'samplesent' : 'mailfail_' + r.reason}`);
  }
  return redirect('/admin');
}

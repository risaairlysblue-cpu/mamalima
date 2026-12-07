// 管理画面（/admin）
// ・ログイン（パスワードは Cloudflare の Secrets「ADMIN_PASSWORD」）
// ・予約受付の開始／停止
// ・予約の一覧（今後の予約・過去の予約）とキャンセル

import { menuById, todayJst } from './menus.js';
import { getSetting, isAccepting, setSetting, listBookings, cancelBooking, recentFailures, recordFailure } from './db.js';
import { passwordOk, makeSession, sessionOk, readCookie, sessionCookie, ipHash, COOKIE } from './auth.js';
import { esc, jpDate, page, sameOrigin } from './ui.js';
import { lineReady, linkStatus, issueLinkCode, unlink, notifyAdmin } from './line.js';
import { mailReady, mailMisconfigured, mailProblem, sendMailDetailed } from './mail.js';
import { followupReady, lastKnownGasVersion, removeFromCalendar, reminderContent, tomorrowJst } from './followup.js';
import { prolineReady, prolineMisconfigured, prolineField, recentLogs, sendProlineText, UID_RE } from './proline.js';
import { yen, getBankInfo, paymentGuideMail, nudgeMail, resendGuide, sendNudge, setPaid, nudgeAuto, dueDate } from './payment.js';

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

const mmdd = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

// お振込みの状況
function payInfo(b) {
  if (!(b.amount > 0)) return '';
  let state;
  if (b.paid_at) state = `<strong>入金済み</strong>（${esc(jpTime(b.paid_at))}）`;
  else {
    const late = b.pay_due && b.pay_due < todayJst();
    state = `<strong${late ? ' style="color:#b3261e"' : ''}>未入金</strong>（期限 ${esc(b.pay_due ? mmdd(b.pay_due) : '—')}${late ? '・期限を過ぎています' : ''}）`;
  }
  const mails = [b.pay_mail_at ? `振込先のお知らせ ${esc(jpTime(b.pay_mail_at))}` : '振込先のお知らせ：未送信', b.nudged_at ? `入金のお願い ${esc(jpTime(b.nudged_at))}` : '']
    .filter(Boolean)
    .join('／');
  return `<dt>お振込み</dt><dd>${esc(yen(b.amount))}　${state}<br><small>${mails}</small></dd>`;
}

function payButtons(b) {
  if (!(b.amount > 0)) return '';
  const who = `${b.last_name}さま`;
  const f = (action, label, confirmText, extra = '') =>
    `<form method="post" action="/admin/${action}" data-confirm="${esc(confirmText)}"><input type="hidden" name="id" value="${esc(b.id)}">${extra}<button class="small-btn">${label}</button></form>`;
  const btns = b.paid_at
    ? [f('paid', '入金済みを取り消す', `${who}の「入金済み」を取り消しますか？`, '<input type="hidden" name="value" value="off">')]
    : [
        f('paid', '入金済みにする', `${who}（${yen(b.amount)}）を入金済みにしますか？`, '<input type="hidden" name="value" value="on">'),
        f('nudge', '入金のお願いを送る', `${who}に「入金のお願い」のメールを送りますか？`),
        b.pay_mail_at ? '' : f('payguide', '振込先のお知らせを送る', `${who}に振込先のお知らせメールを送りますか？`),
      ];
  return `<div class="row" style="margin-top:10px;justify-content:center;gap:8px;flex-wrap:wrap">${btns.join('')}</div>`;
}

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
    payInfo(b) +
    `<dt>申込日時</dt><dd>${esc(jpTime(b.created_at))}</dd>` +
    (cancelled && b.cancelled_at ? `<dt>キャンセル</dt><dd>${esc(jpTime(b.cancelled_at))}</dd>` : '') +
    `</dl>` +
    (cancelled ? '' : payButtons(b)) +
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

const REASONS = {
  config: 'フォームのURL（PROLINE_FORM_URL）が登録されていないか、形式が違います',
  uid: 'ユーザーIDの形式が違います',
  network: 'プロラインから返事がありませんでした',
  empty: '本文が空です',
};

async function prolineBox(env) {
  const db = env.DB;
  const field = await prolineField(db);
  const testUid = (await getSetting(db, 'proline_test_uid', '')) || '';
  const logs = await recentLogs(db, 'proline', 5);
  const status = prolineReady(env) ? '設定済み' : prolineMisconfigured(env) ? 'URLの形式が違うようです' : '未設定';
  const logHtml = logs.length
    ? `<ul style="margin:8px 0 0;padding-left:18px;font-size:13px">${logs
        .map((l) => `<li>${esc(jpTime(l.at))}　${l.ok ? '成功' : '失敗'}${l.action === 'test' ? '（テスト）' : ''}${l.ok ? '' : `：${esc(REASONS[l.detail] || l.detail)}`}</li>`)
        .join('')}</ul>`
    : '<p style="margin:8px 0 0;font-size:13px">まだ送信の記録はありません。</p>';
  return (
    `<div class="card"><div class="row"><span>お客さま用LINE（プロライン経由）：<strong>${status}</strong></span></div>` +
    `<p style="margin:6px 0 0;font-size:13px">プロラインの「予約システム連携（送信用）」フォームを通して、お客さまのLINEにお知らせを送ります。1通ごとにLINE公式アカウントの月の配信数を使います。</p>` +
    `<form method="post" action="/admin/proline/test" style="margin-top:10px" data-confirm="このユーザーIDの方に、テストメッセージを1通送りますか？">` +
    `<label for="puid" style="font-size:13px">テスト送信先のユーザーID（プロラインの友だち情報に表示される英数字）</label>` +
    `<input id="puid" name="uid" maxlength="32" value="${esc(testUid)}" autocomplete="off">` +
    `<p class="center" style="margin:8px 0 0"><button class="small-btn">テスト送信する</button></p></form>` +
    `<form method="post" action="/admin/proline/field" style="margin-top:10px"><label for="pfield" style="font-size:13px">本文のフィールド名（例：form7-1）</label>` +
    `<input id="pfield" name="field" maxlength="20" value="${esc(field)}"><p class="center" style="margin:8px 0 0"><button class="small-btn">保存する</button></p></form>` +
    `<p style="margin:10px 0 0;font-size:13px"><strong>最近の送信</strong></p>${logHtml}</div>`
  );
}

async function payBox(env) {
  const db = env.DB;
  const bank = await getBankInfo(db);
  const auto = await nudgeAuto(db);
  const ready = (await lastKnownGasVersion(db)) >= 2;
  const f = (action, label, extra = '', confirmText = '') =>
    `<form method="post" action="/admin/${action}"${confirmText ? ` data-confirm="${esc(confirmText)}"` : ''}>${extra}<button class="small-btn">${label}</button></form>`;
  return (
    `<div class="card"><div class="row"><span>銀行振込のご案内：<strong>${bank ? (ready ? '動いています' : 'Apps Script の確認が必要です') : '振込先が未登録です'}</strong></span></div>` +
    `<p style="margin:6px 0 0;font-size:13px">マンツーマン・マッサージのみ・3ヶ月継続サポートのご予約が入ると、お客さまに振込先と期限（お申し込みから${5}日以内・レッスン前日まで）をメールでお知らせします。振込先はホームページには表示されません。</p>` +
    `<form method="post" action="/admin/bank" style="margin-top:10px"><label for="bank" style="font-size:13px">振込先（銀行名・支店名・種類・口座番号・口座名義）</label>` +
    `<textarea id="bank" name="bank" rows="4" maxlength="400" placeholder="例：〇〇銀行 〇〇支店\n普通 1234567\nママリマ リサ">${esc(bank)}</textarea>` +
    `<p class="center" style="margin:8px 0 0"><button class="small-btn">振込先を保存する</button></p></form>` +
    `<div class="row" style="margin-top:12px"><span>入金のお願い（期限の前日18時に自動送信）：<strong>${auto ? 'オン' : 'オフ'}</strong></span>` +
    f('nudge-auto', auto ? 'オフにする' : 'オンにする', `<input type="hidden" name="value" value="${auto ? 'off' : 'on'}">`, auto ? '入金のお願いの自動送信をオフにしますか？' : '入金のお願いの自動送信をオンにしますか？\n期限が明日で「入金済み」になっていない方に、毎日18時にお送りします。') +
    `</div>` +
    `<div class="row" style="margin-top:10px;justify-content:flex-end;gap:8px;flex-wrap:wrap">` +
    f('pay/sample', '振込案内の見本を受け取る', '<input type="hidden" name="kind" value="guide">') +
    f('pay/sample', '入金のお願いの見本を受け取る', '<input type="hidden" name="kind" value="nudge">') +
    `</div></div>`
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
    (await payBox(env)) +
    (await prolineBox(env)) +
    `<div class="row" style="margin-top:14px"><span>${past ? '過去90日の予約' : '今日以降の予約'}</span>` +
    `<a href="/admin${past ? '' : '?view=past'}">${past ? '今日以降の予約を見る' : '過去の予約を見る'}</a></div>` +
    (list || `<p class="center" style="margin:30px 0">${past ? '過去90日の予約はありません。' : 'まだ予約はありません。'}</p>`) +
    `<div class="row" style="margin-top:30px"><a href="/" target="_blank" rel="noopener">予約ページを見る</a>` +
    `<form method="post" action="/admin/logout"><button class="small-btn">ログアウト</button></form></div>`;
  return page('管理画面 | MamaLima', body, { wide: true });
}

const FLASH = {
  pl_ok: 'プロライン経由でテストメッセージを送りました。LINEに届いたか確認してください。',
  pl_fail: 'テストメッセージを送れませんでした。下の「最近の送信」に理由が出ています。',
  pl_uid: 'ユーザーIDの形式が違います（英数字のみ）。',
  pl_field: '本文のフィールド名を保存しました。',
  pl_field_bad: 'フィールド名の形式が違います（例：form7-1）。',
  banksaved: '振込先を保存しました。「振込案内の見本を受け取る」で、お客さまに届く文面を確認できます。',
  nobank: '振込先がまだ登録されていません。「銀行振込のご案内」の欄で振込先を保存してください。',
  nudgeon: '入金のお願いの自動送信をオンにしました。',
  nudgeoff: '入金のお願いの自動送信をオフにしました。',
  paid: '入金済みにしました。',
  unpaid: '「入金済み」を取り消しました。',
  nudgesent: '入金のお願いのメールを送りました。',
  guidesent: '振込先のお知らせメールを送りました。',
  gasok: '前日リマインドとカレンダー登録が使えるようになりました。',
  gasold: 'Apps Script がまだ新しいコード（バージョン2）になっていないようです。「デプロイを管理」→ 鉛筆 →「新バージョン」でデプロイしたか確認してください。',
  samplesent: '見本のメールを、MamaLima の Gmail に送りました。',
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
  if (path === '/admin/bank') {
    const bank = String(form.get('bank') || '').replace(/\r\n?/g, '\n').trim().slice(0, 400);
    await setSetting(db, 'bank_info', bank);
    return redirect('/admin?done=banksaved');
  }
  if (path === '/admin/nudge-auto') {
    const on = form.get('value') === 'on';
    await setSetting(db, 'nudge_auto', on ? '1' : '0');
    return redirect(`/admin?done=${on ? 'nudgeon' : 'nudgeoff'}`);
  }
  if (path === '/admin/paid') {
    const id = Number(form.get('id'));
    const ok = Number.isInteger(id) && (await setPaid(db, id, form.get('value') === 'on'));
    return redirect(`/admin?done=${ok ? (form.get('value') === 'on' ? 'paid' : 'unpaid') : 'notfound'}`);
  }
  if (path === '/admin/nudge' || path === '/admin/payguide') {
    const id = Number(form.get('id'));
    if (!Number.isInteger(id)) return redirect('/admin?done=notfound');
    const r = path === '/admin/nudge' ? await sendNudge(env, fetcher, id) : await resendGuide(env, fetcher, id);
    if (r.ok) return redirect(`/admin?done=${path === '/admin/nudge' ? 'nudgesent' : 'guidesent'}`);
    return redirect(`/admin?done=${r.reason === 'nobank' ? 'nobank' : r.reason === 'notfound' ? 'notfound' : 'mailfail_' + r.reason}`);
  }
  if (path === '/admin/pay/sample') {
    const bank = await getBankInfo(db);
    if (!bank) return redirect('/admin?done=nobank');
    const today = todayJst();
    const date = tomorrowJst(new Date(Date.now() + 6 * 86400000));
    const row = {
      date, time_label: '10:00〜11:30', last_name: '（お客さまの姓）', first_name: '（名）', email: '', answers: '{}',
      amount: 12000, pay_due: dueDate(today, date),
    };
    const build = form.get('kind') === 'nudge' ? nudgeMail : paymentGuideMail;
    const sample = build(menuById('personal'), row, bank);
    const r = await sendMailDetailed(env, fetcher, { subject: `【見本】${sample.subject}`, body: `※ お客さまに届くメールの見本です（実際の予約ではありません）。\n\n${'-'.repeat(30)}\n${sample.body}` });
    return redirect(`/admin?done=${r.ok ? 'samplesent' : 'mailfail_' + r.reason}`);
  }
  if (path === '/admin/proline/test') {
    const uid = String(form.get('uid') || '').trim();
    if (!UID_RE.test(uid)) return redirect('/admin?done=pl_uid');
    await setSetting(db, 'proline_test_uid', uid);
    const r = await sendProlineText(env, fetcher, uid, '【テスト】MamaLima 予約システムからのテスト送信です。\nこのメッセージが届いていれば、予約のお知らせをLINEでお送りできます。', 'test');
    return redirect(`/admin?done=${r.ok ? 'pl_ok' : 'pl_fail'}`);
  }
  if (path === '/admin/proline/field') {
    const field = String(form.get('field') || '').trim();
    if (!/^form\d+-\d+$/.test(field)) return redirect('/admin?done=pl_field_bad');
    await setSetting(db, 'proline_field', field);
    return redirect('/admin?done=pl_field');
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

// 管理画面（/admin）
// ・ログイン（パスワードは Cloudflare の Secrets「ADMIN_PASSWORD」）
// ・メニュー：予約一覧／顧客／売上／日程／配信予約／テンプレート／外部連携／基本設定

import { menus, menuById, todayJst } from './menus.js';
import { getSetting, isAccepting, setSetting, listBookings, cancelBooking, recentFailures, recordFailure } from './db.js';
import { passwordOk, makeSession, sessionOk, readCookie, sessionCookie, ipHash, COOKIE } from './auth.js';
import { esc, jpDate, page, sameOrigin, personName } from './ui.js';
import { lineReady, linkStatus, issueLinkCode, unlink, notifyAdmin } from './line.js';
import { mailReady, mailMisconfigured, mailProblem, sendMailDetailed } from './mail.js';
import { followupReady, lastKnownGasVersion, removeFromCalendar, syncCalendar, calendarPending } from './followup.js';
import { prolineReady, prolineMisconfigured, prolineField, recentLogs, sendProlineText, UID_RE } from './proline.js';
import { yen, getBankInfo, setPaid } from './payment.js';
import { TIMINGS, CHANNELS, CONDS, PLACEHOLDERS, timingText, render, placeholderValues, sampleBooking } from './templates.js';
import {
  svcEnabled, lineMonthlyCap, lineSentThisMonth, listTemplates, getTemplate, ensureTemplates,
  rescheduleTemplate, scheduleBooking, sendNow, sendTemplateFor, stopDelivery, listDeliveries,
} from './deliveries.js';
import { salesPage, salesCsv } from './sales.js';
import { customersPage, customerPage, saveNote } from './customers.js';
import { KINDS, ghReady, ghBranch, fetchPublished, workingCopy, getDraft, saveDraft, discardDraft, diffEvents, bookingConflicts, publish, readEventForm, insertSorted } from './schedule.js';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store', ...headers } });
const go = (to, done) => redirect(`${to}${to.includes('?') ? '&' : '?'}done=${encodeURIComponent(done)}`);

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

const btnForm = (action, label, { confirm = '', hidden = {}, cls = 'small-btn' } = {}) =>
  `<form method="post" action="${esc(action)}"${confirm ? ` data-confirm="${esc(confirm)}"` : ''}>` +
  Object.entries(hidden)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('') +
  `<button class="${cls}">${label}</button></form>`;

// ---- 共通の枠 ----

const NAV = [
  ['/admin', '予約一覧'],
  ['/admin/customers', '顧客'],
  ['/admin/sales', '売上'],
  ['/admin/schedule', '日程'],
  ['/admin/deliveries', '配信予約'],
  ['/admin/templates', 'テンプレート'],
  ['/admin/integrations', '外部連携'],
  ['/admin/settings', '基本設定'],
];

function shell(current, title, inner, flash) {
  const nav = `<nav class="nav">${NAV.map(([href, label]) => `<a href="${href}"${href === current ? ' class="on" aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const body =
    nav +
    (flash ? `<p class="notice" role="status">${esc(flash)}</p>` : '') +
    `<h1>${esc(title)}</h1>${inner}` +
    `<div class="row" style="margin-top:30px"><a href="/" target="_blank" rel="noopener">予約ページを見る</a>` +
    `<form method="post" action="/admin/logout"><button class="small-btn">ログアウト</button></form></div>`;
  return page(`${title} | MamaLima 管理画面`, body, { wide: true });
}

// ---- 予約一覧 ----

const LINE_STATE = (b) => (b.line_uid ? 'LINE連携済み' : b.line_pending ? 'LINE確認待ち' : '');

const DSTATUS = { scheduled: '送信予定', sending: '送信中', sent: '送信済み', failed: '失敗', skipped: '送らず', cancelled: '取りやめ' };

function payInfo(b) {
  if (!(b.amount > 0)) return '';
  let state;
  if (b.paid_at) state = `<strong>入金済み</strong>（${esc(jpTime(b.paid_at))}）`;
  else {
    const late = b.pay_due && b.pay_due < todayJst();
    state = `<strong${late ? ' style="color:#b3261e"' : ''}>未入金</strong>（期限 ${esc(b.pay_due ? mmdd(b.pay_due) : '—')}${late ? '・期限を過ぎています' : ''}）`;
  }
  return `<dt>お振込み</dt><dd>${esc(yen(b.amount))}　${state}</dd>`;
}

function payButtons(b) {
  if (!(b.amount > 0)) return '';
  const who = `${b.last_name}さま`;
  const id = { id: b.id };
  const btns = b.paid_at
    ? [btnForm('/admin/paid', '入金済みを取り消す', { confirm: `${who}の「入金済み」を取り消しますか？`, hidden: { ...id, value: 'off' } })]
    : [
        btnForm('/admin/paid', '入金済みにする', { confirm: `${who}（${yen(b.amount)}）を入金済みにしますか？`, hidden: { ...id, value: 'on' } }),
        btnForm('/admin/send-template', '入金のお願いを送る', { confirm: `${who}に「入金のお願い」を今すぐ送りますか？`, hidden: { ...id, key: 'pay_nudge' } }),
        btnForm('/admin/send-template', b.pay_mail_at ? '振込のご案内をもう一度送る' : '振込のご案内を送る', {
          confirm: `${who}に「振込のご案内」を今すぐ送りますか？`,
          hidden: { ...id, key: 'pay_guide' },
        }),
      ];
  return `<div class="row" style="margin-top:10px;justify-content:center;gap:8px">${btns.join('')}</div>`;
}

function deliveryLines(list) {
  if (!list || !list.length) return '';
  return (
    `<dt>お知らせ</dt><dd class="small">` +
    list
      .map((d) => {
        const when = d.status === 'sent' && d.sent_at ? d.sent_at : d.send_at;
        const via = { line: '（LINE）', mail: '（メール）', 'mail+line': '（メール・LINE）' }[d.channel] || '';
        return `${esc(d.template_name)}：${esc(DSTATUS[d.status] || d.status)}${via} ${esc(jpTime(when))}`;
      })
      .join('<br>') +
    `</dd>`
  );
}

function bookingCard(b, dl) {
  const m = menuById(b.menu_id);
  let answers = {};
  try {
    answers = JSON.parse(b.answers || '{}');
  } catch (e) {}
  const answerHtml = Object.entries(answers)
    .map(([k, v]) => {
      const q = ((m && m.extraQuestions) || []).find((x) => x.id === k);
      return `<dt>${esc(q ? q.label : k)}</dt><dd>${esc(v)}</dd>`;
    })
    .join('');
  const cancelled = b.status === 'cancelled';
  const line = LINE_STATE(b);
  return (
    `<div class="card${cancelled ? ' cancelled' : ''}"><div class="head"><span>${esc(b.time_label)}　${esc(m ? m.name : b.menu_id)}</span>` +
    `<span>${line ? `<span class="tag">${line}</span> ` : ''}${cancelled ? '<span class="tag">キャンセル済み</span>' : ''}</span>` +
    `</div><dl>` +
    `<dt>お名前</dt><dd>${esc(personName(b.last_name, b.first_name))} さま</dd>` +
    (b.child_name ? `<dt>お子さま</dt><dd>${esc(b.child_name)}（${esc(b.child_age)}）</dd>` : '') +
    `<dt>ご利用</dt><dd>${b.first_time === 'yes' ? '初めて' : '2回目以降'}</dd>` +
    (b.tel ? `<dt>電話番号</dt><dd><a href="tel:${esc(b.tel)}">${esc(b.tel)}</a></dd>` : '') +
    `<dt>メール</dt><dd><a href="mailto:${esc(b.email)}">${esc(b.email)}</a></dd>` +
    answerHtml +
    (b.memo ? `<dt>気になること</dt><dd>${esc(b.memo)}</dd>` : '') +
    payInfo(b) +
    deliveryLines(dl) +
    `<dt>申込日時</dt><dd>${esc(jpTime(b.created_at))}${b.changed_at ? `（${esc(jpTime(b.changed_at))} にお客さまが日時を変更）` : ''}</dd>` +
    (b.customer_id ? `<dt>お客さま</dt><dd><a href="/admin/customers/${b.customer_id}">これまでのご予約・メモ ›</a></dd>` : '') +
    (cancelled && b.cancelled_at ? `<dt>キャンセル</dt><dd>${esc(jpTime(b.cancelled_at))}</dd>` : '') +
    `</dl>` +
    (cancelled ? '' : payButtons(b)) +
    (cancelled
      ? ''
      : `<p class="center" style="margin:10px 0 0">${btnForm('/admin/cancel', 'キャンセルにする', {
          confirm: `${jpDate(b.date)} ${b.time_label} ${b.last_name}さまのご予約をキャンセルにしますか？\nキャンセルにすると、この枠はまた予約できるようになり、送る予定のお知らせも止まります。`,
          hidden: { id: b.id },
        })}</p>`) +
    `</div>`
  );
}

async function deliveriesByBooking(db, from, to) {
  const { results } = await db
    .prepare(
      `SELECT d.booking_id, d.status, d.channel, d.send_at, d.sent_at, t.name AS template_name
       FROM deliveries d JOIN templates t ON t.id = d.template_id JOIN bookings b ON b.id = d.booking_id
       WHERE b.date >= ?1 AND b.date <= ?2 ORDER BY d.send_at`,
    )
    .bind(from, to)
    .all();
  const map = new Map();
  for (const r of results) {
    if (!map.has(r.booking_id)) map.set(r.booking_id, []);
    map.get(r.booking_id).push(r);
  }
  return map;
}

// 気をつけることの一覧（ダッシュボードの上に出す）
async function alerts(env) {
  const db = env.DB;
  const out = [];
  const failed = await db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'failed'").first();
  if (failed && failed.n) out.push(`送れなかったお知らせが${failed.n}件あります。<a href="/admin/deliveries?view=failed">配信予約の「失敗」</a>をご確認ください。`);
  if (!(await getBankInfo(db))) out.push('振込先がまだ登録されていません。<a href="/admin/settings">基本設定</a>で登録してください。');
  if (mailReady(env) && (await lastKnownGasVersion(db)) < 2) out.push('Apps Script の確認が必要です。<a href="/admin/integrations">外部連携</a>の「確認する」を押してください。');
  return out.length ? `<div class="card">${out.map((x) => `<p class="small" style="margin:4px 0">・${x}</p>`).join('')}</div>` : '';
}

async function dashboard(env, view, flash) {
  const db = env.DB;
  const today = todayJst();
  const accepting = await isAccepting(db);
  const past = view === 'past';
  const from = past ? new Date(Date.parse(today) - 90 * 86400000).toISOString().slice(0, 10) : today;
  const to = past ? new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10) : '9999-12-31';
  const rows = await listBookings(db, from, to);
  const dl = await deliveriesByBooking(db, from, to);
  if (past) rows.reverse();
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  const list = [...byDate.entries()]
    .map(([d, items]) => {
      const n = items.filter((x) => x.status === 'confirmed').length;
      return `<h2>${esc(jpDate(d))}<span class="left">${n}件</span></h2>${items.map((b) => bookingCard(b, dl.get(b.id))).join('')}`;
    })
    .join('');
  const inner =
    `<div class="card"><div class="row"><span>予約受付：<strong>${accepting ? '受付中' : '停止中'}</strong></span>` +
    btnForm('/admin/accepting', accepting ? '受付を停止する' : '受付を開始する', {
      confirm: accepting ? '予約受付を停止しますか？\n予約ページから申し込めなくなります。' : '予約受付を開始しますか？\n予約ページから申し込めるようになります。',
      hidden: { value: accepting ? 'off' : 'on' },
    }) +
    `</div><p class="small" style="margin:8px 0 0">日程は、ホームページのカレンダーから自動で表示されます。</p></div>` +
    (await alerts(env)) +
    `<div class="row" style="margin-top:14px"><span>${past ? '過去90日の予約' : '今日以降の予約'}</span>` +
    `<a href="/admin${past ? '' : '?view=past'}">${past ? '今日以降の予約を見る' : '過去の予約を見る'}</a></div>` +
    (list || `<p class="center" style="margin:30px 0">${past ? '過去90日の予約はありません。' : 'まだ予約はありません。'}</p>`);
  return shell('/admin', '予約一覧', inner, flash);
}

// ---- 配信予約 ----

const ERR = {
  nobank: '振込先が未登録',
  noemail: 'メールアドレスがありません',
  mail_off: 'お客さまへのメールがオフ',
  config: 'プロラインの設定を確認してください',
  uid: 'LINEのユーザーIDの形式が違います',
  gas: 'Apps Script の確認が必要です',
  network: '相手から返事がありませんでした',
  noline: 'LINEがつながっていない方（LINEだけのテンプレート）',
  template_off: 'テンプレートがオフ',
  paid: '入金済みのため送りませんでした',
  stopped: '手動で止めました',
  unknown: '送信の途中で止まった可能性があります（二重に届かないよう、自動では送り直しません）',
  key: 'Apps Script の合言葉が一致しません',
  html: 'Apps Script がエラー画面を返しました',
  http: 'Apps Script からエラーが返りました',
  script: 'Apps Script の中でエラー',
  notfound: 'Apps Script のURLが見つかりません',
};
const errText = (e) => (e ? ERR[e] || e : '');

async function deliveriesPage(env, view, flash) {
  const db = env.DB;
  await ensureTemplates(db);
  const v = ['scheduled', 'sent', 'failed'].includes(view) ? view : 'scheduled';
  const rows = await listDeliveries(db, v);
  const tabs = [
    ['scheduled', '送信予定'],
    ['sent', '送信済み'],
    ['failed', '失敗・送らず'],
  ]
    .map(([k, label]) => `<a href="/admin/deliveries?view=${k}"${k === v ? ' class="on"' : ''}>${label}</a>`)
    .join('');
  const body = rows.length
    ? `<div style="overflow-x:auto"><table class="list"><thead><tr><th>${v === 'scheduled' ? '送る日時' : '日時'}</th><th>お客さま</th><th>お知らせ</th><th>${v === 'scheduled' ? '' : '経路・結果'}</th><th></th></tr></thead><tbody>` +
      rows
        .map((d) => {
          const m = menuById(d.menu_id);
          const when = v === 'sent' && d.sent_at ? d.sent_at : d.send_at;
          const who = `${esc(personName(d.last_name, d.first_name))} さま<br><span class="small muted">${esc(mmdd(d.date))} ${esc(m ? m.name : d.menu_id)}${d.line_uid ? '・LINE連携済み' : ''}</span>`;
          const res =
            v === 'sent'
              ? { line: 'LINE', 'mail+line': 'メール・LINE' }[d.channel] || 'メール'
              : v === 'failed'
                ? `<span class="small">${esc(DSTATUS[d.status])}：${esc(errText(d.error))}</span>`
                : d.attempts
                  ? `<span class="small">再送待ち（${esc(errText(d.error))}）</span>`
                  : '';
          const acts =
            v === 'scheduled' && d.status === 'scheduled'
              ? btnForm('/admin/deliveries/send', '今すぐ送る', { confirm: `${d.last_name}さまに「${d.template_name}」を今すぐ送りますか？`, hidden: { id: d.id } }) +
                btnForm('/admin/deliveries/stop', '止める', { confirm: `${d.last_name}さまへの「${d.template_name}」を送らないようにしますか？`, hidden: { id: d.id } })
              : v === 'failed' && d.error !== 'cancelled'
                ? btnForm('/admin/deliveries/send', '送り直す', { confirm: `${d.last_name}さまに「${d.template_name}」をもう一度送りますか？`, hidden: { id: d.id } })
                : '';
          return `<tr><td>${esc(jpTime(when))}</td><td>${who}</td><td>${esc(d.template_name)}</td><td>${res}</td><td><div class="row" style="gap:6px;justify-content:flex-end">${acts}</div></td></tr>`;
        })
        .join('') +
      `</tbody></table></div>`
    : `<p class="center" style="margin:30px 0">${v === 'scheduled' ? '送る予定のお知らせはありません。' : v === 'sent' ? 'まだ送ったお知らせはありません。' : '失敗したお知らせはありません。'}</p>`;
  const inner =
    `<p class="lead">ご予約ごとに、テンプレートのタイミングで自動でお送りします（1時間ごとに確認）。</p>` +
    `<nav class="nav">${tabs}</nav>${body}`;
  return shell('/admin/deliveries', '配信予約', inner, flash);
}

// ---- テンプレート ----

const menuText = (t) =>
  t.menus === '*'
    ? 'すべてのレッスン'
    : String(t.menus || '')
        .split(',')
        .map((id) => (menuById(id) || { name: id }).name)
        .join('、');

async function templatesPage(env, flash) {
  const db = env.DB;
  const list = await listTemplates(db);
  const { results: counts } = await db.prepare("SELECT template_id, COUNT(*) AS n FROM deliveries WHERE status = 'scheduled' GROUP BY template_id").all();
  const count = new Map(counts.map((r) => [r.template_id, r.n]));
  const cards = list
    .map(
      (t) =>
        `<div class="card"><div class="head"><span>${esc(t.name)}</span><span class="tag">${t.enabled ? 'オン' : 'オフ'}</span></div>` +
        `<dl><dt>タイミング</dt><dd>${esc(timingText(t))}</dd><dt>送り方</dt><dd>${esc(CHANNELS[t.channel] || t.channel)}</dd>` +
        `<dt>対象</dt><dd>${esc(menuText(t))}${t.cond ? `（${esc(CONDS[t.cond])}）` : ''}</dd>` +
        `<dt>送信予定</dt><dd>${count.get(t.id) || 0}件</dd></dl>` +
        `<p class="center" style="margin:10px 0 0"><a href="/admin/templates/${t.id}">編集・テスト送信</a></p></div>`,
    )
    .join('');
  const inner =
    `<p class="lead">お客さまにお送りするお知らせの文面とタイミングです。</p>` +
    cards +
    `<p class="center" style="margin-top:16px"><a class="small-btn" style="text-decoration:none;display:inline-block" href="/admin/templates/new">新しいテンプレートを作る</a></p>`;
  return shell('/admin/templates', 'テンプレート', inner, flash);
}

const BLANK = { id: '', key: null, name: '', enabled: 1, channel: 'auto', timing: 'days_before', offset: 1, at_time: '18:00', at_datetime: '', menus: '*', cond: '', subject: '【MamaLima】', body: '{保護者氏名} さま\n\nMamaLimaのリサです。\n\n\nMamaLima' };

function templateForm(t, error = '') {
  const sel = (name, opts, cur) =>
    `<select id="${name}" name="${name}">${Object.entries(opts)
      .map(([k, label]) => `<option value="${esc(k)}"${String(cur) === k ? ' selected' : ''}>${esc(label)}</option>`)
      .join('')}</select>`;
  const all = t.menus === '*';
  const chosen = new Set(String(t.menus || '').split(','));
  const menuChecks =
    `<label class="check"><input type="checkbox" name="menu_all" value="1"${all ? ' checked' : ''}>すべてのレッスン</label>` +
    menus.map((m) => `<label class="check"><input type="checkbox" name="menu" value="${esc(m.id)}"${!all && chosen.has(m.id) ? ' checked' : ''}>${esc(m.name)}</label>`).join('');
  const ph = PLACEHOLDERS.map(([k, note]) => `<code title="${esc(note)}">{${esc(k)}}</code>`).join('');
  return (
    (error ? `<p class="error" role="alert">${esc(error)}</p>` : '') +
    `<form method="post" action="/admin/templates/save" class="box">` +
    `<input type="hidden" name="id" value="${esc(t.id)}">` +
    `<label for="name">テンプレート名（管理用）</label><input id="name" name="name" maxlength="40" required value="${esc(t.name)}">` +
    `<label class="check"><input type="checkbox" name="enabled" value="1"${t.enabled ? ' checked' : ''}>このテンプレートを使う（オン）</label>` +
    `<label for="timing">送るタイミング</label>${sel('timing', Object.fromEntries(Object.entries(TIMINGS).map(([k, d]) => [k, d.label])), t.timing)}` +
    `<label for="offset">◯の数（日・時間）</label><input id="offset" name="offset" type="number" min="0" max="720" value="${esc(t.offset)}">` +
    `<label for="at_time">送る時刻（「◯日前」「◯日後」「振込期限」のとき）</label><input id="at_time" name="at_time" type="time" value="${esc(t.at_time || '18:00')}">` +
    `<label for="at_datetime">送る日時（「任意の日時」のとき）</label><input id="at_datetime" name="at_datetime" type="datetime-local" value="${esc(t.at_datetime || '')}">` +
    `<label for="channel">送り方</label>${sel('channel', CHANNELS, t.channel)}` +
    `<fieldset><legend>対象のレッスン</legend>${menuChecks}</fieldset>` +
    `<label for="cond">対象のご予約</label>${sel('cond', CONDS, t.cond || '')}` +
    `<label for="subject">メールの件名</label><input id="subject" name="subject" maxlength="100" value="${esc(t.subject)}">` +
    `<label for="body">本文</label><textarea id="body" name="body" rows="16" maxlength="2000" required>${esc(t.body)}</textarea>` +
    `<p class="small" style="margin:8px 0 0">差し込める項目（そのまま本文に書くと、お客さまごとの内容に置きかわります。中身がない項目は、その行ごと省きます）</p><div class="ph">${ph}</div>` +
    `<p class="small muted">LINEでは件名は使わず、本文だけをお送りします。お子さまの発達やご相談の内容は、文面に入れないようにしています。</p>` +
    `<button class="btn">保存する</button></form>`
  );
}

async function templateEditPage(env, idStr, flash, { draft = null, error = '' } = {}) {
  const db = env.DB;
  await ensureTemplates(db);
  const isNew = idStr === 'new';
  const t = draft || (isNew ? BLANK : await getTemplate(db, Number(idStr)));
  if (!t) return redirect('/admin/templates');
  const testUid = (await getSetting(db, 'proline_test_uid', '')) || '';
  const extra =
    !isNew && t.id
      ? `<h2>テスト送信</h2><p class="small">見本のご予約（架空の内容）で、保存した文面をお送りします。お客さまには届きません。</p>` +
        `<div class="row" style="justify-content:center;gap:8px">` +
        btnForm('/admin/templates/test', 'MamaLimaのGmailに送る', { hidden: { id: t.id, via: 'mail' } }) +
        (prolineReady(env) && testUid
          ? btnForm('/admin/templates/test', 'テスト用のLINEに送る', { hidden: { id: t.id, via: 'line' }, confirm: 'テスト用のLINE（外部連携で登録したユーザーID）に見本を1通送りますか？' })
          : '') +
        `</div>` +
        (t.key
          ? ''
          : `<h2>削除</h2><p class="center">${btnForm('/admin/templates/delete', 'このテンプレートを削除する', {
              hidden: { id: t.id },
              confirm: `「${t.name}」を削除しますか？\n送る予定のお知らせもなくなります。`,
            })}</p>`)
      : '';
  const inner = `<p class="center"><a href="/admin/templates">← テンプレートの一覧へ</a></p>` + templateForm(t, error) + extra;
  return shell('/admin/templates', isNew ? '新しいテンプレート' : `テンプレート：${t.name}`, inner, flash);
}

function readTemplateForm(form) {
  const g = (k) => String(form.get(k) || '').replace(/\r\n?/g, '\n');
  const menuIds = form.getAll('menu').map(String).filter((id) => menuById(id));
  const t = {
    id: Number(form.get('id')) || '',
    name: g('name').trim().slice(0, 40),
    enabled: form.get('enabled') ? 1 : 0,
    channel: CHANNELS[g('channel')] ? g('channel') : 'auto',
    timing: TIMINGS[g('timing')] ? g('timing') : 'days_before',
    offset: Math.min(720, Math.max(0, Math.floor(Number(g('offset')) || 0))),
    at_time: /^\d{2}:\d{2}$/.test(g('at_time')) ? g('at_time') : '18:00',
    at_datetime: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(g('at_datetime')) ? g('at_datetime') : '',
    menus: form.get('menu_all') ? '*' : menuIds.join(','),
    cond: g('cond') in CONDS ? g('cond') : '',
    subject: g('subject').replace(/\n/g, ' ').trim().slice(0, 100),
    body: g('body').trim().slice(0, 2000),
  };
  const errors = [];
  if (!t.name) errors.push('テンプレート名');
  if (!t.body) errors.push('本文');
  if (!t.menus) errors.push('対象のレッスン');
  if (t.timing === 'at' && !t.at_datetime) errors.push('送る日時');
  return { t, errors };
}

// 見本の予約でテンプレートを組み立てる
async function sampleMessage(db, t, channel) {
  const menuId = t.menus === '*' ? 'personal' : String(t.menus).split(',')[0];
  const b = sampleBooking(menuId);
  const bank = (await getBankInfo(db)) || '（振込先は「基本設定」で登録してください）';
  const values = placeholderValues(b, { channel, bank });
  return { subject: render(t.subject, values).replace(/\n/g, ' '), body: render(t.body, values) };
}

// ---- 外部連携 ----

const PL_REASONS = {
  config: 'フォームのURL（PROLINE_FORM_URL）が登録されていないか、形式が違います',
  uid: 'ユーザーIDの形式が違います',
  network: 'プロラインから返事がありませんでした',
  empty: '本文が空です',
};

const toggle = (name, on, label) =>
  btnForm('/admin/svc', on ? `${label}をオフにする` : `${label}をオンにする`, {
    hidden: { name, value: on ? 'off' : 'on' },
    confirm: on ? `${label}をオフにしますか？` : `${label}をオンにしますか？`,
  });

const card = (title, status, note, body = '') =>
  `<div class="card"><div class="head"><span>${title}</span><span class="tag">${esc(status)}</span></div>` +
  (note ? `<p class="small" style="margin:6px 0 0">${note}</p>` : '') +
  body +
  `</div>`;

async function integrationsPage(env, flash) {
  const db = env.DB;
  const plOn = await svcEnabled(db, 'proline');
  const field = await prolineField(db);
  const testUid = (await getSetting(db, 'proline_test_uid', '')) || '';
  const logs = await recentLogs(db, 'proline', 5);
  const sent = await lineSentThisMonth(db);
  const cap = await lineMonthlyCap(db);
  const linked = await db.prepare("SELECT COUNT(*) AS n FROM line_links").first();
  const plStatus = !prolineReady(env) ? (prolineMisconfigured(env) ? 'URLの形式が違います' : '未設定') : plOn ? '連携中' : 'オフ';
  const logHtml = logs.length
    ? `<ul class="small" style="margin:8px 0 0;padding-left:18px">${logs
        .map((l) => `<li>${esc(jpTime(l.at))}　${l.ok ? '成功' : '失敗'}${l.action === 'test' ? '（テスト）' : l.action === 'link' ? '（LINE確認のご案内）' : ''}${l.ok ? '' : `：${esc(PL_REASONS[l.detail] || l.detail)}`}</li>`)
        .join('')}</ul>`
    : '<p class="small" style="margin:8px 0 0">まだ送信の記録はありません。</p>';
  const proline = card(
    'プロライン（お客さまへのLINE）',
    plStatus,
    `プロラインの「予約システム連携（送信用）」フォームを通して、お客さまのLINEにお知らせを送ります。プロラインのほかの設定（シナリオ・Webhookなど）は変更していません。<br>今月のLINE送信：<strong>${sent}通</strong>（上限 ${cap}通・上限を超えた分はメールでお送りします）／LINEがつながっている方：${linked ? linked.n : 0}件`,
    `<div class="row" style="margin-top:10px;justify-content:flex-end">${toggle('proline', plOn, 'プロライン連携')}</div>` +
      `<form method="post" action="/admin/proline/test" style="margin-top:10px" data-confirm="このユーザーIDの方に、テストメッセージを1通送りますか？">` +
      `<label for="puid" class="small">テスト送信先のユーザーID（プロラインの友だち情報に表示される英数字）</label>` +
      `<input id="puid" name="uid" maxlength="32" value="${esc(testUid)}" autocomplete="off">` +
      `<p class="center" style="margin:8px 0 0"><button class="small-btn">テスト送信する</button></p></form>` +
      `<form method="post" action="/admin/proline/field" style="margin-top:10px"><label for="pfield" class="small">本文のフィールド名（例：form7-1）</label>` +
      `<input id="pfield" name="field" maxlength="20" value="${esc(field)}"><p class="center" style="margin:8px 0 0"><button class="small-btn">保存する</button></p></form>` +
      `<p class="small" style="margin:10px 0 0"><strong>最近の送信</strong></p>${logHtml}`,
  );

  let teacherLine;
  const tlOn = await svcEnabled(db, 'teacher_line');
  if (!lineReady(env)) {
    teacherLine = card('LINE Messaging API（リサさんへの予約通知）', '未設定', 'Cloudflare に LINE のチャネルシークレットとアクセストークンを登録すると使えます。');
  } else {
    const st = await linkStatus(db);
    const codeHtml = st.code
      ? `<p class="notice" style="margin:10px 0 0">通知用のLINEアカウントに「<strong>登録 ${esc(st.code)}</strong>」と送ってください（30分有効）。送ったあと、このページを開き直すと「登録済み」になります。</p>`
      : '';
    teacherLine = card(
      'LINE Messaging API（リサさんへの予約通知）',
      st.linked ? (tlOn ? '通知中' : 'オフ') : '通知先が未登録',
      '新しいご予約が入ったとき、リサさんのLINEにお知らせします。',
      `<div class="row" style="margin-top:10px;justify-content:flex-end;gap:8px">` +
        (st.linked
          ? btnForm('/admin/line/test', 'テスト通知を送る') + toggle('teacher_line', tlOn, '予約のLINE通知') + btnForm('/admin/line/unlink', '通知先を解除', { confirm: 'LINE通知の通知先を解除しますか？' })
          : btnForm('/admin/line/code', '登録コードを発行')) +
        `</div>${codeHtml}`,
    );
  }

  const v = await lastKnownGasVersion(db);
  const tmOn = await svcEnabled(db, 'teacher_mail');
  const cmOn = await svcEnabled(db, 'customer_mail');
  const gmail = mailMisconfigured(env)
    ? card('Gmail（Google Apps Script）', '形式が違います', esc(mailProblem(env)))
    : !mailReady(env)
      ? card('Gmail（Google Apps Script）', '未設定', 'Google Apps Script の設定（NOTIFY_MAIL_URL）を登録すると使えます。')
      : card(
          'Gmail（Google Apps Script）',
          v >= 2 ? '連携中' : '確認が必要です',
          `リサさんへの予約通知メールと、お客さまへのメール（振込のご案内・前日リマインドなど）を、MamaLimaのGmailから送ります。` +
            (v >= 2 ? '' : '<br>Apps Script を新しいコード（バージョン2）に更新したら「確認する」を押してください。'),
          `<p class="small" style="margin:8px 0 0">予約の通知メール：<strong>${tmOn ? 'オン' : 'オフ'}</strong>／お客さまへのメール：<strong>${cmOn ? 'オン' : 'オフ'}</strong></p>` +
            `<div class="row" style="margin-top:10px;justify-content:flex-end;gap:8px">` +
            btnForm('/admin/gas/check', '確認する') +
            btnForm('/admin/mail/test', 'テストメールを送る') +
            toggle('teacher_mail', tmOn, '予約の通知メール') +
            toggle('customer_mail', cmOn, 'お客さまへのメール') +
            `</div>`,
        );

  const calOn = await svcEnabled(db, 'calendar');
  const calMissing = (await calendarPending(db, todayJst())).length;
  const calLogs = await recentLogs(db, 'calendar', 5);
  const calLogHtml = calLogs.length
    ? `<p class="small" style="margin:8px 0 0">最近の記録：<br>${calLogs
        .map((l) => `${esc(jpTime(l.at))}　${esc(CAL_ACT[l.action] || l.action)}：${l.ok ? '成功' : `失敗（${esc(CAL_REASON[l.detail] || l.detail)}）`}${l.ok && l.action === 'sync' ? `（${esc(l.detail)}件）` : ''}`)
        .join('<br>')}</p>`
    : '';
  const calendar = card(
    'Googleカレンダー',
    v < 2 ? 'Apps Script の確認待ち' : calOn ? '連携中' : 'オフ',
    'ご予約を mamalima.room のカレンダーに登録し、キャンセルすると削除します。毎晩、登録漏れも補います。',
    (calMissing ? `<p class="small" style="margin:8px 0 0">まだカレンダーに入っていないご予約：<strong>${calMissing}件</strong></p>` : '') +
      calLogHtml +
      `<div class="row" style="margin-top:10px;justify-content:flex-end;gap:8px">` +
      (calOn && v >= 2 ? btnForm('/admin/calendar/sync', '今すぐカレンダーに登録する') : '') +
      `${toggle('calendar', calOn, 'カレンダー登録')}</div>`,
  );

  const gh = card(
    'GitHub（ホームページの日程）',
    ghReady(env) ? '連携中' : '未設定',
    ghReady(env)
      ? `管理画面の「日程」で「ホームページに公開」を押すと、ホームページの日程ファイルを書きかえます（ブランチ：${esc(await ghBranch(db))}）。`
      : '管理画面の「日程」から、ホームページの日程を公開するための設定です。GitHub の鍵（GITHUB_TOKEN）を Cloudflare に登録すると使えます。それまでは、日程の確認と下書きの編集だけができます。',
  );

  const unused = [
    ['LIFF', '未使用', 'LINEの中で予約ページを開く仕組みです。いまはプロラインの「?pl=[[uid]]」付きリンクで、LINEとご予約をつないでいます。'],
    ['Googleスプレッドシート', '未使用', '予約データは Cloudflare D1 に保存しています。'],
    ['Webhook（外部への通知）', '未使用', '予約システムからほかのサービスへ自動でお知らせする仕組みです。いまは使っていません。'],
  ]
    .map(([a, b, c]) => card(a, b, c))
    .join('');
  const inner =
    `<p class="lead">予約システムとつながっているサービスです。オフにすると、そのサービスへの送信だけを止めます（予約の受付は続きます）。</p>` +
    proline +
    teacherLine +
    gmail +
    calendar +
    gh +
    `<h2>使っていない連携</h2>${unused}`;
  return shell('/admin/integrations', '外部連携', inner, flash);
}

// ---- 基本設定 ----

async function settingsPage(env, flash) {
  const db = env.DB;
  const bank = await getBankInfo(db);
  const cap = await lineMonthlyCap(db);
  const inner =
    `<form method="post" action="/admin/bank" class="box"><h2 style="margin-top:0">振込先</h2>` +
    `<p class="small">マンツーマン・マッサージのみ・3ヶ月継続サポートのご予約の方へ、お知らせの中でだけお伝えします（ホームページには表示されません）。お振込み期限は、お申し込みから5日以内・レッスン前日までです。</p>` +
    `<label for="bank">銀行名・支店名・種類・口座番号・口座名義</label>` +
    `<textarea id="bank" name="bank" rows="4" maxlength="400" placeholder="例：〇〇銀行 〇〇支店\n普通 1234567\nママリマ リサ">${esc(bank)}</textarea>` +
    `<button class="btn">振込先を保存する</button></form>` +
    `<form method="post" action="/admin/line-cap" class="box"><h2 style="margin-top:0">LINEの月の送信上限</h2>` +
    `<p class="small">LINE公式アカウントの無料メッセージ数を使いすぎないための上限です。今月の送信がこの数に達したら、そのあとのお知らせはメールでお送りします（「LINEだけ」のテンプレートは送りません）。</p>` +
    `<label for="cap">1か月の上限（通）</label><input id="cap" name="cap" type="number" min="0" max="100000" value="${esc(cap)}">` +
    `<button class="btn">上限を保存する</button></form>`;
  return shell('/admin/settings', '基本設定', inner, flash);
}

// ---- 日程 ----

const GH_REASON = {
  config: 'GitHub の鍵（GITHUB_TOKEN）がまだ登録されていません。',
  auth: 'GitHub の鍵が使えませんでした（期限切れか、権限が足りないようです）。',
  notfound: 'ホームページの日程ファイルが見つかりませんでした。',
  conflict: '編集を始めたあとで、ホームページの日程が別の方法で変わっています。「下書きを取り消す」を押してから、もう一度編集してください。',
  network: 'GitHub から返事がありませんでした。しばらくしてから、もう一度お試しください。',
  http: 'GitHub でエラーが起きました。しばらくしてから、もう一度お試しください。',
  format: 'ホームページの日程ファイルの形式が読めませんでした。',
};

const evTimes = (e) =>
  Array.isArray(e.sessions) && e.sessions.length ? e.sessions.map((s) => `${s.time}${s.full ? '（満席）' : ''}`).join('・') : e.time || '';
const evLine = (e) => `${jpDate(e.date)} ${(KINDS[e.kind] || { label: e.kind }).label}「${e.title || ''}」 ${evTimes(e)}`;
const monthOf = (d) => String(d || '').slice(0, 7);
const addMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

async function bookingCounts(db, month) {
  const { results } = await db
    .prepare("SELECT date, menu_id, COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND date >= ?1 AND date <= ?2 GROUP BY date, menu_id")
    .bind(`${month}-01`, `${month}-31`)
    .all();
  return results;
}

async function schedulePage(env, fetcher, monthParam, flash) {
  const db = env.DB;
  const wc = await workingCopy(env, fetcher);
  if (!wc.events) {
    return shell('/admin/schedule', '日程', `<p class="error">日程を読み込めませんでした。${esc(GH_REASON[wc.reason] || '')}</p>`, flash);
  }
  const month = /^\d{4}-\d{2}$/.test(monthParam || '') ? monthParam : monthOf(todayJst());
  const counts = await bookingCounts(db, month);
  const rows = wc.events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => monthOf(e.date) === month)
    .sort((a, b) => a.e.date.localeCompare(b.e.date));
  const past = (e) => e.date <= todayJst();
  const list = rows.length
    ? rows
        .map(({ e, i }) => {
          const k = KINDS[e.kind] || { label: e.kind };
          const ms = menus.filter((m) => m.calendar && m.calendar(e)).map((m) => m.id);
          const n = counts.filter((c) => c.date === e.date && ms.includes(c.menu_id)).reduce((s, c) => s + c.n, 0);
          const ref = { i, d: e.date };
          const sessions =
            Array.isArray(e.sessions) && e.sessions.length
              ? e.sessions
                  .map(
                    (s, si) =>
                      `<div class="row" style="justify-content:flex-start;gap:8px;margin:4px 0"><span>${esc(s.time)}</span>${s.full ? '<span class="tag">満席</span>' : ''}` +
                      (past(e) ? '' : btnForm('/admin/schedule/full', s.full ? '満席を外す' : '満席にする', { hidden: { ...ref, s: si } })) +
                      `</div>`,
                  )
                  .join('')
              : `<div>${esc(e.time || '')}${typeof e.remaining === 'number' ? `　<span class="small">残り${esc(e.remaining)}${typeof e.capacity === 'number' ? `／定員${esc(e.capacity)}` : ''}</span>` : ''}</div>`;
          return (
            `<div class="card${past(e) ? ' cancelled' : ''}"><div class="head"><span>${esc(jpDate(e.date))}　${esc(e.title || '')}</span><span class="tag">${esc(k.label)}</span></div>` +
            sessions +
            `<p class="small muted" style="margin:6px 0 0">${[typeof e.price === 'number' ? `${e.price.toLocaleString('ja-JP')}円` : '', e.place || '', n ? `予約システムのご予約 ${n}件` : ''].filter(Boolean).map(esc).join('　')}</p>` +
            `<p class="center" style="margin:8px 0 0"><a href="/admin/schedule/edit?i=${i}&d=${esc(e.date)}">編集</a>　<a href="/admin/schedule/new?from=${i}&d=${esc(e.date)}">この予定を複製</a></p></div>`
          );
        })
        .join('')
    : '<p class="center" style="margin:24px 0">この月の予定はありません。</p>';
  let draftBox = '';
  if (wc.draft) {
    const pub = await fetchPublished(env, fetcher);
    const changes = pub.events ? diffEvents(pub.events, wc.events).length : null;
    draftBox =
      `<div class="card" style="border-color:var(--accent)"><p style="margin:0"><strong>まだ公開していない変更があります${changes !== null ? `（${changes}件）` : ''}</strong></p>` +
      `<p class="small" style="margin:4px 0 0">ホームページと予約ページには、「ホームページに公開」を押すまで反映されません。</p>` +
      `<div class="row" style="justify-content:flex-end;gap:8px;margin-top:8px"><a class="small-btn" style="text-decoration:none" href="/admin/schedule/publish">変更を確認して公開する</a>` +
      btnForm('/admin/schedule/discard', '下書きを取り消す', { confirm: 'まだ公開していない変更を、すべて取り消しますか？' }) +
      `</div></div>`;
  }
  const add = Object.entries(KINDS)
    .map(([k, d]) => `<a href="/admin/schedule/new?kind=${k}">${esc(d.label)}</a>`)
    .join('');
  const inner =
    `<p class="lead">ホームページのカレンダーと、予約ページの日程です。</p>` +
    draftBox +
    `<div class="row" style="margin:14px 0"><a href="/admin/schedule?month=${addMonth(month, -1)}">← 前の月</a><strong>${Number(month.slice(0, 4))}年${Number(month.slice(5))}月</strong><a href="/admin/schedule?month=${addMonth(month, 1)}">次の月 →</a></div>` +
    list +
    `<h2>予定を追加</h2><nav class="nav">${add}</nav>`;
  return shell('/admin/schedule', '日程', inner, flash);
}

function eventForm(e, { i = '', d = '', error = '', isNew = false } = {}) {
  const times = Array.isArray(e.sessions) && e.sessions.length ? e.sessions.map((s) => `${s.time}${s.full ? ' 満席' : ''}`).join('\n') : e.time || '';
  const val = (k) => (e[k] === undefined || e[k] === null ? '' : esc(e[k]));
  const kindSel = `<select id="kind" name="kind">${Object.entries(KINDS)
    .map(([k, x]) => `<option value="${k}"${e.kind === k ? ' selected' : ''}>${esc(x.label)}</option>`)
    .join('')}</select>`;
  return (
    (error ? `<p class="error" role="alert">${esc(error)}</p>` : '') +
    `<form method="post" action="/admin/schedule/save" class="box">` +
    `<input type="hidden" name="i" value="${esc(i)}"><input type="hidden" name="d" value="${esc(d)}">` +
    `<label for="date">日付</label><input id="date" name="date" type="date" required value="${val('date')}">` +
    `<label for="kind">種類</label>${kindSel}` +
    `<label for="title">タイトル（ホームページに表示）</label><input id="title" name="title" maxlength="60" required value="${val('title')}">` +
    `<label for="times">時間（1行に1つ。例：AM 10:00〜11:30）</label>` +
    `<textarea id="times" name="times" rows="3" maxlength="200">${esc(times)}</textarea>` +
    `<p class="small" style="margin:4px 0 0">個別レッスンは、枠ごとに1行ずつ書きます。満席の枠は、行の最後に「満席」と書きます（例：PM 13:00〜14:30 満席）。ほかの種類は1行目だけを使います。</p>` +
    `<label for="price">料金（円・数字だけ。空なら表示しません）</label><input id="price" name="price" inputmode="numeric" value="${val('price')}">` +
    `<label for="place">場所</label><input id="place" name="place" maxlength="200" value="${val('place')}">` +
    `<label for="capacity">定員（空なら表示しません）</label><input id="capacity" name="capacity" inputmode="numeric" value="${val('capacity')}">` +
    `<label for="remaining">残り枠（0で満席。グループは、ここから予約システムのご予約数を引いて表示します）</label><input id="remaining" name="remaining" inputmode="numeric" value="${val('remaining')}">` +
    `<label for="note">メモ（ホームページに表示）</label><input id="note" name="note" maxlength="200" value="${val('note')}">` +
    `<details style="margin-top:12px"><summary>申し込み先のリンク（ふだんは変えなくて大丈夫です）</summary>` +
    `<label for="applyUrl">申し込み先（ホームページ内のページ、または https:// から始まるURL）</label><input id="applyUrl" name="applyUrl" maxlength="200" value="${val('applyUrl')}">` +
    `<label for="applyLabel">申し込みボタンの文字</label><input id="applyLabel" name="applyLabel" maxlength="60" value="${val('applyLabel')}">` +
    `<label for="lineUrl">LINEのURL</label><input id="lineUrl" name="lineUrl" maxlength="200" value="${val('lineUrl')}"></details>` +
    `<button class="btn">${isNew ? '下書きに追加する' : '下書きに保存する'}</button>` +
    `<p class="small center" style="margin:8px 0 0">保存しても、「ホームページに公開」を押すまでホームページには出ません。</p></form>`
  );
}

async function eventEditPage(env, fetcher, url, flash, { draft = null, error = '' } = {}) {
  const wc = await workingCopy(env, fetcher);
  if (!wc.events) return go('/admin/schedule', 'sch_load');
  const q = (k) => url.searchParams.get(k) || '';
  const isNew = url.pathname.endsWith('/new');
  let e;
  let i = '';
  let d = '';
  if (draft) {
    e = draft.event;
    i = draft.i;
    d = draft.d;
  } else if (isNew) {
    const from = q('from') !== '' ? wc.events[Number(q('from'))] : null;
    if (from && from.date === q('d')) {
      const { date, ...rest } = JSON.parse(JSON.stringify(from));
      e = { ...rest, date: '' };
      if (Array.isArray(e.sessions)) e.sessions = e.sessions.map((s) => ({ time: s.time }));
      if (typeof e.capacity === 'number') e.remaining = e.capacity;
    } else {
      const kind = KINDS[q('kind')] ? q('kind') : 'private';
      e = { date: '', kind, ...JSON.parse(JSON.stringify(KINDS[kind].defaults)) };
    }
  } else {
    i = Number(q('i'));
    e = wc.events[i];
    d = q('d');
    if (!e || e.date !== d) return go('/admin/schedule', 'sch_moved');
  }
  const del =
    !isNew && i !== ''
      ? `<h2>削除</h2><p class="center">${btnForm('/admin/schedule/delete', 'この予定を削除する', { hidden: { i, d }, confirm: `${jpDate(e.date)}「${e.title}」を下書きから削除しますか？\n公開するまで、ホームページには残っています。` })}</p>`
      : '';
  const back = `<p class="center"><a href="/admin/schedule?month=${monthOf(e.date || d) || ''}">← 日程の一覧へ</a></p>`;
  return shell('/admin/schedule', isNew ? '予定を追加' : '予定を編集', back + eventForm(e, { i, d, error, isNew }) + del, flash);
}

async function publishPage(env, fetcher, flash) {
  const draft = await getDraft(env.DB);
  if (!draft) return go('/admin/schedule', 'sch_nodraft');
  const pub = await fetchPublished(env, fetcher);
  if (!pub.events) return shell('/admin/schedule', '公開の確認', `<p class="error">${esc(GH_REASON[pub.reason] || '日程を読み込めませんでした。')}</p>`, flash);
  const changes = diffEvents(pub.events, draft.events);
  const label = { add: '追加', change: '変更', remove: '削除' };
  const items = changes.length
    ? `<ul style="padding-left:18px">${changes
        .map(
          (c) =>
            `<li style="margin:6px 0"><span class="tag">${label[c.type]}</span> ${esc(evLine(c.after || c.before))}` +
            (c.type === 'change' ? `<br><span class="small muted">変更前：${esc(evLine(c.before))}</span>` : '') +
            `</li>`,
        )
        .join('')}</ul>`
    : '<p class="center">公開中の日程と同じです（変更はありません）。</p>';
  const stale = draft.baseSha && pub.sha && draft.baseSha !== pub.sha;
  const ready = ghReady(env);
  const inner =
    `<p class="lead">次の内容で、ホームページのカレンダーと予約ページを更新します。</p>` +
    `<div class="card">${items}</div>` +
    (stale ? `<p class="error">${esc(GH_REASON.conflict)}</p>` : '') +
    (!ready ? `<p class="notice">${esc(GH_REASON.config)}「外部連携」のページをご覧ください。</p>` : '') +
    (changes.length && ready && !stale
      ? `<p class="center">${btnForm('/admin/schedule/publish', 'ホームページに公開する', { cls: 'btn', confirm: 'この内容でホームページの日程を更新しますか？\nすぐにお客さまから見えるようになります。' })}</p>` +
        `<p class="small center">公開のたびに前の状態が GitHub に残るので、元に戻すこともできます。</p>`
      : '') +
    `<p class="center"><a href="/admin/schedule">← 日程の一覧へ戻る</a></p>`;
  return shell('/admin/schedule', '公開の確認', inner, flash);
}

// 予約がある予定を変えようとしたときのメッセージ
const bookedText = (list) =>
  `この日には、予約システムからのご予約が${list.length}件入っています（${[...new Set(list.map((b) => b.time_label))].join('、')}）。` +
  'ご予約の時間が使えなくなる変更はできません。先にお客さまと日程をご相談いただき、管理画面の予約一覧でキャンセルしてから変更してください。';

async function handleSchedulePost(env, fetcher, path, form) {
  const db = env.DB;
  if (path === '/admin/schedule/discard') {
    await discardDraft(db);
    return go('/admin/schedule', 'sch_discarded');
  }
  if (path === '/admin/schedule/publish') {
    const draft = await getDraft(db);
    if (!draft) return go('/admin/schedule', 'sch_nodraft');
    const pub = await fetchPublished(env, fetcher);
    if (!pub.events) return go('/admin/schedule/publish', `sch_gh_${pub.reason}`);
    // 公開の直前にも、予約との食い違いがないか確かめる（編集のあとに予約が入ることがあるため）
    for (const c of diffEvents(pub.events, draft.events)) {
      if (c.type === 'add') continue;
      if ((await bookingConflicts(db, c.before, c.after || null)).length) return go('/admin/schedule/publish', 'sch_booked_publish');
    }
    const r = await publish(env, fetcher, draft.events, draft.baseSha || pub.sha);
    if (!r.ok) return go('/admin/schedule/publish', `sch_gh_${r.reason}`);
    await discardDraft(db);
    await setSetting(db, 'schedule_published_at', new Date().toISOString());
    return go('/admin/schedule', 'sch_published');
  }
  const wc = await workingCopy(env, fetcher);
  if (!wc.events) return go('/admin/schedule', 'sch_load');
  const i = String(form.get('i') ?? '') === '' ? null : Number(form.get('i'));
  const d = String(form.get('d') || '');
  const cur = i !== null ? wc.events[i] : null;
  if (i !== null && (!cur || cur.date !== d)) return go('/admin/schedule', 'sch_moved');

  if (path === '/admin/schedule/full') {
    const si = Number(form.get('s'));
    if (!cur || !Array.isArray(cur.sessions) || !cur.sessions[si]) return go('/admin/schedule', 'sch_moved');
    const events = wc.events.map((e, n) => (n === i ? { ...e, sessions: e.sessions.map((s, k) => (k === si ? (s.full ? { time: s.time } : { ...s, full: true }) : s)) } : e));
    await saveDraft(db, events, wc.baseSha);
    return go(`/admin/schedule?month=${monthOf(cur.date)}`, 'sch_saved');
  }
  if (path === '/admin/schedule/delete') {
    if (!cur) return go('/admin/schedule', 'sch_moved');
    if ((await bookingConflicts(db, cur, null)).length) return go(`/admin/schedule/edit?i=${i}&d=${cur.date}`, 'sch_booked');
    await saveDraft(db, wc.events.filter((_, n) => n !== i), wc.baseSha);
    return go(`/admin/schedule?month=${monthOf(cur.date)}`, 'sch_deleted');
  }
  if (path === '/admin/schedule/save') {
    const { event, errors } = readEventForm(form, cur || {});
    const again = (error) =>
      eventEditPage(env, fetcher, new URL(`https://x/admin/schedule/${cur ? 'edit' : 'new'}`), '', { draft: { event, i: i ?? '', d }, error });
    if (errors.length) return again(`入力内容をご確認ください：${errors.join('、')}`);
    if (cur) {
      const conflicts = await bookingConflicts(db, cur, event);
      if (conflicts.length) return again(bookedText(conflicts));
    }
    let events = wc.events.filter((_, n) => n !== i);
    if (cur && cur.date === event.date) events = wc.events.map((e, n) => (n === i ? event : e));
    else events = insertSorted(events, event);
    await saveDraft(db, events, wc.baseSha);
    return go(`/admin/schedule?month=${monthOf(event.date)}`, 'sch_saved');
  }
  return redirect('/admin/schedule');
}

// ---- お知らせ ----

const MAILFAIL = {
  key: 'テストメールを送れませんでした（合言葉が一致しません）。Apps Script に最新のコードを貼り付けて保存し、「新しいデプロイ」で出たURLを NOTIFY_MAIL_URL に登録しているか確認してください。',
  html: 'テストメールを送れませんでした（Apps Script がログイン画面かエラー画面を返しました）。デプロイの「アクセスできるユーザー」が「全員」になっているか、デプロイ時の許可が済んでいるか確認してください。',
  notfound: 'テストメールを送れませんでした（URLが見つかりません）。デプロイを削除・アーカイブしていないか、NOTIFY_MAIL_URL が最新のURLか確認してください。',
  http: 'テストメールを送れませんでした（Apps Script からエラーが返りました）。しばらくしてから、もう一度お試しください。',
  script: 'テストメールを送れませんでした（Apps Script の中でエラーが起きました）。Apps Script の「実行数」でエラーの内容を確認してください。',
  network: 'テストメールを送れませんでした（Apps Script から返事がありませんでした）。しばらくしてから、もう一度お試しください。',
  config: 'メール通知の設定が完了していません。',
};

const FLASH = {
  sch_saved: '下書きに保存しました。「変更を確認して公開する」を押すまで、ホームページには出ません。',
  sch_deleted: '下書きから削除しました。公開するまで、ホームページには残っています。',
  sch_discarded: 'まだ公開していない変更を取り消しました。',
  sch_published: 'ホームページに公開しました。ホームページと予約ページに反映されるまで、数分かかることがあります。',
  sch_nodraft: '公開していない変更はありません。',
  sch_moved: 'その予定が見つかりませんでした。一覧を開き直してから、もう一度お試しください。',
  sch_load: '日程を読み込めませんでした。しばらくしてから、もう一度お試しください。',
  sch_booked: 'この予定には予約システムからのご予約が入っているため、削除できません。先にお客さまと日程をご相談いただき、予約一覧でキャンセルしてから削除してください。',
  sch_booked_publish: '下書きの変更のあとに、変更する予定へご予約が入りました。下書きを取り消して、もう一度編集してください。',
  ...Object.fromEntries(Object.entries(GH_REASON).map(([k, v]) => [`sch_gh_${k}`, v])),
  pl_ok: 'プロライン経由でテストメッセージを送りました。LINEに届いたか確認してください。',
  pl_fail: 'テストメッセージを送れませんでした。「最近の送信」に理由が出ています。',
  pl_uid: 'ユーザーIDの形式が違います（英数字のみ）。',
  pl_field: '本文のフィールド名を保存しました。',
  pl_field_bad: 'フィールド名の形式が違います（例：form7-1）。',
  banksaved: '振込先を保存しました。テンプレートの「テスト送信」で、お客さまに届く文面を確認できます。',
  capsaved: 'LINEの月の送信上限を保存しました。',
  notesaved: 'メモを保存しました。',
  notfound_c: 'そのお客さまの記録は見つかりませんでした。',
  paid: '入金済みにしました。',
  unpaid: '「入金済み」を取り消しました。',
  tsent: 'お知らせを送りました。',
  tfail: 'お知らせを送れませんでした。配信予約の「失敗・送らず」に理由が出ています。',
  tnobank: '振込先がまだ登録されていません。「基本設定」で振込先を保存してから、もう一度お試しください。',
  stopped: 'このお知らせは送らないようにしました。',
  saved: 'テンプレートを保存しました。送る予定も作り直しました。',
  deleted: 'テンプレートを削除しました。',
  testsent: '見本を送りました。届いた内容を確認してください。',
  testfail: '見本を送れませんでした。外部連携の設定を確認してください。',
  cal_ok: 'まだ入っていなかったご予約を、カレンダーに登録しました。',
  cal_none: 'カレンダーに入っていないご予約はありませんでした。',
  cal_fail: 'カレンダーに登録できないご予約がありました。「最近の記録」の理由をご確認ください。',
  svc_on: 'オンにしました。',
  svc_off: 'オフにしました。',
  gasok: 'Apps Script（バージョン2）を確認できました。前日リマインドとカレンダー登録が使えます。',
  gasold: 'Apps Script がまだ新しいコード（バージョン2）になっていないようです。「デプロイを管理」→ 鉛筆 →「新バージョン」でデプロイしたか確認してください。',
  mailsent: 'テストメールを送りました。Gmailに届いたか確認してください（迷惑メールフォルダもご確認ください）。',
  linesent: 'テスト通知を送りました。LINEに届いたか確認してください。',
  linefail: 'テスト通知を送れませんでした。LINEの設定（トークン・通知先）を確認してください。',
  unlinked: 'LINE通知の通知先を解除しました。',
  code: '登録コードを発行しました。',
  on: '予約受付を開始しました。',
  off: '予約受付を停止しました。',
  cancelled: 'キャンセルにしました。送る予定だったお知らせも止めました。',
  notfound: 'その予約は見つからないか、すでにキャンセル済みです。',
  ...Object.fromEntries(Object.entries(MAILFAIL).map(([k, v]) => [`mailfail_${k}`, v])),
};

const CAL_ACT = { cal_add: '登録', cal_del: '削除', sync: 'まとめて登録' };
const CAL_REASON = {
  permission: 'Apps Script にカレンダーの許可がありません',
  html: 'Apps Script がエラー画面を返しました',
  gas_check: 'Apps Script に接続できませんでした',
  network: '返事がありませんでした',
  script: 'Apps Script の中でエラー',
  script_date: '日時の形式',
  key: '合言葉が違います',
  notfound: 'URLが見つかりません',
};

const SERVICES = ['proline', 'teacher_line', 'teacher_mail', 'customer_mail', 'calendar'];

export async function handleAdmin(request, env, path, fetcher) {
  const secret = env.ADMIN_PASSWORD;
  const db = env.DB;
  if (!secret || !db) {
    return page('管理画面 | MamaLima', '<h1>管理画面</h1><p class="notice">管理画面の設定（パスワードまたはデータベース）がまだ完了していません。</p>', { status: 503 });
  }
  const url = new URL(request.url);
  const loggedIn = await sessionOk(secret, readCookie(request, COOKIE));

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (!loggedIn) return path === '/admin' ? loginPage() : redirect('/admin');
    const flash = FLASH[url.searchParams.get('done')];
    if (path === '/admin') return dashboard(env, url.searchParams.get('view'), flash);
    if (path === '/admin/deliveries') return deliveriesPage(env, url.searchParams.get('view'), flash);
    if (path === '/admin/templates') return templatesPage(env, flash);
    const tm = path.match(/^\/admin\/templates\/(new|\d+)$/);
    if (tm) return templateEditPage(env, tm[1], flash);
    if (path === '/admin/integrations') return integrationsPage(env, flash);
    if (path === '/admin/settings') return settingsPage(env, flash);
    if (path === '/admin/sales') return salesPage(env, url, shell, flash);
    if (path === '/admin/sales.csv') return salesCsv(env, url);
    if (path === '/admin/customers') return customersPage(env, url, shell, flash);
    const cm = path.match(/^\/admin\/customers\/(\d+)$/);
    if (cm) return (await customerPage(env, cm[1], shell, flash)) || go('/admin/customers', 'notfound_c');
    if (path === '/admin/schedule') return schedulePage(env, fetcher, url.searchParams.get('month'), flash);
    if (path === '/admin/schedule/edit' || path === '/admin/schedule/new') return eventEditPage(env, fetcher, url, flash);
    if (path === '/admin/schedule/publish') return publishPage(env, fetcher, flash);
    return redirect('/admin');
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
  const id = Number(form.get('id'));
  const validId = Number.isInteger(id) && id > 0;

  // 予約一覧
  if (path === '/admin/accepting') {
    const on = form.get('value') === 'on';
    await setSetting(db, 'accepting', on ? '1' : '0');
    return go('/admin', on ? 'on' : 'off');
  }
  if (path === '/admin/cancel') {
    const ok = validId && (await cancelBooking(db, id, new Date().toISOString()));
    if (ok) {
      await scheduleBooking(db, id).catch(() => false);
      await removeFromCalendar(env, fetcher, id).catch(() => false);
    }
    return go('/admin', ok ? 'cancelled' : 'notfound');
  }
  if (path === '/admin/paid') {
    const on = form.get('value') === 'on';
    const ok = validId && (await setPaid(db, id, on));
    return go('/admin', ok ? (on ? 'paid' : 'unpaid') : 'notfound');
  }
  if (path === '/admin/send-template') {
    const key = String(form.get('key') || '');
    if (!validId || !['pay_guide', 'pay_nudge'].includes(key)) return go('/admin', 'notfound');
    const r = await sendTemplateFor(env, fetcher, id, key);
    return go('/admin', r.ok ? 'tsent' : r.reason === 'nobank' ? 'tnobank' : r.reason === 'notfound' ? 'notfound' : 'tfail');
  }

  // 配信予約
  if (path === '/admin/deliveries/send') {
    const r = validId ? await sendNow(env, fetcher, id) : { ok: false, reason: 'notfound' };
    return go('/admin/deliveries', r.ok ? 'tsent' : r.reason === 'nobank' ? 'tnobank' : 'tfail');
  }
  if (path === '/admin/deliveries/stop') {
    const ok = validId && (await stopDelivery(db, id));
    return go('/admin/deliveries', ok ? 'stopped' : 'notfound');
  }

  // テンプレート
  if (path === '/admin/templates/save') {
    const { t, errors } = readTemplateForm(form);
    if (errors.length) {
      const prev = t.id ? await getTemplate(db, t.id) : null;
      return templateEditPage(env, t.id ? String(t.id) : 'new', '', { draft: { ...t, key: prev && prev.key }, error: `入力内容をご確認ください：${errors.join('、')}` });
    }
    const now = new Date().toISOString();
    let tid = t.id;
    if (tid && (await getTemplate(db, tid))) {
      await db
        .prepare(
          'UPDATE templates SET name = ?2, enabled = ?3, channel = ?4, timing = ?5, offset = ?6, at_time = ?7, at_datetime = ?8, menus = ?9, cond = ?10, subject = ?11, body = ?12, updated_at = ?13 WHERE id = ?1',
        )
        .bind(tid, t.name, t.enabled, t.channel, t.timing, t.offset, t.at_time, t.at_datetime, t.menus, t.cond, t.subject, t.body, now)
        .run();
    } else {
      const res = await db
        .prepare(
          'INSERT INTO templates (name, enabled, channel, timing, offset, at_time, at_datetime, menus, cond, subject, body, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)',
        )
        .bind(t.name, t.enabled, t.channel, t.timing, t.offset, t.at_time, t.at_datetime, t.menus, t.cond, t.subject, t.body, now)
        .run();
      tid = Number(res.meta.last_row_id);
    }
    await rescheduleTemplate(db, tid);
    return go(`/admin/templates/${tid}`, 'saved');
  }
  if (path === '/admin/templates/delete') {
    const t = validId && (await getTemplate(db, id));
    if (!t || t.key) return go('/admin/templates', 'notfound');
    await db.batch([db.prepare('DELETE FROM deliveries WHERE template_id = ?1').bind(id), db.prepare('DELETE FROM templates WHERE id = ?1').bind(id)]);
    return go('/admin/templates', 'deleted');
  }
  if (path === '/admin/templates/test') {
    const t = validId && (await getTemplate(db, id));
    if (!t) return go('/admin/templates', 'notfound');
    const via = form.get('via') === 'line' ? 'line' : 'mail';
    const s = await sampleMessage(db, t, via);
    let ok = false;
    if (via === 'line') {
      const uid = (await getSetting(db, 'proline_test_uid', '')) || '';
      ok = UID_RE.test(uid) && (await sendProlineText(env, fetcher, uid, `【見本】\n${s.body}`, 'test')).ok;
    } else {
      const r = await sendMailDetailed(env, fetcher, {
        subject: `【見本】${s.subject}`,
        body: `※ お客さまに届くお知らせの見本です（実際の予約ではありません）。\n\n${'-'.repeat(30)}\n${s.body}`,
      });
      ok = r.ok;
    }
    return go(`/admin/templates/${id}`, ok ? 'testsent' : 'testfail');
  }

  // 外部連携
  if (path === '/admin/svc') {
    const name = String(form.get('name') || '');
    if (!SERVICES.includes(name)) return go('/admin/integrations', 'notfound');
    const on = form.get('value') === 'on';
    await setSetting(db, `svc_${name}`, on ? '1' : '0');
    return go('/admin/integrations', on ? 'svc_on' : 'svc_off');
  }
  if (path === '/admin/calendar/sync') {
    const before = (await calendarPending(db, todayJst())).length;
    const n = await syncCalendar(env, fetcher);
    return go('/admin/integrations', before === 0 ? 'cal_none' : n === before ? 'cal_ok' : 'cal_fail');
  }
  if (path === '/admin/line/code') {
    await issueLinkCode(db);
    return go('/admin/integrations', 'code');
  }
  if (path === '/admin/line/test') {
    const ok = await notifyAdmin(env, fetcher, '【テスト】MamaLima 予約通知のテストです。新しい予約が入ると、このようにお知らせします。');
    return go('/admin/integrations', ok ? 'linesent' : 'linefail');
  }
  if (path === '/admin/line/unlink') {
    await unlink(db);
    return go('/admin/integrations', 'unlinked');
  }
  if (path === '/admin/mail/test') {
    const r = await sendMailDetailed(env, fetcher, { subject: '【テスト】MamaLima 予約通知', body: 'MamaLima 予約通知のテストメールです。\n新しい予約が入ると、このようにお知らせします。' });
    return go('/admin/integrations', r.ok ? 'mailsent' : `mailfail_${r.reason}`);
  }
  if (path === '/admin/gas/check') {
    const ok = await followupReady(env, fetcher);
    return go('/admin/integrations', ok ? 'gasok' : 'gasold');
  }
  if (path === '/admin/proline/test') {
    const uid = String(form.get('uid') || '').trim();
    if (!UID_RE.test(uid)) return go('/admin/integrations', 'pl_uid');
    await setSetting(db, 'proline_test_uid', uid);
    const r = await sendProlineText(env, fetcher, uid, '【テスト】MamaLima 予約システムからのテスト送信です。\nこのメッセージが届いていれば、予約のお知らせをLINEでお送りできます。', 'test');
    return go('/admin/integrations', r.ok ? 'pl_ok' : 'pl_fail');
  }
  if (path === '/admin/proline/field') {
    const field = String(form.get('field') || '').trim();
    if (!/^form\d+-\d+$/.test(field)) return go('/admin/integrations', 'pl_field_bad');
    await setSetting(db, 'proline_field', field);
    return go('/admin/integrations', 'pl_field');
  }

  // 顧客
  if (path === '/admin/customers/note') {
    const id = Number(form.get('id')) || 0;
    if (!(await saveNote(db, id, form.get('note')))) return go('/admin/customers', 'notfound_c');
    return go(`/admin/customers/${id}`, 'notesaved');
  }

  // 日程
  if (path.startsWith('/admin/schedule/')) return handleSchedulePost(env, fetcher, path, form);

  // 基本設定
  if (path === '/admin/bank') {
    const bank = String(form.get('bank') || '').replace(/\r\n?/g, '\n').trim().slice(0, 400);
    await setSetting(db, 'bank_info', bank);
    return go('/admin/settings', 'banksaved');
  }
  if (path === '/admin/line-cap') {
    const cap = Math.min(100000, Math.max(0, Math.floor(Number(form.get('cap')) || 0)));
    await setSetting(db, 'line_monthly_cap', String(cap));
    return go('/admin/settings', 'capsaved');
  }
  return redirect('/admin');
}

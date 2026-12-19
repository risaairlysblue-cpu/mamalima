// MamaLima 予約システム
// ・一覧ページ「/」と、レッスンごとの専用ページ「/lesson/{id}」
// ・日程はホームページのカレンダーから自動で作る（menus.js）
// ・予約は Cloudflare D1 に保存（db.js）。管理画面は「/admin」（admin.js）
// ・予約の受付は、管理画面で「受付を開始」にしたときだけ行う

import { menus, menuById, slotsFor, baseSeats, todayJst, fallbackEvents, CALENDAR_URL, answerLines } from './menus.js';
import { isAccepting, confirmedBookings, insertBooking, findByRequestId, deleteExpired } from './db.js';
import { handleAdmin } from './admin.js';
import { handleWebhook, notifyAdmin } from './line.js';
import { sendMail } from './mail.js';
import { addBookingToCalendar, syncCalendar, lastKnownGasVersion } from './followup.js';
import { startTransfer, getBankInfo } from './payment.js';
import { scheduleBooking, scheduleAll, processDue, svcEnabled } from './deliveries.js';
import { captureUid, readUid, linkOnBooking, sendLinkMessage, handleLinkPage, secretCookie } from './linelink.js';
import { esc, jpDate, page, sameOrigin, LINE_URL, PRIVACY_URL, personName } from './ui.js';
import { ageText, validBirth } from './age.js';
import { handleMy } from './mypage.js';
import { loadEvents } from './events.js';
import { attachCustomer } from './db.js';

const addYears = (iso, n) => `${Number(iso.slice(0, 4)) + n}${iso.slice(4)}`;

export { esc, jpDate };

export { loadEvents };

const CLOSED_NOTE = '<p class="notice">ただいま予約受付の準備中です。お申し込みは、もうしばらくお待ちください。</p>';

function listPage(accepting) {
  const items = menus
    .map((m) => `<a class="menu" href="/lesson/${esc(m.id)}"><strong>${esc(m.name)}</strong><span>${esc(m.price)}　›</span></a>`)
    .join('');
  return page('MamaLima ご予約', `${accepting ? '' : CLOSED_NOTE}<h1>レッスンのご予約</h1><p class="lead">ご希望のレッスンをお選びください。</p>${items}`);
}

function slotsHtml(slots, chosen, accepting) {
  return slots
    .map((s) => {
      const day = jpDate(s.date);
      const btns = s.times
        .map((t) => {
          const value = `${s.date}|${t.label}`;
          if (t.full) return `<label class="slot full"><input type="radio" name="slot" value="${esc(value)}" disabled>${esc(t.label)}<small>満席</small></label>`;
          const checked = chosen === value ? ' checked' : '';
          const dis = accepting ? '' : ' disabled';
          return `<label class="slot"><input type="radio" name="slot" value="${esc(value)}" data-label="${esc(day + ' ' + t.label)}" required${checked}${dis}>${esc(t.label)}</label>`;
        })
        .join('');
      const left = s.remaining > 0 && s.seats ? `<span class="left">残り${s.remaining}席</span>` : '';
      return `<h2>${esc(day)}${left}</h2><div class="times">${btns}</div>`;
    })
    .join('');
}

const field = (v, k) => esc((v && v[k]) || '');

function formFields(m, v, accepting) {
  const dis = accepting ? '' : ' disabled';
  const req = accepting ? ' required' : '';
  const radio = (name, value, text) =>
    `<label class="radio"><input type="radio" name="${esc(name)}" value="${esc(value)}"${v && v[name] === value ? ' checked' : ''}${req}${dis}>${esc(text)}</label>`;
  const extra = (m.extraQuestions || [])
    .map((q) =>
      q.type === 'text'
        ? `<label for="q-${esc(q.id)}">${esc(q.label)}</label><textarea id="q-${esc(q.id)}" name="${esc(q.id)}" rows="3" maxlength="${q.max || 300}" placeholder="${esc(q.placeholder || '')}"${req}${dis}>${field(v, q.id)}</textarea>`
        : `<fieldset><legend>${esc(q.label)}</legend>${q.options.map((o) => radio(q.id, o, o)).join('')}</fieldset>`,
    )
    .join('');
  return (
    (m.nickname
      ? `<label for="ln">お名前（ニックネームでも大丈夫です）</label><input id="ln" name="lastName" maxlength="30" autocomplete="nickname" value="${field(v, 'lastName')}"${req}${dis}>`
      : `<div class="names"><div><label for="ln">姓</label><input id="ln" name="lastName" maxlength="30" autocomplete="family-name" value="${field(v, 'lastName')}"${req}${dis}></div>` +
        `<div><label for="fn">名</label><input id="fn" name="firstName" maxlength="30" autocomplete="given-name" value="${field(v, 'firstName')}"${req}${dis}></div></div>`) +
    `<label for="em">メールアドレス</label><input id="em" name="email" type="email" maxlength="120" autocomplete="email" value="${field(v, 'email')}"${req}${dis}>` +
    (m.noTel ? '' : `<label for="tel">電話番号</label><input id="tel" name="tel" type="tel" maxlength="20" autocomplete="tel" inputmode="tel" value="${field(v, 'tel')}"${req}${dis}>`) +
    (m.adult
      ? ''
      : (m.noChildName ? '' : `<label for="kn">お子さまのお名前</label><input id="kn" name="childName" maxlength="30" value="${field(v, 'childName')}"${req}${dis}>`) +
        `<label for="birth">お子さまの生年月日</label><input id="birth" name="childBirth" type="date" min="${addYears(todayJst(), -12)}" max="${todayJst()}" value="${field(v, 'childBirth')}"${req}${dis}>`) +
    `<label for="memo">${esc(m.memoLabel || 'いま気になっていること（任意）')}</label><textarea id="memo" name="memo" rows="4" maxlength="1000" placeholder="${esc(m.memoPlaceholder || '例：ずりばいをしない、寝返りが片方だけ、片足ハイハイ など')}"${dis}>${field(v, 'memo')}</textarea>` +
    extra +
    `<fieldset><legend>MamaLimaのご利用は初めてですか？</legend>${radio('firstTime', 'yes', 'はい、初めてです')}${radio('firstTime', 'no', 'いいえ、2回目以降です')}</fieldset>` +
    `<label class="radio agree"><input type="checkbox" name="agree" value="yes"${v && v.agree ? ' checked' : ''}${req}${dis}><span><a href="${PRIVACY_URL}" target="_blank" rel="noopener">プライバシーポリシー</a>に同意して申し込みます</span></label>` +
    `<p class="after" style="text-align:left;margin-top:4px">お預かりした情報は、ご予約の対応のために使い、ご予約日から1年後に削除します。</p>` +
    `<div class="hp" aria-hidden="true"><label>ウェブサイト<input name="website" tabindex="-1" autocomplete="off"></label></div>`
  );
}

function lessonPage(m, ctx) {
  const { slots, accepting, values, error } = ctx;
  const info = [m.place, m.capacityText, m.bring, m.note].filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('');
  const open = accepting && slots.length;
  const body =
    (accepting ? '' : CLOSED_NOTE) +
    `<a href="/">‹ レッスン一覧</a><h1>${esc(m.name)}</h1>` +
    `<p class="lead">${esc(m.duration)} ／ ${esc(m.price)}</p>` +
    (info ? `<ul class="info">${info}</ul>` : '') +
    `<form method="post" action="/lesson/${esc(m.id)}">` +
    (error ? `<p class="error" role="alert">${esc(error)}</p>` : '') +
    (slots.length
      ? `<p class="lead">ご希望の日時をお選びください。</p>${slotsHtml(slots, values && values.slot, accepting)}`
      : '<p class="notice">ただいまご予約いただける日程はありません。日程が決まりしだい、公式LINEでお知らせします。</p>') +
    `<p id="selected" aria-live="polite"></p>` +
    `<div class="box">${formFields(m, values, open)}` +
    `<input type="hidden" name="rid" value="${esc((values && values.rid) || crypto.randomUUID())}">` +
    `<button class="submit"${open ? '' : ' disabled'}>${open ? 'この内容で予約する' : accepting ? 'ご予約いただける日程がありません' : '予約受付の準備中です'}</button>` +
    `<p class="after">ご予約が確定しましたら、MamaLimaからご連絡します。</p></div></form>`;
  return page(`${m.name} | MamaLima ご予約`, body);
}

function notFound() {
  return page('ページが見つかりません | MamaLima', '<h1>ページが見つかりませんでした</h1><p class="center"><a href="/">レッスン一覧へ戻る</a></p>', { status: 404 });
}

function donePage(m, b, { mailGuide = false, lineCode = null, manage = null } = {}) {
  const extra = answerLines(m, b.answers)
    .map((a) => `<li>${esc(a.label)}：${esc(a.value)}</li>`)
    .join('');
  const body =
    `<h1>ご予約ありがとうございます</h1>` +
    `<p class="lead">お会いできるのを楽しみにしています。</p>` +
    `<div class="box done"><ul>` +
    `<li><strong>${esc(m.name)}</strong></li>` +
    `<li>${esc(jpDate(b.date))} ${esc(b.time)}</li>` +
    (m.place ? `<li>${esc(m.place)}</li>` : '') +
    `<li>${esc(personName(b.lastName, b.firstName))} さま</li>${extra}</ul>` +
    `<p>${esc(m.payNote || 'お支払い方法は、MamaLimaからのご連絡でご案内します。')}</p>` +
    (mailGuide
      ? `<p>ご予約の内容と振込先を、ご入力のメールアドレス（${esc(b.email)}）にお送りします。届かないときは、迷惑メールのフォルダもご確認ください。</p>`
      : '') +
    (m.bring ? `<p>${esc(m.bring)}</p>` : '') +
    (lineCode
      ? `<div class="notice"><p><strong>LINEでもご予約のお知らせを受け取れます。</strong>公式LINEに届くメッセージのリンクを開くと、設定ができます。</p>` +
        `<p>4けたの番号をたずねられたときは、次の番号を入力してください。</p>` +
        `<p class="center" style="font-size:2em;letter-spacing:.3em"><strong>${esc(lineCode)}</strong></p>` +
        `<p class="small">番号は、この画面を閉じると表示されません。メールでのお知らせは、これまでどおり届きます。</p></div>`
      : '') +
    (manage
      ? `<p>ご予約の確認や、日時の変更・キャンセル（レッスンの3日前まで）は、<a href="/my/b/${esc(manage)}">ご予約の確認ページ</a>からできます。このページをブックマークしておくと便利です。</p>` +
        `<p>3日前を過ぎてからのご連絡や、ご相談は、<a href="${LINE_URL}" target="_blank" rel="noopener">公式LINE</a>からお気軽にどうぞ。</p>`
      : `<p>日程の変更やキャンセルは、<a href="${LINE_URL}" target="_blank" rel="noopener">公式LINE</a>からお気軽にご連絡ください。</p>`) +
    `</div><p class="center"><a href="/">レッスン一覧へ戻る</a></p>`;
  return page('ご予約ありがとうございます | MamaLima', body);
}

// 送られた内容を確認する
export function readForm(form, m) {
  const g = (k) => String(form.get(k) || '').trim();
  const v = {
    slot: g('slot'), lastName: g('lastName'), firstName: g('firstName'), email: g('email'), tel: g('tel'),
    childName: g('childName'), childAge: g('childAge'), childBirth: g('childBirth'), memo: g('memo'), firstTime: g('firstTime'),
    agree: g('agree') === 'yes', rid: g('rid'), website: g('website'), answers: {},
  };
  for (const q of m.extraQuestions || []) v[q.id] = g(q.id);
  const errors = [];
  if (!v.slot) errors.push('ご希望の日時');
  // セミナーなど：お名前はニックネーム1つだけ（姓の欄に入れ、名は空にする）
  if (m.nickname) v.firstName = '';
  if (!v.lastName || (!m.nickname && !v.firstName) || v.lastName.length > 30 || v.firstName.length > 30) errors.push('お名前');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) || v.email.length > 120) errors.push('メールアドレス');
  if (m.noTel) v.tel = '';
  else if (!/^[0-9０-９+\-－ー() ]{10,20}$/.test(v.tel)) errors.push('電話番号');
  if (m.noChildName) v.childName = '';
  if (m.adult) {
    // 大人向けの講座：お子さまの情報は預からない
    v.childName = '';
    v.childAge = '';
    v.childBirth = '';
  } else if (!m.noChildName && (!v.childName || v.childName.length > 30)) errors.push('お子さまのお名前');
  // 生年月日から月齢を出す（以前のページから送られた月齢だけの申し込みも受け付ける）
  if (m.adult) {
    // なにもしない
  } else if (v.childBirth) {
    if (validBirth(v.childBirth, todayJst())) v.childAge = ageText(v.childBirth, todayJst());
    else errors.push('お子さまの生年月日');
  } else if (!v.childAge || v.childAge.length > 20) errors.push('お子さまの生年月日');
  if (v.memo.length > 1000) errors.push(`${(m.memoLabel || 'いま気になっていること').replace(/（任意）$/, '')}（1000文字まで）`);
  for (const q of m.extraQuestions || []) {
    const ok = q.type === 'text' ? v[q.id].length > 0 && v[q.id].length <= (q.max || 300) : q.options.includes(v[q.id]);
    if (!ok) errors.push(q.label);
    else v.answers[q.id] = v[q.id];
  }
  if (v.firstTime !== 'yes' && v.firstTime !== 'no') errors.push('ご利用は初めてかどうか');
  if (!v.agree) errors.push('プライバシーポリシーへの同意');
  if (!/^[0-9a-f-]{36}$/.test(v.rid)) errors.push('ページの読み込み');
  return { v, errors };
}

// 講師への通知文（電話番号・メール・相談内容は送らず、詳細は管理画面で確認する）
export function notifyText(m, b, origin) {
  const extra = answerLines(m, b.answers)
    .map((a) => `\n${a.label}：${a.value}`)
    .join('');
  return (
    `【新しいご予約】\n${jpDate(b.date)} ${b.time}\n${m.name}\n` +
    `${personName(b.lastName, b.firstName)} さま（${b.childAge ? `お子さま ${b.childAge}・` : ''}${b.firstTime === 'yes' ? '初めて' : '2回目以降'}）${extra}\n\n` +
    `詳しくは管理画面でご確認ください。\n${origin}/admin`
  );
}

// Gmail への通知文（ご本人への返信がしやすいよう、連絡先と相談内容も入れる）
export function mailContent(m, b, origin) {
  const extra = Object.entries(b.answers || {})
    .map(([k, val]) => {
      const q = (m.extraQuestions || []).find((x) => x.id === k);
      return q ? `${q.label}：${val}\n` : '';
    })
    .join('');
  return {
    subject: `【MamaLima予約】${jpDate(b.date)} ${b.time} ${m.name}（${personName(b.lastName, b.firstName)} さま）`,
    replyTo: b.email,
    body:
      `新しいご予約が入りました。\n\n` +
      `■ レッスン：${m.name}\n■ 日時：${jpDate(b.date)} ${b.time}\n\n` +
      `お名前：${personName(b.lastName, b.firstName)} さま\nメール：${b.email}\n` +
      (b.tel ? `電話番号：${b.tel}\n` : '') +
      (b.childName ? `お子さま：${b.childName}（${b.childAge}）\n` : '') +
      `ご利用：${b.firstTime === 'yes' ? '初めて' : '2回目以降'}\n` +
      extra +
      `${(m.memoLabel || 'いま気になっていること').replace(/（任意）$/, '')}：${b.memo || '（なし）'}\n\n` +
      `このメールに返信すると、${personName(b.lastName, b.firstName)}さまへの返信になります。\n` +
      `キャンセルは管理画面から：${origin}/admin\n`,
  };
}

async function handleBooking(request, env, m, fetcher, ctx) {
  if (!sameOrigin(request)) return new Response('Forbidden', { status: 403 });
  const db = env.DB;
  const today = todayJst();
  const accepting = db ? await isAccepting(db) : false;
  const { events } = await loadEvents(fetcher);
  const bookings = db ? await confirmedBookings(db, today) : [];
  const slots = slotsFor(m, today, events, bookings);
  if (!accepting) return lessonPage(m, { slots, accepting });

  const form = await request.formData();
  const { v, errors } = readForm(form, m);
  const again = (error, status = 400) => {
    const res = lessonPage(m, { slots, accepting, values: v, error });
    return new Response(res.body, { status, headers: res.headers });
  };
  if (v.website) return again('送信できませんでした。お手数ですが、もう一度お試しください。');
  if (errors.length) return again(`入力内容をご確認ください：${errors.join('、')}`);

  // 同じ申し込みがすでに保存されていれば（二重送信）、完了画面を出す
  const prev = await findByRequestId(db, v.rid);
  if (prev) return donePage(m, { date: prev.date, time: prev.time_label, lastName: prev.last_name, firstName: prev.first_name, answers: JSON.parse(prev.answers || '{}') });

  // 選ばれた日時が、いまのカレンダーと空き状況で本当に選べるかをサーバー側で確認する
  const [date, label] = v.slot.split('|');
  const day = slots.find((s) => s.date === date);
  const t = day && day.times.find((x) => x.label === label);
  if (!t) return again('選ばれた日時は、ただいまご予約いただけません。別の日時をお選びください。');
  if (t.full) return again('選ばれた日時は、ほかの方のご予約が入りました。別の日時をお選びください。', 409);

  let rule = { type: 'teacher' };
  if (m.seated) {
    const ev = events.find((e) => m.calendar(e) && e.date === date);
    rule = { type: 'seats', cap: baseSeats(m, ev || {}) };
  }
  const booking = {
    requestId: v.rid, menuId: m.id, date, time: label, start: t.start, end: t.end,
    lastName: v.lastName, firstName: v.firstName, email: v.email, tel: v.tel, childName: v.childName, childAge: v.childAge, childBirth: v.childBirth || null,
    memo: v.memo, answers: v.answers, firstTime: v.firstTime, createdAt: new Date().toISOString(),
  };
  const ok = await insertBooking(db, booking, rule);
  if (!ok) {
    if (await findByRequestId(db, v.rid)) return donePage(m, booking);
    return again('選ばれた日時は、ほかの方のご予約が入りました。別の日時をお選びください。', 409);
  }
  // LINE通知は裏で送る（失敗しても予約は完了）
  const origin = new URL(request.url).origin;
  const saved = await findByRequestId(db, v.rid);
  const mailGuide = !!(m.transfer && (await getBankInfo(db)) && (await lastKnownGasVersion(db)) >= 2);
  // 金額・期限の記録、LINEの紐付け、配信予約の作成（どれが失敗しても予約は完了）
  let link = { state: 'none' };
  if (saved) {
    await attachCustomer(db, saved.id, saved.email, saved.created_at).catch(() => false);
    if (m.transfer) await startTransfer(db, saved.id).catch(() => false);
    link = await linkOnBooking(env, saved.id, readUid(request)).catch(() => ({ state: 'none' }));
    await scheduleBooking(db, saved.id).catch((e) => console.log('schedule failed', e && e.message));
  }
  const sending = Promise.all([
    (await svcEnabled(db, 'teacher_line')) ? notifyAdmin(env, fetcher, notifyText(m, booking, origin)) : false,
    (await svcEnabled(db, 'teacher_mail')) ? sendMail(env, fetcher, mailContent(m, booking, origin)) : false,
    saved ? addBookingToCalendar(env, fetcher, saved.id).catch(() => false) : false,
    saved && link.state === 'pending' ? sendLinkMessage(env, fetcher, saved.id, origin).catch(() => false) : false,
    saved ? processDue(env, fetcher, new Date(), { bookingId: saved.id }).catch(() => false) : false,
  ]);
  if (ctx && ctx.waitUntil) ctx.waitUntil(sending);
  else await sending;
  const done = donePage(m, booking, { mailGuide, lineCode: link.state === 'pending' ? link.code : null, manage: saved && saved.manage_token });
  // この画面（LINEの中で開いていれば、LINEの中のブラウザ）に合言葉を覚えさせる。届いたLINEのリンクを同じところで開くと、番号なしでつながる
  if (link.state === 'pending' && link.secret) done.headers.append('Set-Cookie', secretCookie(link.secret));
  return done;
}

export const DAILY_CRON = '17 18 * * *';

export default {
  // 1時間ごと：時間になった配信予約（リマインド・振込のご案内など）を送る
  // 毎日 日本時間 午前3時17分：保管期間（予約日から1年）を過ぎた予約を削除、カレンダーの登録漏れを補う、配信予約を作り直す
  async scheduled(event, env, ctx, fetcher = fetch) {
    if (!env.DB) return;
    if (event && event.cron === DAILY_CRON) {
      const { deleted } = await deleteExpired(env.DB, todayJst());
      console.log(`expired bookings deleted: ${deleted}`);
      const added = await syncCalendar(env, fetcher).catch(() => 0);
      console.log(`calendar events added: ${added}`);
      await scheduleAll(env.DB);
      return;
    }
    const r = await processDue(env, fetcher);
    console.log(`deliveries sent: ${r.sent}, failed: ${r.failed}`);
  },

  async fetch(request, env = {}, ctx, fetcher = fetch) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method;

    if (path === '/admin' || path.startsWith('/admin/')) return handleAdmin(request, env, path, fetcher);
    if (path === '/line/webhook' && method === 'POST') return handleWebhook(request, env, fetcher);
    const lk = path.match(/^\/line\/link\/([0-9a-f]{32})$/);
    if (lk && (method === 'GET' || method === 'POST')) return handleLinkPage(request, env, lk[1], new Date(), { fetcher, ctx });
    if (method === 'GET' && url.searchParams.has('pl')) return captureUid(request);
    if (path === '/my' || path.startsWith('/my/')) return handleMy(request, env, path, fetcher, ctx);

    if (method === 'POST') {
      const hit = path.match(/^\/lesson\/([a-z0-9-]+)$/);
      const m = hit && menuById(hit[1]);
      if (!m) return notFound();
      return handleBooking(request, env, m, fetcher, ctx);
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
    }
    const accepting = env.DB ? await isAccepting(env.DB) : false;
    if (path === '/') return listPage(accepting);
    const hit = path.match(/^\/lesson\/([a-z0-9-]+)$/);
    const m = hit && menuById(hit[1]);
    if (!m) return notFound();
    const { events, source } = await loadEvents(fetcher);
    const today = todayJst();
    const bookings = env.DB ? await confirmedBookings(env.DB, today) : [];
    const res = lessonPage(m, { slots: slotsFor(m, today, events, bookings), accepting });
    res.headers.set('X-Calendar-Source', source);
    return res;
  },
};

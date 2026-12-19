// 顧客管理（管理画面 /admin/customers）
//  ・お客さま（メールアドレスごと）の一覧と、ご予約の履歴・お子さまの今の月齢・メモ
//  ・予約が1年間なくなると、予約データと一緒にメモも自動で消える（db.js deleteExpired）

import { menuById, todayJst } from './menus.js';
import { esc, jpDate, personName } from './ui.js';
import { yen } from './payment.js';
import { ageText } from './age.js';

export const NOTE_MAX = 1000;
const ymd = (d) => `${d.slice(0, 4)}年${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;

// 予約からお客さまごとの情報をまとめる
function summarize(c, bookings, today, lineEmails) {
  const mine = bookings.filter((b) => b.customer_id === c.id).sort((a, b) => a.date.localeCompare(b.date) || a.start_min - b.start_min || a.id - b.id);
  const latest = mine[mine.length - 1] || {};
  const confirmed = mine.filter((b) => b.status === 'confirmed');
  const named = [...mine].reverse().find((b) => b.first_name) || latest;
  const kids = new Map();
  for (const b of mine) {
    const k = (b.child_name || '').trim();
    if (!k) continue;
    const prev = kids.get(k) || {};
    kids.set(k, { name: k, birth: b.child_birth || prev.birth || '', ageAt: b.child_age || prev.ageAt, ageDate: b.date });
  }
  const children = [...kids.values()].map((k) => ({
    ...k,
    now: k.birth ? ageText(k.birth, today) : '',
  }));
  return {
    ...c,
    // セミナーはニックネーム・電話番号なしで申し込めるので、姓名や電話番号のある直近の予約を優先する
    name: personName(named.last_name, named.first_name),
    tel: ([...mine].reverse().find((b) => b.tel) || {}).tel || '',
    bookings: mine,
    children,
    visits: confirmed.filter((b) => b.date < today).length,
    next: confirmed.find((b) => b.date >= today) || null,
    last: [...confirmed].reverse().find((b) => b.date < today) || null,
    cancels: mine.filter((b) => b.status === 'cancelled').length,
    paid: mine.filter((b) => b.paid_at && b.amount > 0).reduce((s, b) => s + b.amount, 0),
    line: lineEmails.has(c.email),
  };
}

const kidText = (k) => (k.now ? `${k.name}（今 ${k.now}）` : `${k.name}${k.ageAt ? `（${Number(k.ageDate.slice(5, 7))}/${Number(k.ageDate.slice(8, 10))}時点 ${k.ageAt}）` : ''}`);

async function loadAll(db, where = '', binds = []) {
  const { results: customers } = await db.prepare(`SELECT * FROM customers ${where}`).bind(...binds).all();
  const ids = customers.map((c) => c.id);
  if (!ids.length) return { customers, bookings: [], lineEmails: new Set() };
  const { results: bookings } = await db
    .prepare(`SELECT * FROM bookings WHERE customer_id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all();
  const { results: links } = await db.prepare('SELECT DISTINCT email FROM line_links').all();
  return { customers, bookings, lineEmails: new Set(links.map((l) => l.email)) };
}

export async function customersPage(env, url, shell, flash) {
  const today = todayJst();
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 50);
  const { customers, bookings, lineEmails } = await loadAll(env.DB);
  let list = customers.map((c) => summarize(c, bookings, today, lineEmails)).filter((c) => c.bookings.length);
  if (q) {
    const n = q.toLowerCase().replace(/[\s-]/g, '');
    list = list.filter((c) =>
      [c.name, c.email, c.tel, ...c.children.map((k) => k.name)].some((v) => String(v || '').toLowerCase().replace(/[\s-]/g, '').includes(n)),
    );
  }
  // これからご予約のある方 → 最近来られた方 の順
  list.sort((a, b) => {
    if (a.next && b.next) return a.next.date.localeCompare(b.next.date);
    if (a.next || b.next) return a.next ? -1 : 1;
    return ((b.last && b.last.date) || '').localeCompare((a.last && a.last.date) || '');
  });
  const item = (c) => {
    const tags = [
      c.visits === 0 && !c.next ? '' : c.visits === 0 ? '初めて' : `${c.visits}回`,
      c.line ? 'LINE' : '',
      c.note ? 'メモあり' : '',
    ].filter(Boolean);
    const when = c.next ? `次回 ${jpDate(c.next.date)}` : c.last ? `前回 ${jpDate(c.last.date)}` : 'キャンセルのみ';
    return (
      `<a class="menu" href="/admin/customers/${c.id}"><strong>${esc(c.name)} さま${tags.map((t) => ` <b class="tag" style="font-weight:normal">${esc(t)}</b>`).join('')}</strong>` +
      `<span>${esc(c.children.map(kidText).join('、'))}<br>${esc(when)}　›</span></a>`
    );
  };
  const inner =
    `<form method="get" action="/admin/customers" class="row" style="gap:8px;margin-bottom:14px">` +
    `<input name="q" value="${esc(q)}" placeholder="お名前・お子さまのお名前・電話・メール" aria-label="さがす" style="flex:1;min-width:0">` +
    `<button class="small-btn">さがす</button></form>` +
    `<p class="small muted">${q ? `「${esc(q)}」で ${list.length}人` : `${list.length}人`}（ご予約から1年たつと、予約データとメモは自動で消えます）</p>` +
    (list.length ? list.map(item).join('') : `<p class="center">${q ? '見つかりませんでした。' : 'まだお客さまの記録はありません。'}</p>`);
  return shell('/admin/customers', '顧客', inner, flash);
}

const BSTATE = (b, today) => (b.status === 'cancelled' ? 'キャンセル' : b.date < today ? '来られた' : 'ご予約中');

export async function customerPage(env, idStr, shell, flash) {
  const today = todayJst();
  const id = Number(idStr);
  const { customers, bookings, lineEmails } = await loadAll(env.DB, 'WHERE id = ?1', [id]);
  if (!customers.length) return null;
  const c = summarize(customers[0], bookings, today, lineEmails);
  const hist = [...c.bookings]
    .reverse()
    .map((b) => {
      const m = menuById(b.menu_id);
      const money = b.amount > 0 ? `　${yen(b.amount)}${b.paid_at ? '（入金済み）' : b.status === 'cancelled' ? '' : '（未入金）'}` : '';
      return (
        `<tr${b.status === 'cancelled' ? ' class="muted"' : ''}><td>${esc(jpDate(b.date))}<br><span class="small">${esc(b.time_label)}</span></td>` +
        `<td>${esc(m ? m.name : b.menu_id)}<br><span class="small">${esc(BSTATE(b, today))}${esc(money)}${b.changed_at ? '・日時変更あり' : ''}</span></td></tr>`
      );
    })
    .join('');
  const inner =
    `<p><a href="/admin/customers">‹ 顧客の一覧へ</a></p>` +
    `<div class="card"><dl>` +
    `<dt>お名前</dt><dd>${esc(c.name)} さま</dd>` +
    `<dt>お子さま</dt><dd>${c.children.map((k) => esc(kidText(k)) + (k.birth ? `<br><span class="small muted">生年月日 ${esc(ymd(k.birth))}</span>` : '')).join('<br>') || '—'}</dd>` +
    (c.tel ? `<dt>電話番号</dt><dd><a href="tel:${esc(c.tel)}">${esc(c.tel)}</a></dd>` : '') +
    `<dt>メール</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>` +
    `<dt>LINE</dt><dd>${c.line ? '連携済み' : '—'}</dd>` +
    `<dt>来られた回数</dt><dd>${c.visits}回${c.cancels ? `（キャンセル ${c.cancels}回）` : ''}</dd>` +
    (c.next ? `<dt>次のご予約</dt><dd>${esc(jpDate(c.next.date))} ${esc(c.next.time_label)}</dd>` : '') +
    (c.paid ? `<dt>お支払い合計</dt><dd>${esc(yen(c.paid))}<span class="small muted">（振込で入金済みの分）</span></dd>` : '') +
    `</dl></div>` +
    `<h2>メモ</h2>` +
    `<form method="post" action="/admin/customers/note" class="box"><input type="hidden" name="id" value="${c.id}">` +
    `<textarea name="note" rows="5" maxlength="${NOTE_MAX}" aria-label="メモ" placeholder="例：きょうだい一緒に来られることが多い／午前の枠をご希望">${esc(c.note)}</textarea>` +
    `<p class="small muted">お客さまには見えません。発達やご相談に関することは、必要なことだけを短く書いてください。最後のご予約から1年たつと自動で消えます。</p>` +
    `<button class="small-btn">メモを保存</button></form>` +
    `<h2>ご予約の履歴</h2>` +
    `<table class="list"><tbody>${hist}</tbody></table>`;
  return shell('/admin/customers', `${c.name} さま`, inner, flash);
}

export async function saveNote(db, id, note) {
  const text = String(note || '').replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX);
  const res = await db.prepare('UPDATE customers SET note = ?2 WHERE id = ?1').bind(id, text).run();
  return (res.meta && res.meta.changes) === 1;
}

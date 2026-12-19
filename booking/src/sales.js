// 売上管理（管理画面 /admin/sales）
//  ・レッスン日の月ごとに：振込の入金済み／未入金、当日払いの予定（料金表からの目安）
//  ・CSVの書き出し（電話番号・メール・ご相談の内容は入れない）
//  ・予約データは1年で消えるため、確定申告などにはCSVを毎月保存しておく

import { menus, menuById, todayJst } from './menus.js';
import { esc, jpDate, personName } from './ui.js';
import { yen } from './payment.js';

const monthOk = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
const addMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const lastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);

// 振込ではないレッスンの、当日のお支払いの目安（料金表の最初の金額）
export function cashPrice(m) {
  if (!m || m.transfer) return null;
  const hit = String(m.price || '').match(/([\d,]+)\s*円/);
  return hit ? Number(hit[1].replace(/,/g, '')) : 0;
}

// 1件ずつの「お支払いの状態」
export function payOf(b, today = todayJst()) {
  const m = menuById(b.menu_id);
  if (b.amount > 0) {
    if (b.status === 'cancelled') return { kind: b.paid_at ? 'refund' : 'none', method: '振込', amount: b.amount };
    if (b.paid_at) return { kind: 'paid', method: '振込', amount: b.amount };
    return { kind: 'unpaid', method: '振込', amount: b.amount, late: !!(b.pay_due && b.pay_due < today) };
  }
  if (b.status === 'cancelled') return { kind: 'none', method: '', amount: 0 };
  const cash = cashPrice(m);
  if (cash) return { kind: 'cash', method: '当日', amount: cash };
  return { kind: 'free', method: '', amount: 0 };
}

async function monthRows(db, ym) {
  const { results } = await db
    .prepare('SELECT * FROM bookings WHERE date >= ?1 AND date <= ?2 ORDER BY date, start_min, id')
    .bind(`${ym}-01`, lastDay(ym))
    .all();
  return results;
}

export function summarize(rows, today = todayJst()) {
  const by = new Map();
  const total = { count: 0, paid: 0, unpaid: 0, cash: 0, refund: 0 };
  for (const b of rows) {
    const p = payOf(b, today);
    if (!by.has(b.menu_id)) by.set(b.menu_id, { count: 0, paid: 0, unpaid: 0, cash: 0 });
    const s = by.get(b.menu_id);
    if (b.status === 'confirmed') {
      s.count++;
      total.count++;
    }
    if (p.kind === 'paid' || p.kind === 'unpaid' || p.kind === 'cash') {
      s[p.kind] += p.amount;
      total[p.kind] += p.amount;
    }
    if (p.kind === 'refund') total.refund += p.amount;
  }
  const order = menus.map((m) => m.id);
  const lessons = [...by.entries()]
    .filter(([, s]) => s.count || s.paid || s.unpaid || s.cash)
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([id, s]) => ({ id, name: (menuById(id) || { name: id }).name, ...s }));
  return { total, lessons };
}

const tile = (label, value, note = '') =>
  `<div class="card" style="flex:1 1 140px;margin:0;text-align:center"><div class="small muted">${esc(label)}</div>` +
  `<div style="font-size:22px;font-weight:bold;margin:4px 0">${esc(yen(value))}</div>${note ? `<div class="small muted">${esc(note)}</div>` : ''}</div>`;

export async function salesPage(env, url, shell, flash) {
  const today = todayJst();
  const ymParam = url.searchParams.get('month');
  const ym = monthOk(ymParam) ? ymParam : today.slice(0, 7);
  const rows = await monthRows(env.DB, ym);
  const { total, lessons } = summarize(rows, today);
  const label = `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;
  const nav =
    `<div class="row" style="justify-content:space-between;margin-bottom:14px">` +
    `<a href="/admin/sales?month=${addMonth(ym, -1)}">‹ 前の月</a><strong>${esc(label)}</strong><a href="/admin/sales?month=${addMonth(ym, 1)}">次の月 ›</a></div>`;
  const tiles =
    `<div class="row" style="gap:10px;flex-wrap:wrap;align-items:stretch">` +
    tile('入金済み（振込）', total.paid) +
    tile('未入金（振込）', total.unpaid) +
    tile('当日払いの予定', total.cash, '料金表からの目安') +
    tile('合計の見込み', total.paid + total.unpaid + total.cash) +
    `</div>`;
  const table = lessons.length
    ? `<h2>レッスンごと</h2><table class="list"><thead><tr><th>レッスン</th><th style="white-space:nowrap">件</th><th style="white-space:nowrap">入金済</th><th style="white-space:nowrap">未入金</th><th style="white-space:nowrap">当日</th></tr></thead><tbody>` +
      lessons
        .map((l) => `<tr><td>${esc(l.name)}</td><td>${l.count}</td>${[l.paid, l.unpaid, l.cash].map((v) => `<td style="white-space:nowrap;text-align:right">${v ? esc(v.toLocaleString('ja-JP')) : '—'}</td>`).join('')}</tr>`)
        .join('') +
      `</tbody></table><p class="small muted">金額の単位は円です。当日払いは料金表からの目安です。</p>`
    : '<p class="center">この月のご予約はありません。</p>';
  const unpaid = rows.filter((b) => payOf(b, today).kind === 'unpaid');
  const refunds = rows.filter((b) => payOf(b, today).kind === 'refund');
  const who = (b) => {
    const m = menuById(b.menu_id);
    const name = `${personName(b.last_name, b.first_name)} さま`;
    return `${esc(jpDate(b.date))}　${esc(m ? m.name : b.menu_id)}　${b.customer_id ? `<a href="/admin/customers/${b.customer_id}">${esc(name)}</a>` : esc(name)}　${esc(yen(b.amount))}`;
  };
  const unpaidHtml = unpaid.length
    ? `<h2>未入金のご予約</h2><ul class="small">${unpaid
        .map((b) => `<li>${who(b)}（期限 ${esc(b.pay_due ? jpDate(b.pay_due) : '—')}${b.pay_due && b.pay_due < today ? '・期限を過ぎています' : ''}）</li>`)
        .join('')}</ul><p class="small muted">入金を確認したら、予約一覧の「入金済みにする」を押してください。</p>`
    : '';
  const refundHtml = refunds.length
    ? `<h2>キャンセルされた入金済みのご予約</h2><ul class="small">${refunds.map((b) => `<li>${who(b)}</li>`).join('')}</ul>` +
      `<p class="small muted">ご返金などの対応がお済みか、ご確認ください（売上の合計には入れていません）。</p>`
    : '';
  const inner =
    nav +
    tiles +
    `<p class="small muted">レッスンの日の月で集計しています。キャンセルされたご予約は入れていません。</p>` +
    table +
    unpaidHtml +
    refundHtml +
    `<h2>書き出し</h2><p><a class="small-btn" style="text-decoration:none;display:inline-block" href="/admin/sales.csv?month=${ym}" download>${esc(label)}のCSVをダウンロード</a></p>` +
    `<p class="small muted">ご予約のデータは、レッスンの日から1年たつと自動で消えます。確定申告などに使う場合は、毎月CSVを保存しておくと安心です。CSVには、電話番号・メールアドレス・ご相談の内容は入りません。</p>`;
  return shell('/admin/sales', '売上', inner, flash);
}

const STATE = { paid: '入金済み', unpaid: '未入金', cash: '当日払い（目安）', free: '無料', refund: 'キャンセル（入金済み）', none: 'キャンセル' };
const csvCell = (v) => {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // 表計算ソフトで式として動かないように
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function salesCsv(env, url) {
  const today = todayJst();
  const ymParam = url.searchParams.get('month');
  const ym = monthOk(ymParam) ? ymParam : today.slice(0, 7);
  const rows = await monthRows(env.DB, ym);
  const head = ['レッスン日', '時間', 'レッスン', 'お名前', 'ご予約の状態', 'お支払い方法', '金額', 'お支払いの状態', '入金を確認した日'];
  const lines = rows.map((b) => {
    const p = payOf(b, today);
    const m = menuById(b.menu_id);
    return [
      b.date, b.time_label, m ? m.name : b.menu_id, `${personName(b.last_name, b.first_name)}`,
      b.status === 'cancelled' ? 'キャンセル' : 'ご予約',
      p.method, p.amount || 0, STATE[p.kind] || '',
      b.paid_at ? todayJst(new Date(b.paid_at)) : '',
    ];
  });
  const body = '﻿' + [head, ...lines].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="mamalima-sales-${ym}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

// MamaLima 予約ページ（試作 Ver.3）
// Ver.2（引き継ぎ時の worker.mjs）をもとに、ファイル分割・文字の安全処理・
// 日付の自動表記・404ページ・テストを追加したものです。
// まだ予約の受付・保存はしません（フォームは無効化されています）。

import { menus, slotsFor, todayJst, fallbackEvents, CALENDAR_URL } from './menus.js';

// ホームページのカレンダーを読む（5分間キャッシュ）。読めなければ公開時点のコピーを使う。
export async function loadEvents(fetcher = fetch) {
  try {
    const res = await fetcher(CALENDAR_URL, { cf: { cacheTtl: 300, cacheEverything: true }, signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) return { events: data, source: 'live' };
    }
  } catch (e) {
    // 読めなかったときは下のコピーを使う
  }
  return { events: fallbackEvents, source: 'fallback' };
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// '2026-12-16' → '12月16日（水）'（曜日は日付から自動計算）
export function jpDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}月${d}日（${WEEK[w]}）`;
}

const css = `
/* 色はホームページ（css/style.css）と同じ */
:root{--paper:#fffdf9;--beige:#faf7f2;--accent:#c9968a;--rose:#9d5948;--text:#5e554e;--soft:#857a72;--line:#e6d8d0;--pink:#f2dcd6}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--text);font:16px/1.8 "Noto Sans JP",system-ui,"Hiragino Sans","Yu Gothic",sans-serif}
main{max-width:620px;margin:auto;padding:16px 16px 40px}
header{text-align:center;padding:20px 0 18px}
.brand{font:36px Georgia,serif;color:var(--rose);letter-spacing:2px;text-decoration:none}
header p{font-size:13px;margin:4px 0 0}
h1{text-align:center;font-family:"Zen Maru Gothic","Noto Sans JP",sans-serif;font-size:24px;line-height:1.5;margin:22px 0 10px}
h2{font-family:"Zen Maru Gothic","Noto Sans JP",sans-serif;border-left:4px solid var(--accent);padding-left:12px;font-size:19px;margin:26px 0 12px}
.center{text-align:center}
.lead{text-align:center;font-size:15px;margin:0 0 4px}
.notice{background:var(--pink);color:#8a5850;padding:10px 12px;border-radius:8px;font-size:13px}
.times{display:flex;gap:12px;flex-wrap:wrap}
.slot{min-width:150px;padding:14px 18px;background:#fff;border:1px solid var(--line);border-radius:14px;color:var(--text);font:inherit;font-size:18px;cursor:pointer}
.slot small{display:block;font-size:12px;line-height:1.2}.slot:disabled{background:#f3f0ea;color:#9a8f88;cursor:not-allowed}.left{margin-left:10px;font-size:13px;font-weight:400;color:var(--rose)}.slot[aria-pressed=true]{background:var(--accent);color:#fff;border-color:var(--accent)}
.slot:focus-visible,.menu:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
#selected{text-align:center;font-weight:600;min-height:1.8em;margin-top:18px}
form{background:var(--beige);border:1px solid var(--line);border-radius:20px;padding:22px;margin-top:20px}
label,legend{display:block;margin:15px 0 5px;padding:0}
fieldset{border:0;margin:0;padding:0}
input,textarea{width:100%;border:1px solid var(--line);background:#fff;border-radius:10px;padding:13px;font:inherit;color:var(--text)}
.names{display:flex;gap:12px}.names>div{flex:1;min-width:0}
.radio{display:flex;align-items:center;gap:10px;margin:8px 0;font-size:17px}
.radio{cursor:pointer}.radio input{appearance:none;-webkit-appearance:none;flex:none;width:28px;height:28px;margin:0;padding:0;border:2px solid #9a8f88;border-radius:50%;background:#fff;display:grid;place-content:center;cursor:pointer}.radio input::before{content:'';width:14px;height:14px;border-radius:50%;background:var(--accent);transform:scale(0);transition:transform .15s}.radio input:checked{border-color:var(--accent)}.radio input:checked::before{transform:scale(1)}.radio input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.submit{width:100%;border:0;border-radius:30px;padding:16px;margin-top:24px;background:var(--accent);color:#fff;font:inherit;font-size:17px}
.after{text-align:center;font-size:13px;margin-top:14px}
.menu{display:block;text-decoration:none;color:inherit;border:1px solid var(--line);background:#fff;border-radius:14px;padding:18px;margin:12px 0}
.menu span{display:block;font-size:14px;color:var(--soft)}
.info{list-style:none;padding:0;margin:0 0 6px;text-align:center;font-size:14px;color:var(--soft)}
a{color:var(--rose)}
footer{text-align:center;font-size:12px;margin-top:28px}
`;

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;600&family=Zen+Maru+Gothic:wght@500;700&display=swap" rel="stylesheet"><style>${css}</style></head><body><main><header><a class="brand" href="/">MamaLima</a><p>赤ちゃんの育ちに寄り添う場所</p></header><p class="notice">試作画面です。実際の予約・個人情報の入力はまだできません。</p>${body}<footer>© MamaLima</footer></main><script>${script}</script></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=UTF-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
    },
  });
}

// 時間ボタンを押すと選択状態にする（1つだけ選べる）
const script = `document.querySelectorAll('.slot').forEach(function(b){b.addEventListener('click',function(){document.querySelectorAll('.slot').forEach(function(x){x.setAttribute('aria-pressed','false')});b.setAttribute('aria-pressed','true');document.getElementById('selected').textContent='選択中：'+b.dataset.label;});});`;

function listPage() {
  const items = menus
    .map((m) => `<a class="menu" href="/lesson/${esc(m.id)}"><strong>${esc(m.name)}</strong><span>${esc(m.price)}　›</span></a>`)
    .join('');
  return page('MamaLima ご予約', `<h1>レッスンのご予約</h1><p class="lead">ご希望のレッスンをお選びください。</p>${items}`);
}

function slotsHtml(slots) {
  return slots
    .map((s) => {
      const day = jpDate(s.date);
      const btns = s.times
        .map((t) =>
          t.full
            ? `<button type="button" class="slot" disabled>${esc(t.label)}<small>満席</small></button>`
            : `<button type="button" class="slot" aria-pressed="false" data-label="${esc(day + ' ' + t.label)}">${esc(t.label)}</button>`,
        )
        .join('');
      const left = s.remaining > 0 ? `<span class="left">残り${s.remaining}席</span>` : '';
      return `<h2>${esc(day)}${left}</h2><div class="times">${btns}</div>`;
    })
    .join('');
}

function formHtml(m) {
  const extra = (m.extraQuestions || [])
    .map(
      (q) =>
        `<fieldset><legend>${esc(q.label)}</legend>${q.options
          .map((o) => `<label class="radio"><input type="radio" name="${esc(q.id)}">${esc(o)}</label>`)
          .join('')}</fieldset>`,
    )
    .join('');
  return `<form onsubmit="return false"><div class="names"><div><label for="ln">姓</label><input id="ln" disabled></div><div><label for="fn">名</label><input id="fn" disabled></div></div><label for="em">メールアドレス</label><input id="em" type="email" disabled><label for="tel">電話番号</label><input id="tel" type="tel" disabled><label for="kn">お子さまのお名前</label><input id="kn" disabled><label for="age">お子さまの月齢</label><input id="age" disabled placeholder="例：7ヶ月"><label for="memo">いま気になっていること（任意）</label><textarea id="memo" rows="4" disabled placeholder="例：ずりばいをしない、寝返りが片方だけ、片足ハイハイ など"></textarea>${extra}<fieldset><legend>MamaLimaのご利用は初めてですか？</legend><label class="radio"><input type="radio" name="first">はい、初めてです</label><label class="radio"><input type="radio" name="first">いいえ、2回目以降です</label></fieldset><button class="submit" disabled>予約受付の準備中です</button><p class="after">ご予約が確定しましたら、ご案内をお送りします。</p></form>`;
}

function lessonPage(m, today, events) {
  const info = [m.place, m.capacity, m.bring, m.note].filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('');
  const slots = slotsHtml(slotsFor(m, today, events));
  const body =
    `<a href="/">‹ レッスン一覧</a><h1>${esc(m.name)}</h1>` +
    `<p class="lead">${esc(m.duration)} ／ ${esc(m.price)}</p>` +
    (info ? `<ul class="info">${info}</ul>` : '') +
    (slots
      ? `<p class="lead">ご希望の日時をお選びください。</p>${slots}`
      : '<p class="notice">ただいまご予約いただける日程はありません。日程が決まりしだい、公式LINEでお知らせします。</p>') +
    `<p id="selected" aria-live="polite"></p>${formHtml(m)}`;
  return page(`${m.name} | MamaLima ご予約`, body);
}

function notFound() {
  return page('ページが見つかりません | MamaLima', '<h1>ページが見つかりませんでした</h1><p class="center"><a href="/">レッスン一覧へ戻る</a></p>', 404);
}

export default {
  async fetch(request, env, ctx, fetcher = fetch) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/') return listPage();
    const hit = path.match(/^\/lesson\/([a-z0-9-]+)$/);
    const m = hit && menus.find((x) => x.id === hit[1]);
    if (!m) return notFound();
    const { events, source } = await loadEvents(fetcher);
    const res = lessonPage(m, todayJst(), events);
    res.headers.set('X-Calendar-Source', source);
    return res;
  },
};

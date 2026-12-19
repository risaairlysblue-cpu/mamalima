// 画面の共通部品（色・文字・ページの外枠）

export const LINE_URL = 'https://hpjouynr.autosns.app/line';
export const BASE_URL = 'https://mamalima-booking.risa-airlys-blue.workers.dev';
export const PRIVACY_URL = 'https://risaairlysblue-cpu.github.io/mamalima/privacy.html';

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// '2026-12-16' → '12月16日（水）'（曜日は日付から自動計算）
export function jpDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}月${d}日（${WEEK[w]}）`;
}

// 別のサイトから勝手に送信されていないかを確認する
export function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  return !!origin && origin === new URL(request.url).origin;
}

const css = `
/* 色はホームページ（css/style.css）と同じ */
:root{--paper:#fffdf9;--beige:#faf7f2;--accent:#c9968a;--rose:#9d5948;--text:#5e554e;--soft:#857a72;--line:#e6d8d0;--pink:#f2dcd6}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--text);font:16px/1.8 "Noto Sans JP",system-ui,"Hiragino Sans","Yu Gothic",sans-serif}
main{max-width:620px;margin:auto;padding:16px 16px 40px}
main.wide{max-width:900px}
header{text-align:center;padding:20px 0 18px}
.brand{font:36px Georgia,serif;color:var(--rose);letter-spacing:2px;text-decoration:none}
header p{font-size:13px;margin:4px 0 0}
h1{text-align:center;font-family:"Zen Maru Gothic","Noto Sans JP",sans-serif;font-size:24px;line-height:1.5;margin:22px 0 10px}
h2{font-family:"Zen Maru Gothic","Noto Sans JP",sans-serif;border-left:4px solid var(--accent);padding-left:12px;font-size:19px;margin:26px 0 12px}
.center{text-align:center}
.lead{text-align:center;font-size:15px;margin:0 0 4px}
.notice{background:var(--pink);color:#8a5850;padding:10px 12px;border-radius:8px;font-size:13px}
.error{background:#fff;border:2px solid var(--rose);color:var(--rose);padding:12px 14px;border-radius:10px;font-weight:600}
.times{display:flex;gap:12px;flex-wrap:wrap}
.slot{position:relative;display:inline-block;min-width:150px;padding:14px 18px;background:#fff;border:1px solid var(--line);border-radius:14px;color:var(--text);font-size:18px;text-align:center;cursor:pointer}
.slot input{position:absolute;opacity:0;width:1px;height:1px;margin:0}
.slot:has(input:checked){background:var(--accent);color:#fff;border-color:var(--accent)}
.slot:has(input:focus-visible){outline:3px solid var(--accent);outline-offset:2px}
.slot.full{background:#f3f0ea;color:#9a8f88;cursor:not-allowed}
.slot small{display:block;font-size:12px;line-height:1.2}
.left{margin-left:10px;font-size:13px;font-weight:400;color:var(--rose)}
.menu:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
#selected{text-align:center;font-weight:600;min-height:1.8em;margin-top:18px}
form{margin:0}
.box{background:var(--beige);border:1px solid var(--line);border-radius:20px;padding:22px;margin-top:20px}
label,legend{display:block;margin:15px 0 5px;padding:0}
fieldset{border:0;margin:0;padding:0}
input,textarea,select{width:100%;border:1px solid var(--line);background:#fff;border-radius:10px;padding:13px;font:inherit;color:var(--text)}
.names{display:flex;gap:12px}.names>div{flex:1;min-width:0}
.radio{display:flex;align-items:center;gap:10px;margin:8px 0;font-size:17px;cursor:pointer}
.radio input{appearance:none;-webkit-appearance:none;flex:none;width:28px;height:28px;margin:0;padding:0;border:2px solid #9a8f88;border-radius:50%;background:#fff;display:grid;place-content:center;cursor:pointer}
.radio input::before{content:'';width:14px;height:14px;border-radius:50%;background:var(--accent);transform:scale(0);transition:transform .15s}
.radio input:checked{border-color:var(--accent)}.radio input:checked::before{transform:scale(1)}
.radio input:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.agree{font-size:15px;margin-top:22px}.agree input{border-radius:6px}.agree input::before{border-radius:3px}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.submit,.btn{width:100%;border:0;border-radius:30px;padding:16px;margin-top:24px;background:var(--accent);color:#fff;font:inherit;font-size:17px;cursor:pointer}
.submit:disabled{opacity:.75;cursor:not-allowed}
.after{text-align:center;font-size:13px;margin-top:14px}
.done ul{list-style:none;padding:0;margin:0 0 10px}.done li{margin:4px 0}
.menu{display:block;text-decoration:none;color:inherit;border:1px solid var(--line);background:#fff;border-radius:14px;padding:18px;margin:12px 0}
.menu span{display:block;font-size:14px;color:var(--soft)}
.info{list-style:none;padding:0;margin:0 0 6px;text-align:center;font-size:14px;color:var(--soft)}
a{color:var(--rose)}
footer{text-align:center;font-size:12px;margin-top:28px}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin:10px 0;font-size:15px}
.card.cancelled{opacity:.55}
.card dl{display:grid;grid-template-columns:7.5em 1fr;gap:2px 10px;margin:8px 0 0}.card dt{color:var(--soft)}.card dd{margin:0;overflow-wrap:anywhere}
.card .head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-weight:600}
.small-btn{border:1px solid var(--rose);background:#fff;color:var(--rose);border-radius:20px;padding:6px 16px;font:inherit;font-size:14px;cursor:pointer}
.row{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.nav{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin:0 0 8px}.nav a{padding:6px 14px;border-radius:20px;border:1px solid var(--line);background:#fff;text-decoration:none;font-size:14px}.nav a.on{background:var(--accent);border-color:var(--accent);color:#fff}
.small{font-size:13px}.muted{color:var(--soft)}
.check{display:flex;align-items:center;gap:8px;margin:6px 0}.check input{width:auto}
.ph{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}.ph code{background:var(--beige);border:1px solid var(--line);border-radius:8px;padding:0 8px;font-size:13px}
table.list{width:100%;border-collapse:collapse;font-size:14px}table.list td,table.list th{border-bottom:1px solid var(--line);padding:8px 6px;text-align:left;vertical-align:top}
.tag{display:inline-block;background:var(--pink);color:#8a5850;border-radius:12px;padding:0 10px;font-size:13px}
`;

const script = `document.querySelectorAll('input[name=slot]').forEach(function(r){r.addEventListener('change',function(){document.getElementById('selected').textContent='選択中：'+r.dataset.label;});var c=document.querySelector('input[name=slot]:checked');if(c)document.getElementById('selected').textContent='選択中：'+c.dataset.label;});document.querySelectorAll('form[data-confirm]').forEach(function(f){f.addEventListener('submit',function(e){if(!confirm(f.dataset.confirm))e.preventDefault();});});document.querySelectorAll('form[method=post]').forEach(function(f){f.addEventListener('submit',function(e){if(e.defaultPrevented)return;var b=f.querySelector('.submit');if(b){setTimeout(function(){b.disabled=true;b.textContent='送信しています…';},0);}});});`;

export function page(title, body, { status = 200, wide = false, headers = {} } = {}) {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;600&family=Zen+Maru+Gothic:wght@500;700&display=swap" rel="stylesheet"><style>${css}</style></head><body><main${wide ? ' class="wide"' : ''}><header><a class="brand" href="/">MamaLima</a><p>赤ちゃんの育ちに寄り添う場所</p></header>${body}<footer>© MamaLima</footer></main><script>${script}</script></body></html>`;
  return new Response(html, {
    status: typeof status === 'number' ? status : 200,
    headers: {
      'Content-Type': 'text/html; charset=UTF-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      ...headers,
    },
  });
}

// お名前の表示（ニックネームだけの申し込みでは名が空なので、余分な空白を入れない）
export function personName(last, first) {
  return [last, first].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
}

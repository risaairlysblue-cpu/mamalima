// 日程（ホームページの data/events.json）を管理画面から編集する
//  ・編集は「下書き」（データベースの設定 schedule_draft）に保存する。お客さまにはまだ見えない
//  ・「ホームページに公開」を押したときだけ、GitHub の data/events.json を書きかえる
//    （GitHub に履歴が残るので、前の状態に戻せる）
//  ・予約が入っている日程を消す／時間を変えるときは止める（二重予約・予約の取り違えを防ぐ）
// GitHub の鍵は Workers Secrets の GITHUB_TOKEN（ソースには書かない）。

import { menus, CALENDAR_URL, parseRange, todayJst } from './menus.js';
import { getSetting, setSetting } from './db.js';

export const GH_REPO = 'risaairlysblue-cpu/mamalima';
export const GH_PATH = 'data/events.json';
const DEFAULT_BRANCH = 'claude/wix-hp-rebuild-jxtcmb';
const LINE = 'https://hpjouynr.autosns.app/line';

export const KINDS = {
  private: { label: '個別レッスン', sessions: true, defaults: { title: '個別レッスン', sessions: [{ time: 'AM 10:00〜11:30' }, { time: 'PM 13:00〜14:30' }], price: 12000, note: '90分／無料発達相談30分もあります' } },
  group: { label: 'グループレッスン', defaults: { title: 'グループレッスン', time: '10:00〜11:30', place: '講師自宅', price: 6000, capacity: 4, remaining: 4, applyUrl: 'lessons/group.html', applyLabel: 'グループレッスンを見る →', lineUrl: LINE } },
  nukumori: { label: 'ぬくもり発達相談会', defaults: { title: '地域子育て支援「ぬくもり」発達相談会', time: '10:30〜12:00', place: '', price: 1000, capacity: 4, remaining: 4, applyUrl: 'nukumori.html#apply', applyLabel: 'このイベントに申し込む →', lineUrl: LINE } },
  aroma: { label: 'アロマ認定講師講座', defaults: { title: 'ベビー・キッズアロマ認定講師講座', time: 'AM 10:00〜12:00', price: 34100, applyUrl: 'aroma.html#form', applyLabel: 'この日を予約する →' } },
  school: { label: '出張レッスン', defaults: { title: '幼稚園出張レッスン', time: 'AM' } },
  seminar: { label: 'オンラインセミナー', defaults: { title: '子育ての土台づくりセミナー', time: '21:00〜22:30', place: 'オンライン（Zoom）', price: 0, note: '無料・顔出しなし／0〜3歳のお子さんのママ向け' } },
  collab: { label: 'コラボ・イベント', defaults: { title: '', time: '10:00〜11:30', place: '', price: null, note: '' } },
};

export const ghReady = (env) => typeof env.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN.length >= 20;
export const ghBranch = async (db) => String((await getSetting(db, 'gh_branch', DEFAULT_BRANCH)) || DEFAULT_BRANCH);

const ghHeaders = (env) => ({
  Authorization: `Bearer ${env.GITHUB_TOKEN}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'mamalima-booking',
  'X-GitHub-Api-Version': '2022-11-28',
});

const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g, '')), (c) => c.charCodeAt(0)));
const b64encode = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

// 公開中の日程を読む。{ events, sha, source } / 読めなければ { events: null, reason }
export async function fetchPublished(env, fetcher) {
  if (ghReady(env)) {
    try {
      const branch = await ghBranch(env.DB);
      const res = await fetcher(`https://api.github.com/repos/${GH_REPO}/contents/${GH_PATH}?ref=${encodeURIComponent(branch)}`, {
        headers: ghHeaders(env),
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) return { events: null, reason: 'auth' };
      if (res.status === 404) return { events: null, reason: 'notfound' };
      if (!res.ok) return { events: null, reason: 'http' };
      const data = await res.json();
      const events = JSON.parse(b64decode(data.content));
      return Array.isArray(events) ? { events, sha: data.sha, source: 'github' } : { events: null, reason: 'format' };
    } catch (e) {
      return { events: null, reason: 'network' };
    }
  }
  try {
    const res = await fetcher(CALENDAR_URL, { signal: AbortSignal.timeout(6000) });
    const events = res.ok ? await res.json() : null;
    return Array.isArray(events) ? { events, sha: null, source: 'site' } : { events: null, reason: 'http' };
  } catch (e) {
    return { events: null, reason: 'network' };
  }
}

// ---- 下書き ----

export async function getDraft(db) {
  const raw = await getSetting(db, 'schedule_draft', '');
  if (!raw) return null;
  try {
    const d = JSON.parse(raw);
    return Array.isArray(d.events) ? d : null;
  } catch (e) {
    return null;
  }
}
export const saveDraft = (db, events, baseSha) => setSetting(db, 'schedule_draft', JSON.stringify({ events, baseSha: baseSha || null }));
export const discardDraft = (db) => setSetting(db, 'schedule_draft', '');

// 編集の土台：下書きがあれば下書き、なければ公開中のもの
export async function workingCopy(env, fetcher) {
  const draft = await getDraft(env.DB);
  if (draft) return { events: draft.events, baseSha: draft.baseSha, draft: true };
  const pub = await fetchPublished(env, fetcher);
  if (!pub.events) return { events: null, reason: pub.reason };
  return { events: pub.events, baseSha: pub.sha, draft: false };
}

// ---- 変更点 ----

const keyOf = (e) => `${e.date}|${e.kind}|${e.title || ''}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function diffEvents(before, after) {
  const out = [];
  const left = new Map();
  for (const e of before) left.set(keyOf(e), [...(left.get(keyOf(e)) || []), e]);
  for (const e of after) {
    const list = left.get(keyOf(e));
    if (list && list.length) {
      const i = list.findIndex((x) => same(x, e));
      if (i >= 0) list.splice(i, 1);
      else out.push({ type: 'change', before: list.shift(), after: e });
    } else out.push({ type: 'add', after: e });
  }
  for (const list of left.values()) for (const e of list) out.push({ type: 'remove', before: e });
  return out.sort((a, b) => (a.after || a.before).date.localeCompare((b.after || b.before).date));
}

// ---- 予約との関係 ----

// この予定を使うレッスン（予約システムのメニュー）
const menusFor = (e) => menus.filter((m) => m.calendar && m.calendar(e));

// 予定 before を after に変える（after = null は削除）と、困る予約の一覧
export async function bookingConflicts(db, before, after) {
  if (!before || before.date <= todayJst()) return [];
  const ms = menusFor(before);
  if (!ms.length) return [];
  const ids = ms.map((m) => m.id);
  const { results } = await db
    .prepare(`SELECT id, menu_id, time_label FROM bookings WHERE status = 'confirmed' AND date = ?1 AND menu_id IN (${ids.map((_, i) => `?${i + 2}`).join(',')})`)
    .bind(before.date, ...ids)
    .all();
  if (!results.length) return [];
  if (!after || after.date !== before.date || after.kind !== before.kind) return results;
  const keep = menusFor(after).map((m) => m.id);
  const ranges = (Array.isArray(after.sessions) && after.sessions.length ? after.sessions.map((s) => s.time) : [after.time]).map((t) => parseRange(t)).filter(Boolean);
  const bad = results.filter((b) => {
    if (!keep.includes(b.menu_id)) return true;
    const r = parseRange(b.time_label);
    if (!r) return false;
    const seated = (menus.find((m) => m.id === b.menu_id) || {}).seated;
    // 定員制のレッスンは時間そのものが予約の内容なので、時間が変わったら止める
    if (seated) return !ranges.some((x) => x.start === r.start && x.end === r.end);
    return !ranges.some((x) => x.start <= r.start && r.end <= x.end);
  });
  // 定員制：席数を予約数より少なくはできない
  for (const m of ms.filter((x) => x.seated)) {
    const n = results.filter((b) => b.menu_id === m.id).length;
    const seats = typeof after.remaining === 'number' ? after.remaining : typeof after.capacity === 'number' ? after.capacity : null;
    if (seats !== null && seats < n) return results.filter((b) => b.menu_id === m.id);
  }
  return bad;
}

// ---- 公開 ----

export async function publish(env, fetcher, events, baseSha) {
  if (!ghReady(env)) return { ok: false, reason: 'config' };
  const branch = await ghBranch(env.DB);
  const body = {
    message: '管理画面から日程を更新',
    content: b64encode(`${JSON.stringify(events, null, 2)}\n`),
    branch,
    ...(baseSha ? { sha: baseSha } : {}),
  };
  try {
    const res = await fetcher(`https://api.github.com/repos/${GH_REPO}/contents/${GH_PATH}`, {
      method: 'PUT',
      headers: { ...ghHeaders(env), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    // 409/422：公開中のファイルが、編集を始めたあとで変わっている
    if (res.status === 409 || res.status === 422) return { ok: false, reason: 'conflict' };
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'auth' };
    if (res.status === 404) return { ok: false, reason: 'notfound' };
    if (!res.ok) return { ok: false, reason: 'http' };
    const data = await res.json();
    return { ok: true, sha: data.content && data.content.sha, commit: data.commit && data.commit.sha };
  } catch (e) {
    return { ok: false, reason: 'network' };
  }
}

// ---- フォーム ----

const num = (v) => {
  const s = String(v ?? '').trim();
  if (s === '') return null;
  const n = Number(s.replace(/[,，円]/g, ''));
  return Number.isInteger(n) && n >= 0 && n <= 10000000 ? n : NaN;
};

// フォームから予定を作る。もとの予定（prev）にある、フォームにない項目は残す
export function readEventForm(form, prev = {}) {
  const g = (k) => String(form.get(k) || '').replace(/\r\n?/g, '\n').trim();
  const kind = KINDS[g('kind')] ? g('kind') : 'private';
  const errors = [];
  const e = { ...prev, date: g('date'), kind, title: g('title') };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || Number.isNaN(Date.parse(e.date))) errors.push('日付');
  if (!e.title) errors.push('タイトル');
  const lines = g('times')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 8);
  delete e.sessions;
  delete e.time;
  if (KINDS[kind].sessions) {
    const sessions = lines.map((l) => {
      const full = /満席$/.test(l);
      const time = l.replace(/\s*満席$/, '').trim();
      return full ? { time, full: true } : { time };
    });
    if (!sessions.length || sessions.some((s) => !parseRange(s.time))) errors.push('時間帯（例：AM 10:00〜11:30）');
    e.sessions = sessions;
  } else {
    if (!lines.length) errors.push('時間');
    e.time = (lines[0] || '').replace(/\s*満席$/, '');
  }
  for (const [k, label] of [
    ['price', '料金'],
    ['capacity', '定員'],
    ['remaining', '残り枠'],
  ]) {
    const n = num(form.get(k));
    if (Number.isNaN(n)) errors.push(label);
    if (n === null || Number.isNaN(n)) delete e[k];
    else e[k] = n;
  }
  for (const k of ['place', 'note', 'applyUrl', 'applyLabel', 'lineUrl']) {
    const v = g(k).replace(/\n/g, ' ').slice(0, 200);
    if (v) e[k] = v;
    else delete e[k];
  }
  for (const k of ['applyUrl', 'lineUrl']) {
    if (e[k] && !/^(https:\/\/|[a-z0-9][a-z0-9/_.-]*(#[a-z0-9_-]+)?$)/i.test(e[k])) errors.push(k === 'applyUrl' ? '申し込み先' : 'LINEのURL');
  }
  if (typeof e.remaining === 'number' && typeof e.capacity === 'number' && e.remaining > e.capacity) errors.push('残り枠（定員より多くなっています）');
  // 項目の順番をそろえる（ホームページのファイルが読みやすいように）
  const order = ['date', 'kind', 'title', 'sessions', 'time', 'place', 'price', 'capacity', 'remaining', 'note', 'applyUrl', 'applyLabel', 'lineUrl'];
  const sorted = {};
  for (const k of order) if (k in e) sorted[k] = e[k];
  for (const k of Object.keys(e)) if (!(k in sorted)) sorted[k] = e[k];
  return { event: sorted, errors };
}

// 日付の順になる位置に入れる
export function insertSorted(events, e) {
  const out = [...events];
  let i = out.length;
  while (i > 0 && out[i - 1].date > e.date) i--;
  out.splice(i, 0, e);
  return out;
}

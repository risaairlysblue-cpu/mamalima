// メッセージテンプレート：差し込み項目・配信タイミング・最初から用意する文面

import { menus, menuById, todayJst } from './menus.js';
import { jpDate, LINE_URL, BASE_URL } from './ui.js';

const yen = (n) => `${Number(n).toLocaleString('ja-JP')}円`;

// ---- 配信タイミング ----

export const TIMINGS = {
  after_booking: { label: '予約完了直後', unit: '' },
  days_before: { label: '予約日の◯日前（0で当日）', unit: '日前', time: true },
  hours_before: { label: '開始時間の◯時間前', unit: '時間前' },
  after_end_hours: { label: 'レッスン終了の◯時間後（0で終了時）', unit: '時間後' },
  after_end_days: { label: 'レッスン終了の◯日後', unit: '日後', time: true },
  pay_due_before: { label: '振込期限の◯日前（0で当日）', unit: '日前', time: true },
  at: { label: '任意の日時', unit: '' },
};

export const CHANNELS = {
  auto: 'LINE（つながっていない方はメール）',
  mail: 'メールだけ',
  line: 'LINEだけ（つながっていない方には送らない）',
};

export const CONDS = {
  '': 'すべてのご予約',
  payment: 'お振込みのあるご予約だけ',
  unpaid: '送る時点でまだ入金済みでない方だけ',
};

export function timingText(t) {
  const d = TIMINGS[t.timing];
  if (!d) return '';
  if (t.timing === 'after_booking') return d.label;
  if (t.timing === 'at') return `${(t.at_datetime || '').replace('T', ' ')}`;
  const base = { days_before: '予約日の', hours_before: '開始の', after_end_hours: '終了の', after_end_days: '終了の', pay_due_before: '振込期限の' }[t.timing];
  const n = Number(t.offset) || 0;
  const head = n === 0 && t.timing === 'days_before' ? '予約日当日' : n === 0 && t.timing === 'pay_due_before' ? '振込期限の当日' : n === 0 && t.timing === 'after_end_hours' ? 'レッスン終了時' : `${base}${n}${d.unit}`;
  return d.time ? `${head} ${t.at_time}` : head;
}

const pad = (n) => String(n).padStart(2, '0');
const DAY = 86400000;
const jstToUtc = (date, hm) => new Date(`${date}T${hm}:00+09:00`);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const minToHm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

// 送る日時（Date）。決められないときは null
export function sendTime(t, b, now = new Date()) {
  const n = Math.max(0, Number(t.offset) || 0);
  const hm = /^\d{2}:\d{2}$/.test(t.at_time || '') ? t.at_time : '18:00';
  switch (t.timing) {
    case 'after_booking':
      return now;
    case 'days_before':
      return jstToUtc(addDays(b.date, -n), hm);
    case 'hours_before':
      return new Date(jstToUtc(b.date, minToHm(b.start_min)).getTime() - n * 3600000);
    case 'after_end_hours':
      return new Date(jstToUtc(b.date, minToHm(b.end_min)).getTime() + n * 3600000);
    case 'after_end_days':
      return jstToUtc(addDays(b.date, n), hm);
    case 'pay_due_before':
      return b.pay_due ? jstToUtc(addDays(b.pay_due, -n), hm) : null;
    case 'at':
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t.at_datetime || '') ? new Date(`${t.at_datetime}:00+09:00`) : null;
    default:
      return null;
  }
}

export const appliesTo = (t, b) => t.menus === '*' || String(t.menus || '').split(',').includes(b.menu_id);

// ---- 差し込み項目 ----

export const PLACEHOLDERS = [
  ['保護者氏名', '例：山田 花子'],
  ['お子さまの名前', '例：たろう'],
  ['レッスン名', ''],
  ['開催日', '例：12月20日（日）'],
  ['開始時間', '例：10:00'],
  ['時間', '例：10:00〜11:30'],
  ['開催場所', '登録がないレッスンでは、その行ごと省きます'],
  ['参加費', ''],
  ['持ち物', '登録がないレッスンでは、その行ごと省きます'],
  ['当日のお支払い', '当日現金払いのレッスンのご案内'],
  ['追加の質問', '撮影のご希望など'],
  ['お振込み金額', ''],
  ['振込期限', ''],
  ['振込先', '基本設定で登録した振込先'],
  ['分割のご案内', '3ヶ月サポートの月々払いのときだけ'],
  ['ご連絡方法', 'メール：「このメールへの返信か、LINE」／LINE：「このLINE」'],
  ['LINE', '公式LINEのURL'],
  ['予約の確認・変更', 'お客さまがご予約を確認・変更・キャンセルできるページのURL（3日前まで）'],
];

const answersOf = (b) => {
  try {
    return JSON.parse(b.answers || '{}');
  } catch (e) {
    return {};
  }
};

export function placeholderValues(b, { channel = 'mail', bank = '' } = {}) {
  const m = menuById(b.menu_id) || { name: b.menu_id };
  const answers = answersOf(b);
  const extra = Object.entries(answers)
    .map(([k, v]) => {
      const q = (m.extraQuestions || []).find((x) => x.id === k);
      return q ? `${q.label}：${v}` : '';
    })
    .filter(Boolean)
    .join('\n■ ');
  const monthly = m.transfer && m.transfer.monthly && answers[m.transfer.byAnswer] === m.transfer.monthly;
  return {
    保護者氏名: `${b.last_name || ''} ${b.first_name || ''}`.trim(),
    お子さまの名前: b.child_name || '',
    レッスン名: m.name || '',
    開催日: b.date ? jpDate(b.date) : '',
    開始時間: Number.isInteger(b.start_min) ? minToHm(b.start_min) : String(b.time_label || '').split(/[〜~]/)[0],
    時間: b.time_label || '',
    開催場所: m.place || '',
    参加費: m.price || '',
    持ち物: m.bring || '',
    当日のお支払い: m.transfer ? '' : m.payNote || '',
    追加の質問: extra,
    お振込み金額: b.amount > 0 ? `${yen(b.amount)}（税込）${monthly ? '　※初回分' : ''}` : '',
    振込期限: b.pay_due ? `${jpDate(b.pay_due)}まで` : '',
    振込先: bank || '',
    分割のご案内: monthly ? '※ 2回目以降のお支払いは、あらためてご案内いたします。' : '',
    ご連絡方法: channel === 'line' ? 'このLINE' : `このメールへの返信か、LINE（${LINE_URL}）`,
    LINE: LINE_URL,
    '予約の確認・変更': b.manage_token ? `${BASE_URL}/my/b/${b.manage_token}` : '',
  };
}

// {項目} を差し込む。差し込んだ項目がすべて空になった行は、行ごと省く
export function render(text, values) {
  return String(text || '')
    .split('\n')
    .flatMap((line) => {
      const keys = [...line.matchAll(/\{([^{}\n]{1,20})\}/g)].map((x) => x[1]).filter((k) => k in values);
      if (keys.length && keys.every((k) => !String(values[k]).trim())) return [];
      return [line.replace(/\{([^{}\n]{1,20})\}/g, (all, k) => (k in values ? String(values[k]) : all))];
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 見本の予約（テスト送信用）
export function sampleBooking(menuId = 'personal', now = new Date()) {
  const date = addDays(todayJst(now), 8);
  return {
    id: 0, manage_token: '0'.repeat(32), menu_id: menuId, date, time_label: '10:00〜11:30', start_min: 600, end_min: 690,
    last_name: '（お客さまの姓）', first_name: '（名）', child_name: '（お子さまのお名前）', email: '', answers: '{}',
    amount: menuById(menuId) && menuById(menuId).transfer ? 12000 : 0, pay_due: addDays(todayJst(now), 5), created_at: now.toISOString(),
  };
}

export const transferMenuIds = () => menus.filter((m) => m.transfer).map((m) => m.id).join(',');

// ---- 最初から用意するテンプレート（今までのメールの文面をそのまま移したもの） ----

export const DEFAULT_TEMPLATES = [
  {
    key: 'booking_done',
    name: 'ご予約完了のお知らせ',
    enabled: 0, // 最初はオフ（管理画面でオンにできます）
    timing: 'after_booking', offset: 0, at_time: '18:00', cond: '', menus: () => menus.filter((m) => !m.transfer).map((m) => m.id).join(','),
    subject: '【MamaLima】ご予約ありがとうございます（{開催日} {時間}）',
    body: `{保護者氏名} さま

MamaLimaのリサです。
このたびはご予約いただき、ありがとうございます。
お子さまとお会いできるのを楽しみにしています。

■ レッスン：{レッスン名}
■ 日時：{開催日} {時間}
■ 場所：{開催場所}
■ {持ち物}
■ {当日のお支払い}
■ {追加の質問}

ご予約の確認や、日時の変更・キャンセル（レッスンの3日前まで）は、こちらからできます。
{予約の確認・変更}

ご不明な点は、{ご連絡方法}でお気軽にご連絡ください。

MamaLima`,
  },
  {
    key: 'pay_guide',
    name: '振込のご案内',
    timing: 'after_booking', offset: 0, at_time: '18:00', cond: 'payment', menus: () => transferMenuIds(),
    subject: '【MamaLima】ご予約ありがとうございます（お振込みのご案内）',
    body: `{保護者氏名} さま

MamaLimaのリサです。
このたびはご予約いただき、ありがとうございます。
お振込みについてご案内いたします。

■ レッスン：{レッスン名}
■ 日時：{開催日} {時間}
■ {追加の質問}
■ お振込み金額：{お振込み金額}
■ お振込み期限：{振込期限}

【振込先】
{振込先}

※ お振込み手数料は、ご負担をお願いしております。
※ ご予約のお名前でお振込みください。お名前が異なる場合は、{ご連絡方法}でお知らせください。
{分割のご案内}

ご不明な点や、ご都合が変わったときは、{ご連絡方法}でお気軽にご連絡ください。
お会いできるのを楽しみにしています。

MamaLima`,
  },
  {
    key: 'remind_day_before',
    name: '前日リマインド',
    timing: 'days_before', offset: 1, at_time: '18:00', cond: '', menus: () => '*',
    subject: '【MamaLima】明日のご予約のご案内（{開催日} {時間}）',
    body: `{保護者氏名} さま

MamaLimaのリサです。明日のご予約のご案内をお送りします。
お子さまとお会いできるのを楽しみにしています。

■ レッスン：{レッスン名}
■ 日時：{開催日} {時間}
■ 場所：{開催場所}
■ {持ち物}
■ {当日のお支払い}
■ {追加の質問}

お子さまの体調がすぐれないときや、ご都合が悪くなったときは、どうぞ無理をなさらず、
{ご連絡方法}でお気軽にご連絡ください。

お気をつけてお越しください。

MamaLima`,
  },
  {
    key: 'pay_nudge',
    name: '入金のお願い',
    timing: 'pay_due_before', offset: 1, at_time: '18:00', cond: 'unpaid', menus: () => transferMenuIds(),
    subject: '【MamaLima】お振込みについてのご案内',
    body: `{保護者氏名} さま

MamaLimaのリサです。
{開催日}の{レッスン名}のご予約、ありがとうございます。

お振込み期限が近づいてまいりましたので、念のためご案内をお送りしました。
すでにお手続きいただいている場合は、行き違いですので、どうぞお気になさらないでください。

■ レッスン：{レッスン名}
■ 日時：{開催日} {時間}
■ お振込み金額：{お振込み金額}
■ お振込み期限：{振込期限}

【振込先】
{振込先}

※ お振込み手数料は、ご負担をお願いしております。

ご都合やご事情があるときは、どうぞ遠慮なく、{ご連絡方法}でご連絡ください。

MamaLima`,
  },
];

// 今までの「送った記録」の列（重複して送らないため、移行時に使う）
export const LEGACY_MARK = { pay_guide: 'pay_mail_at', remind_day_before: 'reminded_at', pay_nudge: 'nudged_at' };

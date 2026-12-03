// レッスンの内容
// 日程は、ホームページのカレンダー（data/events.json）から自動で作ります。
// 予約ページは開かれるたびにホームページのカレンダーを読みに行くので、
// ホームページのカレンダーを変更・追記すれば、予約ページの公開し直しは不要です。
// （ホームページが読めなかったときだけ、公開時点のカレンダーのコピーを使います）
// ※ 将来は管理画面＋データベース（D1）から読み込む予定です。
//
// calendar: カレンダーのどの予定をこのレッスンの日程として使うか

import fallbackEvents from '../../data/events.json' with { type: 'json' };

export { fallbackEvents };
export const CALENDAR_URL = 'https://risaairlysblue-cpu.github.io/mamalima/data/events.json';

export const menus = [
  {
    id: 'free',
    name: '無料発達相談',
    price: '無料',
    duration: '30分',
    calendar: (e) => e.kind === 'private',
    minutes: 30,
  },
  {
    id: 'group',
    name: 'グループレッスン',
    price: '6,000円（税込）',
    duration: '90分',
    calendar: (e) => e.kind === 'group',
  },
  {
    id: 'personal',
    name: 'マンツーマン単発レッスン',
    price: '12,000円（税込）',
    duration: '90分',
    calendar: (e) => e.kind === 'private',
    minutes: 90,
  },
  {
    id: 'photo',
    name: 'クリスマスフォト × ベビマ',
    price: '3,000円（撮影データ込み）・当日現金払い',
    duration: '10:00〜11:45（体験会は10:30〜11:00）',
    place: '奈良おもちゃ美術館 多目的室2（三郷町）',
    capacity: '定員4組（前半2組・後半2組）',
    bring: '持ち物：バスタオル1枚、いつものお出かけセット',
    calendar: (e) => e.kind === 'collab' && String(e.title || '').includes('フォトベビマ'),
    extraQuestions: [
      {
        id: 'shoot',
        label: '撮影のご希望',
        options: ['前半（10:00〜10:20）', '後半（11:10〜11:45）', 'どちらでも大丈夫'],
      },
    ],
  },
  {
    id: 'support',
    name: '3ヶ月継続サポート',
    price: '月額 30,000円（税込）／一括 90,000円',
    duration: '90分レッスン 月1回＋オンライン相談30分 月2回',
    note: 'ここでは初回レッスン（90分）の日時をお選びください。2回目以降は個別に調整します。',
    calendar: (e) => e.kind === 'private',
    minutes: 90,
  },
  {
    id: 'massage',
    name: 'マッサージのみのレッスン',
    price: '3,000円（税込）',
    duration: '60分',
    calendar: (e) => e.kind === 'private',
    minutes: 60,
    step: 30, // 30分ずらしで開始できる（10:00〜11:00 と 10:30〜11:30）
  },
  {
    id: 'aroma',
    name: 'ベビー・キッズアロマ認定講師講座',
    price: '34,100円（税込）',
    duration: '日程はキット郵送のため1〜2週間先でご予約ください',
    calendar: (e) => e.kind === 'aroma',
  },
];

// 'AM 10:00〜11:30' → '10:00〜11:30'
const cleanTime = (t) => String(t || '').replace(/^(AM|PM)\s*/, '').trim();

// '10:00' ⇔ 600（分）
const toMin = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
};
const toHm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// '10:00〜11:30' → { start: 600, end: 690 }（読めなければ null）
export function parseRange(label) {
  const m = String(label).match(/(\d{1,2}:\d{2})\s*[〜~～-]\s*(\d{1,2}:\d{2})/);
  return m ? { start: toMin(m[1]), end: toMin(m[2]) } : null;
}

// 個別レッスンの枠（例 10:00〜11:30）を、レッスンの長さで区切る
// 30分 → 10:00〜10:30 / 10:30〜11:00 / 11:00〜11:30、60分（30分ずらし）→ 10:00〜11:00 / 10:30〜11:30、90分 → 10:00〜11:30
export function splitSession(label, minutes, step = minutes) {
  const r = parseRange(label);
  if (!r || !minutes) return [label];
  const out = [];
  for (let t = r.start; t + minutes <= r.end; t += step) out.push(`${toHm(t)}〜${toHm(t + minutes)}`);
  return out;
}

// 2つの時間帯が重なっているか
const overlaps = (a, b) => a && b && a.start < b.end && b.start < a.end;

// 日本時間の「今日」を 'YYYY-MM-DD' で返す
export function todayJst(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// レッスンの日程（明日以降）をカレンダーから作る
// bookings: 入っている予約 [{ date: '2026-12-07', time: '10:30〜11:00' }]
//   個別レッスンの日は講師が1人なので、どのレッスンの予約でも
//   時間が重なる枠は、ほかのレッスンでも選べなくなります。
//   （例：無料相談 10:30〜11:00 が埋まると、同じ枠の3ヶ月サポート 10:00〜11:30 は選べない）
// 戻り値: [{ date, remaining, times: [{ label, full }] }]
export function slotsFor(menu, today = todayJst(), list = fallbackEvents, bookings = []) {
  if (!menu.calendar) return [];
  return list
    .filter((e) => e && typeof e.date === 'string' && menu.calendar(e) && e.date > today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => {
      const taken = bookings.filter((b) => b.date === e.date).map((b) => parseRange(b.time));
      let times;
      if (e.sessions) {
        times = e.sessions.flatMap((s) =>
          splitSession(cleanTime(s.time), menu.minutes, menu.step).map((label) => ({
            label,
            full: !!s.full || taken.some((t) => overlaps(t, parseRange(label))),
          })),
        );
      } else {
        times = [{ label: cleanTime(e.time), full: e.remaining === 0 }];
      }
      return { date: e.date, remaining: e.remaining, times: times.filter((t) => t.label) };
    })
    .filter((s) => s.times.length);
}

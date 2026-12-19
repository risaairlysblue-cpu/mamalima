// レッスンの内容
// 日程は、ホームページのカレンダー（data/events.json）から自動で作ります。
// 予約ページは開かれるたびにホームページのカレンダーを読みに行くので、
// ホームページのカレンダーを変更・追記すれば、予約ページの公開し直しは不要です。
// （ホームページが読めなかったときだけ、公開時点のカレンダーのコピーを使います）
// ※ 将来は管理画面＋データベース（D1）から読み込む予定です。
//
// calendar: カレンダーのどの予定をこのレッスンの日程として使うか
// transfer: 銀行振込でお支払いいただくレッスン（予約後に振込先をメールでお知らせする）

import fallbackEvents from '../../data/events.json' with { type: 'json' };

export { fallbackEvents };
export const CALENDAR_URL = 'https://risaairlysblue-cpu.github.io/mamalima/data/events.json';

export const menus = [
  {
    id: 'free',
    name: '無料発達相談',
    price: '無料',
    duration: '30分',
    payNote: '無料でご相談いただけます。',
    calendar: (e) => e.kind === 'private',
    minutes: 30,
  },
  {
    id: 'group',
    name: 'グループレッスン',
    price: '6,000円（税込）',
    duration: '90分',
    seated: true, // 定員制（カレンダーの残席から、この予約システムの予約数を引いて表示）
    calendar: (e) => e.kind === 'group',
  },
  {
    id: 'personal',
    name: 'マンツーマン単発レッスン',
    price: '12,000円（税込）',
    duration: '90分',
    calendar: (e) => e.kind === 'private',
    minutes: 90,
    payNote: 'お支払いは銀行振込です。振込先は、ご予約のあとにご案内します。',
    transfer: { amount: 12000 },
    extraQuestions: [
      {
        id: 'style',
        label: '受講のしかた',
        options: ['対面', 'オンライン（Zoom）'],
      },
    ],
  },
  {
    id: 'photo',
    name: 'クリスマスフォト × ベビマ',
    price: '3,000円（撮影データ込み）・当日現金払い',
    duration: '10:00〜11:45（体験会は10:30〜11:00）',
    place: '奈良おもちゃ美術館 多目的室2（三郷町）',
    capacityText: '定員4組（前半2組・後半2組）',
    seated: true,
    seats: 4,
    payNote: '参加費3,000円は、当日現金でお願いします。',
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
    payNote: 'お支払いは銀行振込です。振込先は、ご予約のあとにご案内します。',
    extraQuestions: [
      {
        id: 'style',
        label: '受講のしかた',
        options: ['対面', 'オンライン（Zoom）'],
      },
      {
        id: 'plan',
        label: 'お支払い方法',
        options: ['月々のお支払い（30,000円×3回）', '一括払い（90,000円）'],
      },
    ],
    // 月々のお支払いは初回分（30,000円）をご案内し、2回目以降は個別にご案内する
    transfer: { byAnswer: 'plan', amounts: { '月々のお支払い（30,000円×3回）': 30000, '一括払い（90,000円）': 90000 }, monthly: '月々のお支払い（30,000円×3回）' },
  },
  {
    id: 'massage',
    name: 'マッサージのみのレッスン',
    price: '3,000円（税込）',
    duration: '60分',
    calendar: (e) => e.kind === 'private',
    minutes: 60,
    step: 30, // 30分ずらしで開始できる（10:00〜11:00 と 10:30〜11:30）
    payNote: 'お支払いは銀行振込です。振込先は、ご予約のあとにご案内します。',
    transfer: { amount: 3000 },
  },
  {
    id: 'seminar',
    name: '子育ての土台づくりセミナー',
    price: '無料',
    duration: '90分',
    place: 'オンライン（Zoom・顔出しなしで大丈夫です）',
    note: '対象：0〜3歳のお子さんのママ。2回とも同じ内容です。ZoomのURLは、開始1時間前にLINE（LINEとつながっていない方はメール）でお送りします。',
    payNote: '参加費は無料です。',
    calendar: (e) => e.kind === 'seminar',
    seated: true,
    unlimited: true, // 定員なし
    noCalendar: true, // 参加者ごとにGoogleカレンダーへは登録しない（同じ時間に何件も並ぶため）
    // 気軽に申し込めるよう、お名前はニックネーム1つだけ・電話番号とお子さまのお名前はなし（月齢のため生年月日は伺う）
    nickname: true,
    noTel: true,
    noChildName: true,
    memoLabel: 'セミナーで聞いてみたいこと（任意）',
    memoPlaceholder: '例：寝返りの練習はしたほうがいい？ など',
  },
  {
    id: 'aroma',
    name: 'ベビー・キッズアロマ認定講師講座',
    price: '34,100円（税込）',
    duration: '日程はキット郵送のため1〜2週間先でご予約ください',
    calendar: (e) => e.kind === 'aroma',
    adult: true, // 大人向けの講座：お子さまのお名前・生年月日は聞かない
    memoLabel: 'ご質問・ご要望（任意）',
    memoPlaceholder: '気になっていることがあれば、なんでもどうぞ',
    payNote: 'お支払いは銀行振込です。振込先は、ご予約のあとにご案内します。オンライン受講の場合の教材等の送料は、別途ご案内します。',
    transfer: { amount: 34100 },
    extraQuestions: [
      {
        id: 'format',
        label: '受講の形式',
        options: ['オンライン（1日で受講）', 'オンライン（2日に分けて受講）', '対面を希望・相談したい'],
      },
      {
        id: 'oil',
        label: 'エッセンシャルオイルをお持ちですか',
        options: ['持っている', '持っていない（サンプル購入を希望）', '持っていない（相談したい）'],
      },
      {
        id: 'address',
        label: 'キットの郵送先ご住所',
        type: 'text',
        max: 200,
        placeholder: '〒000-0000 ○○県○○市…（スターターキットをお送りします）',
        private: true, // 講師だけが見る（LINEの通知・お客さまの確認ページ・お知らせには出さない）
      },
    ],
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
// お客さまに見せてよい追加の質問の答え（住所など private の項目は除く）
export function answerLines(m, answers, { includePrivate = false } = {}) {
  return Object.entries(answers || {})
    .map(([k, v]) => {
      const q = ((m && m.extraQuestions) || []).find((x) => x.id === k);
      return q && (includePrivate || !q.private) ? { label: q.label, value: v } : null;
    })
    .filter(Boolean);
}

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

export const menuById = (id) => menus.find((m) => m.id === id);

// 講師1人で行う（時間が重なると予約できない）予約かどうか
const isTeacherBooking = (b) => !(menuById(b.menuId) || {}).seated;

// 定員制の予定の、もとの席数（カレンダーの残席 → カレンダーの定員 → レッスンの定員）
export function baseSeats(menu, e) {
  if (menu.unlimited) return UNLIMITED;
  if (typeof e.remaining === 'number') return e.remaining;
  if (typeof e.capacity === 'number') return e.capacity;
  return menu.seats || 1;
}

// 定員なし（数えきれないほど大きな数）
export const UNLIMITED = 1000000;

// レッスンの日程（明日以降）をカレンダーから作る
// bookings: この予約システムに入っている確定済みの予約 [{ menuId, date, time: '10:30〜11:00' }]
//   ・講師1人の枠（個別・無料相談・マッサージ・3ヶ月サポート・アロマ）は、
//     どのレッスンの予約でも、時間が重なる枠はほかのレッスンでも選べなくなります。
//     （例：無料相談 10:30〜11:00 が埋まると、同じ枠の3ヶ月サポート 10:00〜11:30 は選べない）
//   ・定員制（グループ・フォトベビマ）は、残席がなくなると選べなくなります。
// 戻り値: [{ date, remaining, times: [{ label, full, start, end }] }]
export function slotsFor(menu, today = todayJst(), list = fallbackEvents, bookings = []) {
  if (!menu.calendar) return [];
  return list
    .filter((e) => e && typeof e.date === 'string' && menu.calendar(e) && e.date > today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => {
      const sameDay = bookings.filter((b) => b.date === e.date);
      const taken = sameDay.filter(isTeacherBooking).map((b) => parseRange(b.time));
      const clash = (label) => taken.some((t) => overlaps(t, parseRange(label)));
      let times;
      let remaining = e.remaining;
      if (e.sessions) {
        times = e.sessions.flatMap((s) =>
          splitSession(cleanTime(s.time), menu.minutes, menu.step).map((label) => ({ label, full: !!s.full || clash(label) })),
        );
      } else if (menu.seated) {
        remaining = baseSeats(menu, e) - sameDay.filter((b) => b.menuId === menu.id).length;
        times = [{ label: cleanTime(e.time), full: remaining <= 0 }];
      } else {
        const label = cleanTime(e.time);
        times = [{ label, full: e.remaining === 0 || clash(label) }];
      }
      times = times
        .filter((t) => t.label)
        .map((t) => {
          const r = parseRange(t.label) || { start: 0, end: 0 };
          return { ...t, start: r.start, end: r.end };
        });
      return { date: e.date, remaining, seats: menu.seated && !menu.unlimited ? baseSeats(menu, e) : null, times };
    })
    .filter((s) => s.times.length);
}

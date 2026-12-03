// レッスンの内容（試作用データ）
// ※ 将来は管理画面＋データベース（D1）から読み込む予定です。
//    それまでは、ここを書き換えると表示が変わります。
//
// slots の書き方: { date: '2026-12-16', times: ['10:00'] }
//   date は日本時間の日付、times は開始時刻（24時間表記）。
// sample: true の日程は「表示確認用の仮日程」として注意書き付きで表示します。

export const menus = [
  {
    id: 'free',
    name: '無料発達相談',
    price: '無料',
    duration: '所要時間は調整中',
    slots: [],
  },
  {
    id: 'group',
    name: 'グループレッスン',
    price: '6,000円（税込）',
    duration: '90分',
    slots: [],
  },
  {
    id: 'personal',
    name: 'マンツーマン単発レッスン',
    price: '12,000円（税込）',
    duration: '90分',
    sample: true,
    slots: [
      { date: '2026-12-14', times: ['10:00', '13:00'] },
      { date: '2026-12-20', times: ['10:00'] },
    ],
  },
  {
    id: 'photo',
    name: 'クリスマスフォト × ベビマ',
    price: '3,000円・当日現金払い',
    duration: '120分',
    place: '高田の箱',
    capacity: '定員4組',
    slots: [{ date: '2026-12-16', times: ['10:00'], end: '12:00' }],
    extraQuestions: [
      { id: 'shoot', label: '撮影のご希望', options: ['前半を希望', '後半を希望', 'どちらでも大丈夫'] },
    ],
  },
  {
    id: 'support',
    name: '3ヶ月継続サポート',
    price: '月額 30,000円（税込）／一括 90,000円',
    duration: '90分レッスン 月1回＋オンライン相談30分 月2回（日程は個別に調整します）',
    slots: [],
  },
  {
    id: 'massage',
    name: 'マッサージのみのレッスン',
    price: '3,000円（税込）',
    duration: '60分',
    slots: [],
  },
  {
    id: 'aroma',
    name: 'アロマ講座',
    price: '料金は調整中',
    duration: '所要時間は調整中',
    slots: [],
  },
];

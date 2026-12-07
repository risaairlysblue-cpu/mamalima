// お子さまの月齢（生年月日と日付から）

export function monthsOld(birth, onDate) {
  const [by, bm, bd] = String(birth).split('-').map(Number);
  const [y, m, d] = String(onDate).split('-').map(Number);
  let months = (y - by) * 12 + (m - bm);
  if (d < bd) months -= 1;
  return months;
}

// '7ヶ月' / '1歳3ヶ月' / '2歳'
export function ageText(birth, onDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birth || ''))) return '';
  const n = monthsOld(birth, onDate);
  if (n < 0) return '';
  if (n < 12) return `${n}ヶ月`;
  const y = Math.floor(n / 12);
  const m = n % 12;
  return m ? `${y}歳${m}ヶ月` : `${y}歳`;
}

// 生年月日として受け付けるか（今日以前・12年以内）
export function validBirth(birth, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birth || ''))) return false;
  const t = Date.parse(`${birth}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== birth) return false; // 2月30日などは×
  if (birth > today) return false;
  return monthsOld(birth, today) < 12 * 12;
}

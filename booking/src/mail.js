// Gmail への通知（Google Apps Script 経由。booking/gas/notify.gs を参照）
// 必要な Secret：NOTIFY_MAIL_URL（Apps Script のウェブアプリURL + ?key=合言葉）
// 送り先は Apps Script を作った人自身の Gmail だけ。

// 実行ログからコピーしたときに付く時刻や「情報」などの文字があっても、URL部分だけを取り出す
export function mailUrl(env) {
  const m = String(env.NOTIFY_MAIL_URL || '').match(/https:\/\/script\.google\.com\/[^\s?]+\?key=[0-9a-fA-F]{32,}/);
  return m ? m[0] : null;
}
export const mailReady = (env) => !!mailUrl(env);
// 登録はされているが、形式が違う
export const mailMisconfigured = (env) => !!(env.NOTIFY_MAIL_URL && !mailUrl(env));

export async function sendMail(env, fetcher, { subject, body, replyTo }) {
  if (!mailReady(env)) return false;
  try {
    const res = await fetcher(mailUrl(env), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject, body, replyTo }),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return data.ok === true;
  } catch (e) {
    console.log('mail notify failed'); // 個人情報はログに出さない
    return false;
  }
}

// 形式が違うときに、どこが違うかを教える（値そのものは表示しない）
export function mailProblem(env) {
  const v = String(env.NOTIFY_MAIL_URL || '');
  if (!v || mailUrl(env)) return null;
  if (!v.includes('script.google.com')) return 'Apps Script のURL（https://script.google.com/…）が入っていません。';
  if (!v.includes('?key=')) return 'URLの最後に「?key=…」（合言葉）が付いていません。デプロイ画面のURLではなく、setup を実行したときの実行ログに出た1行を登録してください。';
  return '「?key=」のあとの合言葉が途中で切れているようです。実行ログの1行を最後まで全部コピーしてください。';
}


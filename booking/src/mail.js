// Gmail への通知（Google Apps Script 経由。booking/gas/notify.gs を参照）
// 必要な Secret：NOTIFY_MAIL_URL（Apps Script のウェブアプリURL + ?key=合言葉）
// 送り先は Apps Script を作った人自身の Gmail だけ。

// Apps Script のウェブアプリURL（…/exec）
const EXEC_RE = /https:\/\/script\.google\.com\/(?:a\/macros\/[^/\s]+|macros)\/s\/[^/\s?]+\/exec/;
const KEY_RE = /^[0-9a-fA-F]{32,}$/;

// 送り先URL（合言葉つき）を作る
//  ・NOTIFY_MAIL_URL に「…/exec?key=合言葉」まで入っていれば、それを使う（前後の余分な文字は無視）
//  ・NOTIFY_MAIL_URL が「…/exec」だけなら、NOTIFY_MAIL_KEY の合言葉を付ける
export function mailUrl(env) {
  const v = String(env.NOTIFY_MAIL_URL || '');
  const full = v.match(/https:\/\/script\.google\.com\/[^\s?]+\?key=[0-9a-fA-F]{32,}/);
  if (full) return full[0];
  const exec = v.match(EXEC_RE);
  const key = String(env.NOTIFY_MAIL_KEY || '').trim();
  if (exec && KEY_RE.test(key)) return `${exec[0]}?key=${key}`;
  return null;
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
  if (!EXEC_RE.test(v)) return 'Apps Script の「ウェブアプリのURL」（https://script.google.com/macros/s/…/exec）ではないようです。「デプロイ」→「デプロイを管理」に出るURLを登録してください。';
  return '合言葉（NOTIFY_MAIL_KEY）が登録されていません。';
}

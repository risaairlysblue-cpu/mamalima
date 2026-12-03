// Gmail への通知（Google Apps Script 経由。booking/gas/notify.gs を参照）
// 必要な Secret：NOTIFY_MAIL_URL（Apps Script のウェブアプリURL + ?key=合言葉）
// 送り先は Apps Script を作った人自身の Gmail だけ。

export const mailReady = (env) => !!(env.NOTIFY_MAIL_URL && /^https:\/\/script\.google\.com\/.+\?key=[0-9a-f]{32,}$/.test(env.NOTIFY_MAIL_URL));

export async function sendMail(env, fetcher, { subject, body, replyTo }) {
  if (!mailReady(env)) return false;
  try {
    const res = await fetcher(env.NOTIFY_MAIL_URL, {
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

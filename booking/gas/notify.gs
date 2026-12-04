/**
 * MamaLima 予約通知メール（Google Apps Script）
 *
 * 予約システム（Cloudflare）から届いた内容を、下の TO のアドレスに送ります。
 *
 * 【設置手順】
 *  1. このファイルの中身を Apps Script に貼り付けて保存（フロッピーのマーク）
 *  2. 「デプロイ」→「新しいデプロイ」→ 歯車 →「ウェブアプリ」
 *     ・次のユーザーとして実行：自分　・アクセスできるユーザー：全員　→「デプロイ」→ 許可
 *  3. 表示された「ウェブアプリのURL」（…/exec で終わるもの）を、
 *     Cloudflare に NOTIFY_MAIL_URL（シークレット）として登録
 *  コードを直したときは「デプロイ」→「デプロイを管理」→ 鉛筆 → バージョン「新バージョン」→「デプロイ」
 */

// 合言葉（Cloudflare の NOTIFY_MAIL_KEY と同じ値）。公開しないこと。
var KEY = '';

// 通知を送るアドレス（空なら、このスクリプトを作った人の Gmail）
var TO = '';

function doPost(e) {
  var out = function (obj) {
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  };
  if (!KEY || !e || !e.parameter || e.parameter.key !== KEY) return out({ ok: false, error: 'key' });

  var data = {};
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return out({ ok: false, error: 'json' });
  }
  var mail = {
    to: TO || Session.getEffectiveUser().getEmail(),
    subject: String(data.subject || 'MamaLima 予約通知').slice(0, 200),
    body: String(data.body || '').slice(0, 10000),
    name: 'MamaLima 予約システム'
  };
  if (data.replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.replyTo)) mail.replyTo = data.replyTo;
  MailApp.sendEmail(mail);
  return out({ ok: true });
}

// 動作確認用（ブラウザでURLを開くと表示されます）
function doGet() {
  return ContentService.createTextOutput('MamaLima 予約通知：動作中');
}

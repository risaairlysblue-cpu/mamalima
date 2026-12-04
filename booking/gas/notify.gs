/**
 * MamaLima 予約通知メール（Google Apps Script）
 *
 * 予約システム（Cloudflare）から届いた内容を、このスクリプトを作った人の Gmail に送ります。
 * 送り先は自分自身のアドレスだけなので、ほかの人に送られることはありません。
 *
 * 【設置手順】
 *  1. https://script.google.com で「新しいプロジェクト」を作り、このファイルの中身を貼り付けて保存
 *  2. 下の KEY に合言葉（Cloudflare の NOTIFY_MAIL_KEY と同じもの）が入っていることを確認
 *  3. 「デプロイ」→「新しいデプロイ」→ 歯車 →「ウェブアプリ」
 *     ・次のユーザーとして実行：自分　・アクセスできるユーザー：全員　→「デプロイ」→ 許可
 *  4. 表示された「ウェブアプリのURL」（…/exec）を、Cloudflare に NOTIFY_MAIL_URL（シークレット）として登録
 *  コードを貼り替えたときは「デプロイ」→「デプロイを管理」→ 鉛筆 → バージョン「新バージョン」→「デプロイ」
 */

// 合言葉（Cloudflare の NOTIFY_MAIL_KEY と同じ値）。公開しないこと。
var KEY = '';

function setup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('KEY', key);
  }
  var url = ScriptApp.getService().getUrl();
  if (!url) {
    Logger.log('先に「デプロイ」→「新しいデプロイ」でウェブアプリとして公開してから、もう一度 setup を実行してください。');
    return;
  }
  Logger.log('↓これを全部コピーして、Cloudflare に NOTIFY_MAIL_URL として登録してください');
  Logger.log(url + '?key=' + key);
}

function doPost(e) {
  var out = function (obj) {
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  };
  var key = KEY || PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key || !e || !e.parameter || e.parameter.key !== key) return out({ ok: false, error: 'key' });

  var data = {};
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return out({ ok: false, error: 'json' });
  }
  var mail = {
    to: Session.getEffectiveUser().getEmail(),
    subject: String(data.subject || 'MamaLima 予約通知').slice(0, 200),
    body: String(data.body || '').slice(0, 10000),
    name: 'MamaLima 予約システム'
  };
  if (data.replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.replyTo)) mail.replyTo = data.replyTo;
  MailApp.sendEmail(mail);
  return out({ ok: true });
}

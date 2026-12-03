/**
 * MamaLima 予約通知メール（Google Apps Script）
 *
 * 予約システム（Cloudflare）から届いた内容を、このスクリプトを作った人の Gmail に送ります。
 * 送り先は自分自身のアドレスだけなので、ほかの人に送られることはありません。
 *
 * 【設置手順】
 *  1. https://script.google.com を開き「新しいプロジェクト」
 *  2. 表示されたコードを全部消して、このファイルの中身を貼り付け、保存（フロッピーのマーク）
 *  3. 右上の「デプロイ」→「新しいデプロイ」
 *     ・種類を選択（歯車）→「ウェブアプリ」
 *     ・次のユーザーとして実行：自分
 *     ・アクセスできるユーザー：全員
 *     →「デプロイ」→ 承認を求められたら許可する
 *  4. 上の関数の選択欄で「setup」を選んで「実行」
 *  5. 下の「実行ログ」に出た「https://script.google.com/...?key=...」を全部コピーして、
 *     Cloudflare の「変数とシークレット」に、名前 NOTIFY_MAIL_URL のシークレットとして登録
 *     （この文字列は合言葉入りなので、チャットやSNSには貼らないでください）
 */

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
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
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

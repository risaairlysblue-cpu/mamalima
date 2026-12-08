/**
 * MamaLima 予約通知・リマインド・カレンダー登録（Google Apps Script）バージョン2
 *
 * 予約システム（Cloudflare）からのお願いを受けて、次のことをします。
 *  ・新しい予約のお知らせを、下の TO のアドレスに送る
 *  ・前日リマインドを、ご予約のお客さまに送る（このGmailから送信）
 *  ・予約をこのアカウントの Google カレンダーに登録する／キャンセル時に削除する
 *
 * 【設置手順】
 *  1. このファイルの中身を Apps Script に貼り付けて保存（フロッピーのマーク）
 *  2. 初めてのとき：「デプロイ」→「新しいデプロイ」→ 歯車 →「ウェブアプリ」
 *     ・次のユーザーとして実行：自分　・アクセスできるユーザー：全員　→「デプロイ」→ 許可
 *     表示された「ウェブアプリのURL」（…/exec）を Cloudflare に NOTIFY_MAIL_URL として登録
 *  コードを直したときは「デプロイ」→「デプロイを管理」→ 鉛筆 → バージョン「新バージョン」→「デプロイ」
 *  （この方法ならURLは変わりません。カレンダーの許可を求められたら許可してください）
 */

// 合言葉（Cloudflare の NOTIFY_MAIL_KEY と同じ値）。公開しないこと。
var KEY = '';

// 通知を送るアドレス（空なら、このスクリプトを作った人の Gmail）
var TO = '';

var VERSION = 2;
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function keyOk_(e) {
  return !!(KEY && e && e.parameter && e.parameter.key === KEY);
}

function doPost(e) {
  if (!keyOk_(e)) return out_({ ok: false, error: 'key' });
  var data = {};
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: 'json' });
  }
  var action = data.action || 'notify';

  // 講師へのお知らせ
  if (action === 'notify') {
    var mail = {
      to: TO || Session.getEffectiveUser().getEmail(),
      subject: String(data.subject || 'MamaLima 予約通知').slice(0, 200),
      body: String(data.body || '').slice(0, 10000),
      name: 'MamaLima 予約システム'
    };
    if (data.replyTo && EMAIL_RE.test(data.replyTo)) mail.replyTo = data.replyTo;
    MailApp.sendEmail(mail);
    return out_({ ok: true });
  }

  // お客さまへの前日リマインド
  if (action === 'remind') {
    if (!EMAIL_RE.test(String(data.to || ''))) return out_({ ok: false, error: 'to' });
    MailApp.sendEmail({
      to: data.to,
      subject: String(data.subject || '').slice(0, 200),
      body: String(data.body || '').slice(0, 10000),
      name: 'MamaLima'
    });
    return out_({ ok: true });
  }

  // カレンダーに登録
  if (action === 'cal_add') {
    var start = new Date(data.start);
    var end = new Date(data.end);
    if (isNaN(start) || isNaN(end)) return out_({ ok: false, error: 'date' });
    var opts = { description: String(data.description || '').slice(0, 5000) };
    if (data.location) opts.location = String(data.location).slice(0, 300);
    var ev = CalendarApp.getDefaultCalendar().createEvent(String(data.title || 'MamaLima 予約').slice(0, 200), start, end, opts);
    return out_({ ok: true, id: ev.getId() });
  }

  // カレンダーから削除
  if (action === 'cal_del') {
    var found = data.id ? CalendarApp.getDefaultCalendar().getEventById(String(data.id)) : null;
    if (found) found.deleteEvent();
    return out_({ ok: true });
  }

  return out_({ ok: false, error: 'action' });
}

// 動作確認用（ブラウザでURLを開くと表示されます）
function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'ping') {
    if (!keyOk_(e)) return out_({ ok: false, error: 'key' });
    return out_({ ok: true, v: VERSION });
  }
  return ContentService.createTextOutput('MamaLima 予約通知：動作中（バージョン' + VERSION + '）');
}

// カレンダーの許可を出すための関数（エディタで選んで「実行」→「Google カレンダー」にチェックして許可）
function authorizeCalendar() {
  CalendarApp.getDefaultCalendar().getName();
}

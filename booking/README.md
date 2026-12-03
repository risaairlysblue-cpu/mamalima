# MamaLima 予約システム（booking/）

Cloudflare Workers で動く予約ページです。いまは **試作段階**（予約の受付・保存はまだしません）。

- 一覧ページ: `/`
- レッスン専用ページ: `/lesson/free` `/lesson/group` `/lesson/personal` `/lesson/photo` `/lesson/support` `/lesson/massage` `/lesson/aroma`

## ファイル
| ファイル | 中身 |
|---|---|
| `src/menus.js` | レッスン名・料金と、カレンダーのどの予定を使うか |
| `src/index.js` | 画面を作るプログラム本体 |
| `test/worker.test.js` | 自動テスト |
| `wrangler.toml` | Cloudflare の設定（Worker名 `mamalima-booking`） |

## 日程の更新のしかた
**ホームページのカレンダー（`data/events.json`）を変更・追記するだけ**で、予約ページの日程も自動で変わります。
予約ページは開かれるたびに https://risaairlysblue-cpu.github.io/mamalima/data/events.json を読みに行きます（5分ほどキャッシュ）。
ホームページの反映に数分かかるため、予約ページに出るまで最大10分ほどかかることがあります。

| カレンダーの種類（kind） | 予約ページのレッスン |
|---|---|
| `private` | マンツーマン単発（90分）・3ヶ月継続サポート初回（90分）・マッサージのみ（60分）・無料発達相談（30分ずつ）。`"full": true` の枠は全レッスンで満席。予約が入った時間に重なる枠は、ほかのレッスンでも選べなくなる |
| `group` | グループレッスン（`remaining` が残席、0 で満席） |
| `collab` でタイトルに「フォトベビマ」 | クリスマスフォト × ベビマ |
| `aroma` | ベビー・キッズアロマ認定講師講座 |

今日以前の日程は表示しません。ホームページが読めないときは、公開した時点のカレンダーのコピーで表示します。

## 確認のしかた
```bash
cd booking
npm test        # 自動テスト
npm run dev     # パソコンで表示確認（http://localhost:8787）
npm run check   # 公開せずにビルドだけ確認
```

## 公開（deploy）の前に必ず
1. Cloudflare ダッシュボードで、いま公開中の `mamalima-booking` のコードをコピーして保存（バックアップ）
2. 日程・料金・色が確定しているか確認
3. `npx wrangler@4 deploy`

## これからの予定
1. ✅ 試作の整理・テスト・スマホ表示確認
2. データベース（D1）・管理画面・予約受付（定員超過や重複を防ぐ）
3. LINE 連携・予約完了通知・リマインド・Google カレンダー連携
4. 事前決済（Stripe など）と当日払い
5. 個人情報の取り扱い（同意・保存期間・削除）を整えてから本公開

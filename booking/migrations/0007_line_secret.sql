-- LINEとの紐付けを「届いたLINEのボタンを押すだけ」でできるようにする
-- 予約した画面（ブラウザ）にだけ覚えさせる合言葉。LINEのメッセージには書かないので、転送されても使えない
ALTER TABLE bookings ADD COLUMN line_secret TEXT;

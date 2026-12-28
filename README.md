# MyMonsterEncyclopedia

自分で作るモンスター図鑑。GitHub Pages で公開できる静的サイトです。

## できること

- モンスターの追加、編集、差分、画像つき駒XML（ZIP）の書き出し
- JSON / XML / ZIP の読み込み
- 魔法系統と練技だけを JSON に書き出して共有
- 新しいモンスターを追加するときの入力欄の初期形式を、自分で変更
- 図鑑データはこのブラウザにだけ保存

初期データの見本モンスターは入れていません。

## GitHub Pages で公開する

1. このリポジトリを GitHub に置く
2. リポジトリの **Settings → Pages** を開く
3. **Build and deployment** の Source を **Deploy from a branch** にする
4. Branch を `main`、フォルダを `/ (root)` にして保存する

公開後のアドレスは `https://<ユーザー名>.github.io/MyMonsterEncyclopedia/` です。

データは公開ページを開いたブラウザごとに残ります。別のブラウザや端末へ移すときは、JSON を書き出して読み込んでください。魔法系統や練技だけを渡すときは、「その他」または各画面の JSON 書き出しを使い、受け取った側で「読み込む」から入れてください。同じ ID は上書きし、新しい項目は追加します。

## 手元で開く

```bash
python3 -m http.server 8000
```

ブラウザで `http://127.0.0.1:8000/` を開きます。

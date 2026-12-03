# peer-message-view

セッション間メッセージの送信（ほかのセッションやサブエージェントへメッセージを送るツール呼び出し）の行を、読める形に描き直す。
既定の表示は、入力と結果の JSON の先頭の数文字だけなので、セッションを見ている人には、誰へ、何を送り、届いたのかが分からない。
**変わるのは描画だけで、モデルが送る内容と読む内容はそのまま。**

パックの共通部分（`core/summary.ts`）は、呼び出しと結果から要約を作る処理を持つ。
行を描き直す部分は、ハーネスごとの拡張が持つ（今あるのは Claude Code の拡張だけ）。

## 表示するもの

```
✉ SendMessage → sample-project-2  ビルド開始を返信
  ✓ Delivered  · in that session's inbox, not yet read by its Claude
    ビルドを開始しました。…        ← メッセージの先頭 3 行
    ▸ Full message (4 more lines)  ← 残りを開く
```

| 部分 | 情報源 |
|---|---|
| 宛先とラベル | 呼び出しの `to` と `summary`。`notify_when_idle` が付いていれば `· notify when idle` を足す |
| 配達の行 | 結果の `success` と `message`。`✓ Delivered` と、メッセージが今どこにあるか（受信箱、保留、拒否のどれか）。届かなければ赤で `✗ Not delivered: <理由>` |
| メッセージ | `message` の先頭 3 行。残り（60 行まで）はボタンの先。`message` の無い呼び出しは、待機の申し込みとして表示する |

## 画面ごとの描き方

| 画面 | 描き方 |
|---|---|
| VS Code / デスクトップ | 呼び出しの行に、配達の行とメッセージを描く（これらの画面は、結果を呼び出しの行の中に描くため） |
| ターミナル | 呼び出しの行に宛先とメッセージを、結果の行に配達の行を描く |

## 注意

配達の報告の文面は、公開された形式ではない。文面が変わっても、配達の行は `Delivered` か理由を出し続け、「今どこにあるか」の部分だけが出なくなることがある。

ハーネスの更新後に行が生の JSON に戻ったら、ハーネスをデバッグ出力付きで起動し、行の描画が拒否された理由を確かめる。

## テスト

```bash
# 要約（リポジトリのルートで）
node --import ./tests/support/resolve-ts.mjs --test plugins/peer-message-view/tests/summary.test.ts

# Claude Code の拡張（生成したプラグインのフォルダで）
claude plugin test .
```

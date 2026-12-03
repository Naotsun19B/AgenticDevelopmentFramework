---
name: status
description: このリポジトリで動いている他セッションと、ビルド / git index のリース状況を表示する
---

# セッション協調の状況表示

同一リポジトリを触っている他のセッションと、現在のリース保持状況を表示する。
**読み取りのみ**で、リースの取得・解放は行わない。

## 手順

### 1. 状況表示

```bash
{{adf:run session-coordination:scripts/coord.py}} status
```

出力の読み方:

| 行 | 意味 |
|---|---|
| `others: 0 live session(s)` | 単独作業。協調は何も起きない |
| `others: N live session(s)` | 他に N セッションが動いている |
| `leases: none` | 誰も build / index を保持していない |
| `- build: held by <session>` | ビルド中。完了まで自分のビルドは待たされる |
| `- index: held by <session>` | 誰かが staging〜コミットの途中。`git add` は待つ |
| `expired` 表示 | TTL 切れ。次に取りに来たセッションが引き継ぐ |

### 2. 不調を疑うとき

```bash
{{adf:run session-coordination:scripts/coord.py}} doctor
```

`WARNING: coordination failed open N time(s)` が出ている場合、協調は**評価できずに素通り**している。
状態ディレクトリの権限・Python 実行環境・リポジトリ判定のいずれかが壊れている。
イベントログの `unavailable` 行に理由が出る。

## 注意

- 「他セッションが 0 なのにリースが残っている」場合、そのセッションは既に終了している。
  TTL が切れれば自動的に引き継がれるので、**ファイルを手で消さない**
- このスキルはリースを触らない。待ちの判断は各スクリプト（build.py / commit-staged.sh）が行う
- 状態の置き場所は `{{adf:run session-coordination:scripts/coord.py}} state-root` で分かる

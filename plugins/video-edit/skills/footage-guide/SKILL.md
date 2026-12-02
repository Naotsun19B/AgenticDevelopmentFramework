---
name: footage-guide
description: 現在の台本から撮影ガイドを生成する
---

現在の台本から撮影ガイドを生成する。

## 初期処理

カレントディレクトリの `video-edit-project.json` を読む。
見つからない場合は `{{adf:skill video-edit:init}}` を先に実行するよう伝えて止まる。
`state.screenplay != "done"` の場合は `{{adf:skill video-edit:screenplay}}` を先に実行するよう伝えて止まる。

---

## 手順

1. プロジェクト JSON から `script.sections` を読む。

2. 各セクションについて、ナレーションに最適な映像コンテンツを分析する:
   - 何が説明されているか（UI、エディタ、ターミナル、グラフ、ライブデモなど）
   - このナレーション中に視聴者は何を見るべきか
   - 必要なソース映像の長さ（目安: ナレーション時間の 3〜10 倍、速度調整に使用）
   - 特定の瞬間を捉えるべきか（エラー状態、前後比較、特定の UI 要素など）

3. `footage-guide.md` を以下の構造で書き出す（セクションごと）:

```markdown
## [section_name] — 約Xs のナレーション

**映像内容:** 視聴者に見せるべきもの
**推奨ソース尺:** Xs〜Xs の素材（約Nx に速度調整予定）
**収録すべき場面:**
- 具体的な見せ方
- 具体的な見せ方
**備考:** 注意点や代替案
```

4. ガイドの末尾にサマリーテーブルを追加する:

```markdown
| セクション | ナレーション | 推奨素材尺 |
|---|---|---|
| hook | 11s | 60〜120s |
...
```

5. `video-edit-project.json` を更新する: `state.footage_guide = "done"` に設定する。

6. ユーザーに伝える: "素材を撮影したら `video-edit-project.json` の `source_video` を設定して `{{adf:skill video-edit:cut}}` を実行してください。"

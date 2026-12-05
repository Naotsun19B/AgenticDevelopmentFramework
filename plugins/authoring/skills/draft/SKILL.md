---
name: draft
description: "Intent と構成に沿って記事の原稿を書く。主張の意味・確信度・公開範囲は変えない。authoring の write の工程。"
---

# Draft

Intent を仕様として、公開できる形の原稿を `draft.md` に書く。

始める前に `{{adf:reference authoring:authoring-principles.md}}`、`{{adf:reference authoring:formats.md}}`、`{{adf:reference authoring:work-handling.md}}` を読む。

## Step 1: work と前提

1. {{adf:arguments}} と `{{adf:reference authoring:work-handling.md}}` §2 で work を決め、印を取る。
2. `check <work-id> --stage draft` を実行する。エラーがあれば書かずに報告し、構成が無ければ `{{adf:skill authoring:outline}}` へ、Intent が足りなければ `{{adf:skill authoring:interview}}` へ戻す。
3. `draft.md` にすでに本文があるときは、黙って置き換えない。`{{adf:ask}}` で「書き直す / 今の原稿を残して推敲する（`{{adf:skill authoring:revise}}`）」を確かめる。
4. `brief.md`、`sources.md`、`intent.md`、`outline.md`、`notes.md` と Profile（あるものだけ）を読む。

## Step 2: 書く

`outline.md` の順に、章ごとに書く。`draft.md` はファイルごと原稿で置き換え、ひな形の `<!-- authoring: ... -->` の行を残さない。

- 各章で扱う Intent の内容・範囲・条件・反対する考え・制約を守る。条件付きの主張を無条件にしない。強い主張を一般論に薄めない。
- 確信度をそのまま表す。`期待` は期待として、`仮説` は仮説として、`未解決` は答えの無い問いとして書く。熱量が強くても断定を強めない。
- 温度は章の `温度` と Intent の `熱量` に合わせる。強い箇所は、何を妥協しなかったか・何を退けたか・どこまで確かめたかを具体的に書いて立てる。感情語や形容詞を足して立てない。説明の箇所は淡々と書く。
- 著者が述べていない感情・失敗・成功・動機・会話・行動を書かない。経験は、Source にある範囲で、主張の背景や根拠として役立つ分だけ書く。
- 数値・版・引用・出典は Source にあるものだけを使う。確かめが要るものは本文に断定で書かず、`notes.md` に「未検証」として位置と理由を書く。
- `確認: 推定` / `要確認` の Intent は、言い過ぎない範囲で書き、`notes.md` に「著者の確認待ち」として挙げる。
- 書いている途中で思いついた、Intent に無い新しい論点・意見・例は、本文に入れず `notes.md` に「提案」として書く。
- Profile と Brief の言語・語調・表記に従う。著者に特徴的な言い回し（Source にあるもの）は、意味が通る範囲で残す。
- 要らない表・箇条書き・小見出し、章ごとのまとめ、中身を増やさない言い換えを避ける。章や段落の長さを機械的にそろえない。
- 原稿に内部の ID、熱量や確信度のラベル、作業用のメモを書かない。媒体の画像の印、コードブロックなど、著者が指示したものは残す。

## Step 3: 検査と報告

1. `check <work-id> --stage review` を実行する。続けて、原稿に `I-` `S-` `O-` `R-` の ID、作業用のコメント、熱量・確信度のラベル（`熱量:` など）、作業のメモが残っていないかを自分で見る（スクリプトが拒否するのは ID とコメントだけ）。
2. 印を返す。
3. 報告する: 原稿の場所と文字数、章ごとに温度をどう表したか（強い箇所は何で立てたか）、`notes.md` に書いた未検証・著者の確認待ち・提案。次の工程は `{{adf:skill authoring:review}}`。

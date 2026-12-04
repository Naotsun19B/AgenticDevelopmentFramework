---
name: outline
description: |
  記事の構成を設計する。Brief・Sources・Intent・Profile から、読者にとって自然な章の順序と、各章の目的・扱う Intent・温度を決め、必須の Intent を脱落させずに配置する。章の長さや温度を機械的にそろえない。
  トリガー: "記事の構成", "outline", "章立てを考えて", "構成案"
---

# Outline

Author Intent を、読者が読む順の章に配置する。

始める前に `{{adf:reference authoring:authoring-principles.md}}`、`{{adf:reference authoring:formats.md}}`、`{{adf:reference authoring:work-handling.md}}` を読む。

## Step 1: work と前提

1. {{adf:arguments}} と `{{adf:reference authoring:work-handling.md}}` §2 で work を決め、印を取る。
2. `check <work-id> --stage outline` を実行する。エラーがあれば構成に進まず、足りないもの（Brief の必須、Intent）を報告して `{{adf:skill authoring:interview}}` へ戻す。
3. `brief.md`、`sources.md`、`intent.md` と、Profile（`profile-paths` で場所を見る。あるものだけ）を読む。方針の優先順位は `{{adf:reference authoring:authoring-principles.md}}` §2。

## Step 2: 章を決める

`outline.md` に、原稿の順で O-xx を並べる。

- 読者の前提知識と目的から、自然に読める順を決める。
- `重要度: 必須` の Intent（`却下` を除く）を、すべてどれかの章に置く。熱量の強い主張を、目立たない補足の章に押し込めない。
- 著者の考えを語る章と、技術を説明する章を分けて意識する。説明の章の温度は `説明的` でよい。すべての章に経験や感想を置かない。
- 同じ主張を複数の章で繰り返さない。章ごとのまとめを前提にしない。
- 章の数・長さ・温度をそろえることを目的にしない。内容が求めるなら非対称でよい。温度を長さや強い言葉の量に置き換えない。
- `公開: 非公開` の Intent は置かない。`背景のみ` の Intent は、本文で言わずに章の書き方を決める材料として置いてよい。
- 著者が構成を指定していれば、それを基準にする。

## Step 3: 検査と確認

1. `check <work-id> --stage draft` がエラー無しで通るまで直す。
2. 次のどれかに当たるときは、章の一覧（見出し、目的、温度、扱う主張の要約）を示して、`{{adf:ask}}` で著者に確かめる。当たらなければ確かめずに進めてよい（報告に書く）。
   - 著者が構成を見たいと言った。
   - 著者が示した構成や順序と違う形にした。
   - `熱量: 強い` 以上の必須の Intent の置き場所に、複数の妥当な案がある。
3. 印を返す。

## Step 4: 報告

章の一覧（見出し、温度、扱う Intent の ID）、著者に確かめずに決めたこと、次の工程 `{{adf:skill authoring:draft}}` を示す。

# 同梱の Profile を init で扱うときの追加の指示

code-style の `init` スキルが、Profile の一覧を取ったあとに読む。このパックに同梱した `adf/*` の Profile に固有の手順だけを書く。Profile ではないので frontmatter は持たない。利用者の置き場所に別の `INIT.md` があれば、そちらは利用者の Profile に、このファイルは `adf/*` に当てる。

## 0. 同梱の Profile とは

- このパックの作者（Naotsun）が自分のプロジェクトで使っている Profile から、個人とプロジェクトの語を除いて同梱したもの。`scripts/check_style.py` の検査は、これらの Profile の規則と節番号に対応している。
- 読み取り専用の参照である。パックの更新で置き換わるので、同梱のファイルを書き換えない。
- 自動では選ばない。利用者が選んだときだけ使う。
- 自分の規約にしたいときは、利用者の置き場所に自分の owner で Profile を作り、`extends` で同梱の Profile を継承する。同梱の Profile と同じ id の Profile を利用者の置き場所に置くと、そちらが優先される。

## 1. 候補の絞り方

`paths` の一致に加えて、次の手がかりで候補を決める。ファイル内容は読まない。

| 手がかり | 示唆される Profile |
|---|---|
| `*.uproject` / `*.uplugin` / `Source/**/*.Build.cs` | `adf/unreal-cpp` |
| `*.h` / `*.cpp` があり Unreal の痕跡がない | `adf/cpp` |
| `*.py` / `pyproject.toml` | `adf/python` |
| どれにも当たらない | `adf/common` のみ |

手がかりは独立に判定する。UE プロジェクトが `Tools/` 配下に Python を持つ場合のように、複数が当たれば全てを候補にする。

## 2. 選択肢の示し方

選択肢には次の説明を添え、同梱の Profile であることを示す。

- `adf/unreal-cpp` — Unreal C++（common → cpp → unreal-cpp を自動で継承し、`.Build.cs` / `.Target.cs` 用の unreal-build-rules も自動で追加）
- `adf/cpp` — 素の C++（common を自動で継承）
- `adf/python` — Python（common を自動で継承）
- `adf/common` — 言語非依存の共通方針のみ

`adf/unreal-build-rules` は `adf/unreal-cpp` を選ぶと自動で加わるので、選択肢として単独では提示しない。

## 3. Copyright 表記の決定（`adf/unreal-cpp` を選んだ場合）

`adf/unreal-cpp` §37 と `adf/unreal-build-rules` §2 は、Copyright の有無と文字列をプロジェクトごとに決めるとしている。`.agents/code-style/overrides/copyright.md`（旧い場所の `.claude/code-style/overrides/copyright.md` を含む）が無ければ、次の 3 つから選んでもらう。組織のプロジェクトに個人用の Copyright を入れないための確認なので、リポジトリの既存ファイルから推測して決めない。

| 選択肢 | 記録する内容 |
|---|---|
| 付けない | Copyright の行を書かない |
| 個人用 | `Copyright <年> <著作者名>. All Rights Reserved.`。著作者名と、制作を始めた年を聞いて埋める。開発が翌年以降に及んだら `<開始年>-<現在の年>` にする |
| 組織用 | 組織の文字列をユーザーに入力してもらい、そのまま使う |

回答を `.agents/code-style/overrides/copyright.md` に命令形式で書く。書いた内容は、生成前のプレビューに含める。ファイルが既にあれば聞かずにそのまま使う。個人用を選んだ場合の例（`<著作者名>` と年は回答で置き換える）:

```markdown
- `.h`・`.cpp`・`.Build.cs`・`.Target.cs`の1行目は`// Copyright 2026 <著作者名>. All Rights Reserved.`にし、2行目を空行にする。
- `Config/DefaultGame.ini`の`CopyrightNotice`にも同じ文字列（`// `を除く）を設定する。
- 制作開始年は2026年。開発が翌年以降に及んだら`2026-<現在の年>`にする。
```

「付けない」を選んだ場合は `- ソースにCopyrightの行を書かない。` と書く。

再実行で「現在の選択を維持して更新」を選んだ場合も、`adf/unreal-cpp` が選択に含まれていて `copyright.md` が無ければ、先にこの確認を行う。

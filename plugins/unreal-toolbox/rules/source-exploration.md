# UE ソース調査の委譲（unreal-toolbox）

## 役割 `{{adf:role unreal-toolbox:source-explorer}}` を使う条件

以下のいずれかに該当する場合に委譲する（1〜2 ファイルの軽い確認はそのまま対応してよい）。

- UE のソースの確認が 3 ファイル以上にまたぐ見込みがある
- クラス責務、呼び出しフロー、ライフサイクル、既存の Editor 実装パターンを把握する必要がある
- Reflection、UHT、Module 境界、AssetTools、Factory、Toolkit、Graph、Slate などの正確な理解が必要
- エンジンのソースに基づく事実確認が必要（「たぶんこう」では不十分な場面）
- Editor 拡張、Graph、Factory、Toolkit、Details customization など Editor 周りは積極的に委譲する

## 依頼の粒度

**1 回の依頼に 1 トピック。** 問いが複数あるなら、役割を複数回（並列で）起動する。1 回の依頼に問いを詰め込むほど、ターン上限で打ち切られやすくなる。

## 返却フォーマット要件

必ず次の形式で返させること。

- Research Topic
- Examined Locations（Module / Class / Function / File）
- Findings
- Implications For Implementation
- Unknowns

## 打ち切られた調査の扱い

返答が上記の形式になっていない、または中身が空だった場合は、ターン上限による打ち切りであり、依頼が大きすぎたという信号。依頼を 1 トピックに分割して、役割を新しく起動し直す（自前の調査へは切り替えない）。

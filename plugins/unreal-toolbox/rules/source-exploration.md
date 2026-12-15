<!-- read-when: UE のエンジンソースや API の調査（委譲条件を先に確認） -->
# UE ソース調査の委譲（unreal-toolbox）

次のどれかに当たるときは、役割 `{{adf:role unreal-toolbox:source-explorer}}` に委譲する（1〜2 ファイルの軽い確認は自分でしてよい）。

- UE のソースの確認が 3 ファイル以上にまたがりそう
- クラス責務・呼び出しフロー・ライフサイクル・既存の Editor 実装パターンの把握が要る
- Reflection、UHT、Module 境界、AssetTools、Factory、Toolkit、Graph、Slate、Details customization などの正確な理解や、エンジンのソースに基づく事実確認が要る（Editor 周りは積極的に委譲する）

1 回の依頼に 1 トピック。問いが複数なら並列で複数起動する（詰め込むとターン上限で打ち切られやすい）。返答が役割の既定の形式（Research Topic〜Unknowns）でないか空なら打ち切りの信号なので、1 トピックに分けて起動し直す（自前の調査へ切り替えない）。

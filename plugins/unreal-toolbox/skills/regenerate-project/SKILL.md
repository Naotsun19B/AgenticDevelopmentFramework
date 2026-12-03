---
name: regenerate-project
description: UBT でプロジェクトファイルを再生成する。プロジェクトで使っている IDE（Rider / Visual Studio、VS Code）を検出してまとめて再生成し、.ai-work のドキュメントをソリューションのツリーに追加する
---

## 手順

以下のコマンドを実行する:

```bash
{{adf:run unreal-toolbox:scripts/regenerate_project.py}}
```

スクリプトは、プロジェクトにある設定から使っている IDE を検出する（`.vscode/tasks.json` があれば VS Code 用、`.idea/` か `*.sln.DotSettings.user` があれば Rider / Visual Studio 用。どちらも無ければ Rider / Visual Studio 用）。
VS Code 用の仕上げ（ワークスペースの設定の復元）は vscode-toolbox パックのスクリプトが行う。そのパックが導入されていなければ、警告を出してその部分だけ飛ばす。

スクリプトが正常終了したら「IDE でプロジェクトをリロードしてください」とユーザーに伝える。
エラーが発生した場合はエラーメッセージをそのまま報告する。

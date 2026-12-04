## S-01 AssetQueue の使い方のメモ
- 種類: 著者のメモ
- 参照先: 会話（2026-11-20）
- 裏付けるもの: AssetQueue の予約・完了の受け取り・取り消し・重複した予約の振る舞い
- 由来: 著者本人
- 公開: 公開可
- 確認: 確認済み

> AssetQueue.Request(path, callback) で予約する。戻り値はハンドル。
> callback はメインスレッドで呼ばれる。重いデコードは callback の中でやらず、Workers.Post でワーカーへ渡す。
> ハンドルの Cancel() で取り消せる。取り消した後は callback は呼ばれない。読み込みが終わった後に Cancel() しても何も起きない。
> 同じ path を 2 回 Request すると、読み込みは 1 回だけで、callback は予約ごとに 1 回ずつ、計 2 回呼ばれる。
> どれもサンプルで確かめた。

## S-02 非同期の読み込みのサンプルコード
- 種類: コード
- 参照先: 会話（2026-11-20）に貼られたサンプルコード
- 裏付けるもの: 予約・完了の受け取り・取り消しのコードの書き方
- 由来: 著者本人
- 公開: 公開可
- 確認: 確認済み

```csharp
var handle = AssetQueue.Request("textures/hero.tex", OnLoaded);

void OnLoaded(Asset asset)
{
    // Runs on the main thread. Hand heavy work to a worker.
    Workers.Post(() => Decode(asset));
}

// When the asset is no longer needed before it finishes loading.
handle.Cancel();
```

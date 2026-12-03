# ADF Unreal C++ Layout Examples

このファイルは`adf/unreal-cpp` Profileの代表例を示す。規則本文と競合する場合は`PROFILE.md`を正とする。

## 1. 振る舞い中心の通常クラス

```cpp
/**
 * A registry that manages document factories.
 */
class FDocumentRegistry
{
public:
	/**
	 * Kind of registration result.
	 */
	enum class ERegisterResult : uint8
	{
		Succeeded,
		AlreadyRegistered,
	};

public:
	// Registers the registry delegates.
	static void Register();

	// Unregisters the registry delegates.
	static void Unregister();

	// Returns the registry instance.
	static FDocumentRegistry& Get();

	// Constructor.
	FDocumentRegistry();

	// Destructor.
	~FDocumentRegistry();

	// Adds the specified factory.
	ERegisterResult AddFactory(const TSharedRef<IDocumentFactory>& InFactory);

private:
	// Removes invalid factories.
	void RemoveInvalidFactories();

private:
	// The registered document factories.
	TArray<TSharedRef<IDocumentFactory>> Factories;
};
```

## 2. 完全なデータ型として使うOptions

```cpp
/**
 * Options used when exporting a document.
 */
USTRUCT()
struct FDocumentExportOptions
{
	GENERATED_BODY()

public:
	// Whether to overwrite an existing output file.
	UPROPERTY(EditAnywhere, Category = "Export")
	bool bOverwriteExistingFile = false;

	// Whether to include internal metadata in the output.
	UPROPERTY(EditAnywhere, Category = "Export")
	bool bIncludeMetadata = true;

	// The scale applied to generated images.
	UPROPERTY(EditAnywhere, Category = "Export", meta = (ClampMin = 0.1f))
	float ImageScale = 1.f;

public:
	// Returns whether the options are valid.
	bool IsValid() const;
};
```

## 3. データコンテナの代替型

```cpp
/**
 * A restricted collection of pulldown rows.
 */
struct FPulldownRows
{
public:
	// The stored pulldown rows.
	TArray<FPulldownRow> Rows;

public:
	// Returns the number of stored rows.
	int32 Num() const;

	// Returns whether the collection contains no rows.
	bool IsEmpty() const;

	// Returns the row at the specified index.
	const FPulldownRow& operator[](const int32 Index) const;
};
```

## 4. Editor Preferences

```cpp
/**
 * Editor preferences for this plugin.
 */
UCLASS(Config = Editor, GlobalUserConfig)
class UDocumentEditorSettings : public UObject
{
	GENERATED_BODY()

public:
	// Whether to show document validation notifications.
	UPROPERTY(EditAnywhere, Config, Category = "Notification")
	bool bShowValidationNotifications;

	// The duration for which notifications remain visible.
	UPROPERTY(EditAnywhere, Config, Category = "Notification", meta = (ClampMin = 0.1f))
	float NotificationExpireDuration;

public:
	// Registers the settings object.
	static void Register();

	// Unregisters the settings object.
	static void Unregister();

	// Returns the mutable settings instance.
	static UDocumentEditorSettings& Get();

	// Constructor.
	UDocumentEditorSettings();

	// UObject interface.
	virtual void PostEditChangeProperty(FPropertyChangedEvent& PropertyChangedEvent) override;
	// End of UObject interface.

private:
	// Handle for the engine pre-exit delegate.
	static FDelegateHandle OnEnginePreExitHandle;
};
```

## 5. 複数継承とoverride順

```cpp
/**
 * An actor that exposes document selection behavior.
 */
class ADocumentActor
	: public AActor
	, public IDocumentSelectable
	, public IDocumentSerializable
{
	GENERATED_BODY()

public:
	// Constructor.
	ADocumentActor();

	// UObject interface.
	virtual void PostInitProperties() override;
	// End of UObject interface.

	// AActor interface.
	virtual void BeginPlay() override;
	// End of AActor interface.

	// IDocumentSelectable interface.
	virtual bool CanSelectDocument() const override;
	// End of IDocumentSelectable interface.

	// IDocumentSerializable interface.
	virtual void SerializeDocument(FArchive& Archive) override;
	// End of IDocumentSerializable interface.

	// Selects the active document.
	void SelectDocument();
};
```

## 6. 非static Delegate

```cpp
class FDocumentTask
{
public:
	// Event called when task progress changes.
	DECLARE_DELEGATE_OneParam(FOnProgressChanged, const float /* Progress */);

public:
	// Constructor.
	FDocumentTask();

	// Sets the progress changed event.
	void SetOnProgressChanged(const FOnProgressChanged& InOnProgressChanged);

private:
	// Event called when task progress changes.
	FOnProgressChanged OnProgressChanged;

	// Handle for the active ticker delegate.
	FDelegateHandle TickerHandle;
};
```

## 7. static Delegate

```cpp
class FDocumentEvents
{
public:
	// Registers the event sources.
	static void Register();

	// Unregisters the event sources.
	static void Unregister();

public:
	// Event called when a document is opened.
	DECLARE_MULTICAST_DELEGATE_OneParam(FOnDocumentOpened, const FString& /* DocumentPath */);
	static FOnDocumentOpened OnDocumentOpened;

private:
	// Whether the event sources are registered.
	static bool bIsRegistered;
};
```

## 8. 長い条件式

```cpp
if (
	Document.IsValid() &&
	Document->CanExport() &&
	Settings.bAllowBackgroundExport
)
{
	ExportDocument(Document.ToSharedRef());
}
```

## 9. 複数行の関数呼び出し

```cpp
ExportDocument(
	Document.ToSharedRef(),
	OutputPath,
	ExportOptions
);
```

## 10. コンストラクタ初期化

```cpp
FDocumentTask::FDocumentTask()
	: State(EState::Uninitialized)
	, Progress(0.f)
	, bWasCancelled(false)
{
}
```

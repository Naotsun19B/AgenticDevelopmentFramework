// Anonymised tool outputs used by the gating and excerpt tests.
// Real transcripts should be added here as they are collected in shadow mode.

export const UHT_ERROR = `Running UnrealHeaderTool UE5 "F:/Projects/Sample/Sample.uproject"
F:/Projects/Sample/Source/Sample/Public/SampleActor.h(42): Error: Unrecognized type 'FMissingStruct' - type must be a UCLASS, USTRUCT, UENUM, or global delegate.
Error: UnrealHeaderTool failed for target 'SampleEditor'
Result: Failed (OtherCompilationError)
Total execution time: 7.41 seconds`

export const LINK_ERROR = `[12/14] Link [x64] UnrealEditor-Sample.dll
Module.Sample.cpp.obj : error LNK2019: unresolved external symbol "public: static class FString const FSampleNames::Default" referenced in function "void __cdecl Use(void)"
F:/Projects/Sample/Binaries/Win64/UnrealEditor-Sample.dll : fatal error LNK1120: 1 unresolved externals
Result: Failed (OtherCompilationError)`

export const SDK_ERROR = `Using 'git status' to determine working set for adaptive non-unity build.
Unable to find installation of Microsoft Visual Studio toolchain (MSVC 14.38).
ERROR: Windows SDK v10.0.22621.0 must be installed in order to build this target.
Result: Failed (SDKNotFound)`

export const BUILD_SUCCESS = `[3/3] WriteMetadata SampleEditor.target
Total time in Parallel executor: 41.25 seconds
Result: Succeeded
Total execution time: 44.02 seconds`

export const WORKER_DONE = `## Result
Task T-012 implemented. Added USampleSubsystem::Reset() and wired it into the editor module shutdown.
## Decisions
None.
## Open questions
None.`

export const WORKER_NEEDS_DECISION = `## Result
Task T-013 stopped before editing.
## Needs lead decision
The design says to persist the cache in Saved/, but Behavior.md requires it to survive a clean. Which one wins?`

export const SECRET_IN_LOG = `curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345" https://api.example.com
api_key=sk-test-abcdefghijklmnopqrstuvwx
request failed: 401`

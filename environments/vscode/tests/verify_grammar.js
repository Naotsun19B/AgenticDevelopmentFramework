// Tokenize a sample of Unreal C++ with the real cpp grammar plus the local
// injection grammar, and print which scopes land on the reflection specifiers.
const fs = require('fs');
const path = require('path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

// Root of the VS Code installation, i.e. the directory holding extensions/cpp.
// It is version-stamped per install, so it has to be supplied:
//   VSCODE_APP_ROOT="<VS Code>/resources/app" node verify_grammar.js
const VSCODE = process.env.VSCODE_APP_ROOT;
if (!VSCODE) {
    console.error('Set VSCODE_APP_ROOT to the resources/app directory of a VS Code install.');
    process.exit(1);
}
const CPP_GRAMMAR = path.join(VSCODE, 'extensions/cpp/syntaxes/cpp.tmLanguage.json');
const C_GRAMMAR = path.join(VSCODE, 'extensions/cpp/syntaxes/c.tmLanguage.json');
const PLATFORM_GRAMMAR = path.join(VSCODE, 'extensions/cpp/syntaxes/platform.tmLanguage.json');
const { extensionDir } = require('./generated_extensions');
const INJECTION = path.join(extensionDir('unreal-cpp-syntax'),
    'syntaxes', 'unreal-reflection.tmLanguage.json');

const SAMPLE = `UCLASS(Blueprintable, meta = (DisplayName = "My Actor"))
class MYGAME_API AMyActor : public AActor
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Stats", meta = (ClampMin = "0.0", UIMin = 0.5))
    float Health = 100.f;

    UFUNCTION(BlueprintCallable, Category = "Stats")
    void Damage(UPARAM(ref) float& Amount);
};

UENUM(BlueprintType)
enum class EMyEnum : uint8
{
    First UMETA(DisplayName = "First Value"),
};

// UPROPERTY(EditAnywhere) inside a comment must stay a comment
const char* S = "UPROPERTY(EditAnywhere) inside a string must stay a string";
int Normal = 42;
`;

const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
const onigLib = oniguruma.loadWASM(wasm.buffer).then(() => ({
    createOnigScanner: (s) => new oniguruma.OnigScanner(s),
    createOnigString: (s) => new oniguruma.OnigString(s),
}));

const sources = {
    'source.cpp': CPP_GRAMMAR,
    'source.c': C_GRAMMAR,
    'source.c.platform': PLATFORM_GRAMMAR,
    'unreal.reflection.injection': INJECTION,
};

const registry = new vsctm.Registry({
    onigLib,
    loadGrammar: (scopeName) => {
        const p = sources[scopeName];
        if (!p) return Promise.resolve(null);
        return Promise.resolve(vsctm.parseRawGrammar(fs.readFileSync(p, 'utf8'), p));
    },
    getInjections: (scopeName) =>
        scopeName === 'source.cpp' ? ['unreal.reflection.injection'] : undefined,
});

registry.loadGrammar('source.cpp').then((grammar) => {
    let ruleStack = vsctm.INITIAL;
    const interesting = [];
    SAMPLE.split('\n').forEach((line, i) => {
        const result = grammar.tokenizeLine(line, ruleStack);
        ruleStack = result.ruleStack;
        for (const token of result.tokens) {
            const text = line.substring(token.startIndex, token.endIndex);
            if (!text.trim()) continue;
            const scopes = token.scopes.join(' ');
            interesting.push({ line: i + 1, text, scopes });
        }
    });

    const check = (label, text, mustInclude, mustNotInclude) => {
        const hits = interesting.filter((t) => t.text === text);
        if (!hits.length) return console.log(`?? ${label}: token "${text}" not produced`);
        const ok = hits.some(
            (h) => h.scopes.includes(mustInclude) && (!mustNotInclude || !h.scopes.includes(mustNotInclude))
        );
        console.log(`${ok ? 'OK ' : 'NG '} ${label.padEnd(46)} "${text}" -> ${hits[0].scopes.split(' ').slice(-2).join(' ')}`);
    };

    console.log('--- specifiers must get the unreal scope ---');
    for (const s of ['Blueprintable', 'EditAnywhere', 'BlueprintReadWrite', 'Category', 'ClampMin', 'UIMin', 'BlueprintCallable', 'BlueprintType', 'DisplayName', 'ref']) {
        check(`specifier ${s}`, s, 'support.type.unreal-reflection-specifier.cpp');
    }

    console.log('--- macro names ---');
    for (const m of ['UCLASS', 'UPROPERTY', 'UFUNCTION', 'UENUM', 'UMETA', 'UPARAM', 'GENERATED_BODY']) {
        check(`macro ${m}`, m, 'entity.name.function.preprocessor.unreal.cpp');
    }

    console.log('--- must NOT be treated as specifiers ---');
    check('normal identifier Health', 'Health', 'variable', 'unreal-reflection-specifier');
    check('normal identifier Normal', 'Normal', 'variable', 'unreal-reflection-specifier');
    check('class keyword', 'class', 'storage.type.class', 'unreal-reflection-specifier');

    const inComment = interesting.filter((t) => t.line === 19 && t.scopes.includes('unreal-reflection-specifier'));
    console.log(`${inComment.length === 0 ? 'OK ' : 'NG '} comment line untouched (${inComment.length} leaked tokens)`);
    const inString = interesting.filter((t) => t.line === 20 && t.scopes.includes('unreal-reflection-specifier'));
    console.log(`${inString.length === 0 ? 'OK ' : 'NG '} string literal untouched (${inString.length} leaked tokens)`);

    console.log('--- nested parens: the outer macro must close on the LAST paren ---');
    const health = interesting.find((t) => t.text === 'Health');
    console.log(`${health && !health.scopes.includes('meta.unreal.reflection') ? 'OK ' : 'NG '} Health is outside the reflection block`);
});

// Match the desktop excerpt lexer. Only text spans are produced, never executable markup.
const keywords = new Set((
  'alignas auto bool break case catch char class constexpr const consteval constinit continue decltype default ' +
  'delete do double else enum explicit extern false float for friend if inline int long mutable namespace new ' +
  'noexcept nullptr operator override private protected public return short signed sizeof static static_cast ' +
  'struct switch template this throw true try typedef typename union unsigned using virtual void volatile while'
).split(' '));

type Kind = 'keyword' | 'type' | 'function' | 'string' | 'number' | 'comment' | 'macro' | 'punct' | 'identifier';

function classify(value: string, tail: string): Kind {
  if (value.startsWith('/*') || value.startsWith('//')) {
    return 'comment';
  }

  if (/^["']/.test(value)) {
    return 'string';
  }

  if (/^\.?\d/.test(value)) {
    return 'number';
  }

  if (keywords.has(value)) {
    return 'keyword';
  }

  if (value === 'TCHAR') {
    return 'type';
  }

  if (/^#|^[A-Z][A-Z0-9_]+$/.test(value)) {
    return 'macro';
  }

  if (!/^[\p{L}_]/u.test(value)) {
    return 'punct';
  }

  if (/^\s*\(/.test(tail)) {
    return 'function';
  }

  if (/^[AFIETUS][A-Z]|^(?:u?int(?:8|16|32|64)|size_t)$/.test(value) || tail.startsWith('::')) {
    return 'type';
  }

  return 'identifier';
}

/** Keep raw lines when an older host returns an unnumbered preview. */
export function highlight(source: string) {
  let comment = false;
  return source.split(/\r?\n/).map((line) => {
    const prefix = /^([> ]) +(\d+)  (.*)$/.exec(line);
    const code = prefix?.[3] ?? line;
    const spans: { value: string; kind: Kind }[] = [];
    const tokens = /\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|#\s*\w+|(?:0x[\da-f]+|0b[01]+|(?:\d[\d']*\.?\d*|\.\d+)(?:e[+-]?\d+)?)[ful]*|[\p{L}_][\p{L}\p{N}_]*|\s+|[\s\S]/giuy;

    if (comment) {
      const end = code.indexOf('*/');
      comment = end < 0;
      tokens.lastIndex = (comment ? code.length : end + 2);
      spans.push({ value: code.slice(0, tokens.lastIndex), kind: 'comment' });
    }

    let match;
    while ((match = tokens.exec(code))) {
      const value = match[0];
      const kind = classify(value, code.slice(tokens.lastIndex));
      comment = value.startsWith('/*') && !value.slice(2).endsWith('*/');
      spans.push({ value, kind });
    }

    return { number: prefix?.[2] ?? '', marked: prefix?.[1] === '>', spans };
  });
}

/** Desktop dark graph and C++ token colors. */
export const dark = {
  bgCanvas: '#0e0f13',
  bgRaised: '#1e2029',
  borderStrong: '#343849',
  textPrimary: '#e8eaf2',
  textSecondary: '#a6abc0',
  accent: '#9d8cff',
  accentContainer: '#2e2a4a',
  codeBg: '#12141b',
  current: '#232636',
  keyword: '#c792ea',
  type: '#82aaff',
  function: '#e8eaf2',
  string: '#c3e88d',
  number: '#f78c6c',
  comment: '#9096ab',
  macro: '#ffcb6b',
  punct: '#a6abc0',
  identifier: '#d6deeb',
} as const;

/** Desktop light graph and C++ token colors. */
export const light = {
  bgCanvas: '#f5f6f8',
  bgRaised: '#fff',
  borderStrong: '#c9ceda',
  textPrimary: '#1a1d26',
  textSecondary: '#4a5064',
  accent: '#6a5ae0',
  accentContainer: '#ece9fd',
  codeBg: '#fafafc',
  current: '#e9ecf3',
  keyword: '#7534dc',
  type: '#2159cc',
  function: '#1a1d26',
  string: '#146f35',
  number: '#ae390c',
  comment: '#60667a',
  macro: '#994608',
  punct: '#5b6172',
  identifier: '#303549',
} as const;

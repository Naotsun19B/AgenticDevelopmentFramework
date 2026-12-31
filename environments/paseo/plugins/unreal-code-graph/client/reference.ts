import { record, type Fields } from '../shared/protocol';
import { parseLink } from './links';

function safe(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 512 ||
    /[\p{Cc}\p{Cf}\x60\\{}]|(?:^|[\s"'(=])\/|:\/|(?:^|\/)\.\.?(?:\/|$)|<[/!a-z]+[\s>]/iu.test(value)
  ) {
    throw new Error('invalid');
  }
  return value.replace(/([*[\]~|<>])/g, '\\$1');
}

/** Normalize layout in C++ types only. Escape template punctuation before validating the text. */
function signaturePart(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('invalid');
  }
  const text = value.replace(/[\r\n\t ]+/g, ' ').trim();
  if (/<[!/]|\b(?:script|iframe|style|object|embed|svg|img)\b(?=[\s>])/iu.test(text) && /</u.test(text)) {
    throw new Error('invalid');
  }
  safe(text.replace(/[<>]/g, ' '));
  return text.replace(/([*[\]~|<>])/g, '\\$1');
}

/** Preserve case-sensitive directory components even on Windows. */
export function sameWorkspacePath(left: string | undefined, right: string): boolean {
  const canonical = (path: string) => (/^[a-z]:[\\/]/i.test(path) ?
    path[0].toUpperCase() + path.slice(1).replaceAll('\\', '/') : path);
  return Boolean(left && right && canonical(left) === canonical(right));
}

/** Keep the complete original locally. Only render the explicitly allowed fields. */
export function draft(reference: Fields, isJapanese: boolean, pin = false): string {
  const { name, label, origin, path, line, column, resolution } = reference;
  if (
    reference.version !== 1 ||
    !Number.isSafeInteger(line) || Number(line) < 1 ||
    !Number.isSafeInteger(column) || Number(column) < 1 ||
    !/^[a-f0-9]{64}$/i.test(String(reference.hash))
  ) {
    throw new Error('invalid');
  }

  const kind = (reference.definition === true ? (isJapanese ? '定義' : 'definition') : safe(reference.kind));
  const signature = [reference.return, name, reference.parameters, reference.qualifiers]
    .filter((part) => part !== undefined && part !== '' && part !== null).map(signaturePart).join(' ');
  const uncertain = (
    resolution !== 'static' ||
    Boolean(reference.local_recovery ?? reference.recovered) ||
    (Array.isArray(reference.conditions) && reference.conditions.length > 0)
  );
  const status = (uncertain ? (isJapanese ? '候補' : 'candidate') : (isJapanese ? '静的解析' : 'static analysis'));
  const lookup = pin && reference.lookup ? record(reference.lookup) : { name, mode: reference.kind === 'call' ? 'calls' : 'declarations' };
  safe(lookup.name);
  if (!['declarations', 'calls', 'related'].includes(String(lookup.mode))) {
    throw new Error('invalid');
  }
  const legacy = 'ucg://v1/symbol?label=' + encodeURIComponent(String(label)) +
    '&name=' + encodeURIComponent(String(lookup.name)) + '&mode=' + lookup.mode +
    (pin ? '&hash=' + reference.hash + '&line=' + line + '&column=' + column : '');
  const link = (pin && typeof reference.link === 'string' ? reference.link : legacy);
  if (link !== legacy) {
    const fields = parseLink(link, String(label));
    if (
      fields.name !== lookup.name || fields.mode !== lookup.mode || fields.hash !== reference.hash ||
      Number(fields.line) !== line || Number(fields.column) !== column || /[<>`()]/u.test(link)
    ) {
      throw new Error('invalid');
    }
  }
  return [
    '[' + safe(label) + '] ' + safe(name) + ' (' + kind + ')',
    safe(origin) + ' / ' + safe(path) + ' ' + line + ':' + column,
    ...(signature === safe(name) ? [] : [signature]),
    status + ' (' + safe(resolution) + ')',
    link,
  ].join('\n');
}

/** Bind share to the latest search, preview and revalidated reference on this port. */
export function selection(label: string, engine?: string) {
  let lookup: Fields | undefined;
  let preview = '';
  let selected = '';
  let verified = '';
  const clear = (): void => {
    preview = '';
    selected = '';
    verified = '';
  };
  function identity(value: unknown): string {
    const reference = record(value);
    if (reference.label !== label || (reference.origin !== label && reference.origin !== engine)) {
      throw new Error('invalid');
    }
    return JSON.stringify({ ...reference, lookup: undefined, link: undefined });
  }
  return {
    clear,
    response(command: Fields, data: Fields) {
      if (data.error) {
        clear();
      } else if (command.op === 'search') {
        clear();
        lookup = { name: command.name, mode: command.mode };
      } else if (command.op === 'preview') {
        clear();
        if (data.reference) {
          preview = identity(data.reference);
        }
      } else if (command.op === 'reference') {
        verified = identity(data);
      }
    },
    accept(message: Fields): Fields | null {
      if (message.reference === null) {
        clear();
        return null;
      }

      const reference = record(message.reference);
      const key = identity(reference);
      if (!lookup || JSON.stringify(lookup) !== JSON.stringify(reference.lookup) || key !== preview) {
        throw new Error('invalid');
      }

      if (message.type === 'selected') {
        selected = key;
        verified = '';
        return null;
      }

      if (message.type !== 'share' || key !== selected || key !== verified) {
        throw new Error('invalid');
      }
      verified = '';
      return reference;
    },
  };
}

/** Re-resolve a single composer immediately before writing. A failed focus must never repeat the edit. */
export function once(
  text: string,
  isCurrent: () => boolean,
): (resolve: () => readonly { prompt: string; setPrompt(value: string): void }[]) => string {
  let used = false;
  return (resolve) => {
    const composers = resolve();
    if (used || !isCurrent() || composers.length !== 1) {
      throw new Error('invalid');
    }
    const [composer] = composers;
    const next = (composer.prompt ? composer.prompt + '\n\n' + text : text);
    used = true;
    composer.setPrompt(next);
    return next;
  };
}

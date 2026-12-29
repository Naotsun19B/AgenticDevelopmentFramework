import type { PendingQuestion } from '../shared/contracts';
import { MAX_IMAGE_BYTES } from '../shared/image-limits';

type AnswerField = HTMLInputElement | HTMLTextAreaElement;

/** Bypass React's value tracker so the host receives the same change as a typed answer. */
function editAnswer(field: AnswerField, value: string): void {
  const prototype = (field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype);
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setter) {
    throw new Error('Missing input setter');
  }

  setter.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Read only clipboard files supplied with the paste event. */
function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_IMAGE_BYTES || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
      reject(new Error('Unsupported image'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

/** Paseo labels its free-text field with the current question, independently of the UI locale. */
export function installImagePaste(
  waiting: () => readonly PendingQuestion[],
  save: (requestId: string, image: string) => Promise<string>,
  translate: (key: 'image.saving' | 'image.remove' | 'image.failed') => string,
): () => void {
  if (typeof document === 'undefined' || !document.createElement || typeof HTMLDialogElement === 'undefined') {
    return () => {};
  }

  const previews = new Map<string, Map<string, string>>();
  const rows = new Map<AnswerField, HTMLElement>();
  const progress = document.createElement('dialog');
  let isSaving = false;
  const requestFor = (field: AnswerField): string | undefined => {
    const label = field.getAttribute('aria-label');
    return waiting().find((pending) => label && pending.questionTexts.includes(label))?.requestId;
  };

  // Other is remounted when navigating between questions. Its value owns the references.
  function refresh(): void {
    const active = new Set(waiting().map((pending) => pending.requestId));
    for (const requestId of previews.keys()) {
      if (!active.has(requestId)) {
        previews.delete(requestId);
      }
    }

    const used = new Set<AnswerField>();
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[aria-label],textarea[aria-label]')
      .forEach((field) => {
        const images = previews.get(requestFor(field) ?? '');
        if (!images) {
          return;
        }

        const matches = Array.from(images.keys()).filter((token) => field.value.includes(token));
        if (!matches.length) {
          return;
        }

        used.add(field);
        const row = rows.get(field) ?? document.createElement('div');
        if (row.isConnected && row.dataset.images === matches.join(' ')) {
          return;
        }

        row.dataset.images = matches.join(' ');
        row.style.cssText = 'display:flex;gap:6px;overflow-x:auto;padding:4px 0';
        row.replaceChildren();
        for (const token of matches) {
          const button = document.createElement('button');
          button.type = 'button';
          button.title = translate('image.remove');
          button.setAttribute('aria-label', button.title);
          button.style.cssText = 'display:flex;cursor:pointer;align-items:center;border-radius:6px;gap:4px';
          const thumbnail = document.createElement('img');
          thumbnail.src = images.get(token) ?? '';
          thumbnail.alt = '';
          thumbnail.style.cssText = 'width:64px;height:44px;object-fit:contain';
          button.append(thumbnail, '×');
          button.onclick = () => {
            if (field.disabled || field.readOnly) {
              return;
            }

            const offset = field.value.indexOf(token);
            if (offset < 0) {
              return;
            }

            const before = field.value.slice(0, offset);
            const after = field.value.slice(offset + token.length);
            editAnswer(field, before + after.replace(/^ /, ''));
            field.focus();
          };
          row.append(button);
        }

        field.parentElement?.after(row);
        rows.set(field, row);
      });

    for (const [field, row] of rows) {
      if (!used.has(field)) {
        row.remove();
        rows.delete(field);
      }
    }

    if (!previews.size) {
      observer.disconnect();
    }
  }

  const observer = new MutationObserver(refresh);
  async function attach(field: AnswerField, requestId: string, files: readonly File[]): Promise<void> {
    isSaving = true;
    progress.textContent = translate('image.saving');
    document.body.append(progress);
    progress.showModal();
    try {
      const additions = new Map<string, string>();
      for (const file of files) {
        const source = await readImage(file);
        if (!progress.open || requestFor(field) !== requestId) {
          return;
        }

        const filePath = await save(requestId, source.slice(source.indexOf(',') + 1));
        additions.set(`"${filePath}"`, source);
      }

      if (!progress.open || !field.isConnected || requestFor(field) !== requestId || field.disabled || field.readOnly) {
        return;
      }

      previews.set(requestId, new Map([...(previews.get(requestId) ?? []), ...additions]));

      observer.observe(document.body, { childList: true, subtree: true });
      const separator = (field.value && !field.value.endsWith(' ') ? ' ' : '');
      editAnswer(field, field.value + separator + Array.from(additions.keys()).join(' ') + ' ');
    } catch {
      if (progress.open) {
        window.alert(translate('image.failed'));
      }
    } finally {
      isSaving = false;
      progress.close();
      progress.remove();
    }
  }

  function paste(event: ClipboardEvent): void {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.disabled || field.readOnly) {
      return;
    }

    const requestId = requestFor(field);
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
    if (!requestId || !files.length || event.defaultPrevented || isSaving) {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    void attach(field, requestId, files);
  }

  const onInput = (): void => {
    if (previews.size) {
      refresh();
    }
  };
  document.addEventListener('paste', paste, true);
  document.addEventListener('input', onInput, true);
  return () => {
    document.removeEventListener('paste', paste, true);
    document.removeEventListener('input', onInput, true);
    observer.disconnect();
    progress.remove();
    rows.forEach((row) => row.remove());
    previews.clear();
  };
}

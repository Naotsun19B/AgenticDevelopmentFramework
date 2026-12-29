import { record, requestLine, type Fields } from '../shared/protocol';
import type { historyFor } from './history';
import { selection } from './reference';

/** Only the initial transfer targets '*'. The opaque document has no host API or management channel. */
export function frameBridge(
  frame: HTMLIFrameElement,
  html: string,
  label: string,
  engine: string | undefined,
  locale: string,
  theme: string,
  send: (line: string) => Promise<boolean>,
  share: (reference: Fields | null) => void,
  notify: (reason: 'ready' | 'offline' | 'reselect') => void,
  history: ReturnType<typeof historyFor>,
  clearHistory: () => void,
  session?: (id: string) => void,
  openPending?: () => boolean,
) {
  const { port1, port2 } = new MessageChannel();
  const evidence = selection(label, engine);
  const pending = new Map<number, { command: Fields; timer: ReturnType<typeof setTimeout> }>();
  const origins = new Set<string>();
  let isClosed = false;
  let isReady = false;
  let queued: Fields | undefined;
  let last = 0;
  let outgoing = Promise.resolve();
  const start = setTimeout(fail, 30000);

  function connect(): void {
    frame.contentWindow?.postMessage({ type: 'ucg.connect', version: 1, locale, theme }, '*', [port2]);
  }

  function close(): void {
    if (isClosed) {
      return;
    }
    isClosed = true;
    frame.removeEventListener('load', connect);
    clearTimeout(start);
    for (const waiting of pending.values()) {
      clearTimeout(waiting.timer);
    }
    pending.clear();
    port1.close();
    port2.close();
  }

  function fail(): void {
    if (!isClosed) {
      close();
      notify('offline');
    }
  }

  port1.onmessageerror = fail;
  port1.onmessage = ({ data }) => {
    if (isClosed) {
      return;
    }

    try {
      const message = record(data);
      if (message.type === 'request') {
        const line = requestLine(message, label);
        const id = Number(message.id);
        if (id <= last || pending.size >= 32) {
          throw new Error('invalid');
        }
        last = id;
        const command = record(message.command);
        if (['search', 'preview', 'clear'].includes(String(command.op))) {
          evidence.clear();
          share(null);
        }
        pending.set(id, { command, timer: setTimeout(fail, 55000) });
        outgoing = outgoing.then(async () => {
          if (!isClosed && !await send(line)) {
            fail();
          }
        }).catch(fail);
      } else if (!isReady && message.type === 'initialized' && message.version === 1 && message.label === label) {
        clearTimeout(start);
        isReady = true;
        notify('ready');
        const reference = (openPending?.() ? undefined : queued ?? history.reopen());
        queued = undefined;
        if (reference) {
          port1.postMessage({ type: 'open', reference });
        }
      } else if (message.type === 'rejected') {
        evidence.clear();
        share(null);
        notify('reselect');
      } else if (isReady && message.type === 'activitySession' && typeof message.agent === 'string') {
        session?.(origins.has(message.agent) ? message.agent : '');
      } else if (isReady && (message.type === 'share' || message.type === 'selected')) {
        share(evidence.accept(message));
        if (message.type === 'share' && message.reference) {
          notify('ready');
        }
        if (message.type === 'selected' && message.reference) {
          history.select(record(message.reference));
          notify('ready');
        }
      }
    } catch {
      evidence.clear();
      share(null);
      notify('reselect');
    }
  };
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.addEventListener('load', connect, { once: true });
  frame.srcdoc = html;

  return {
    close,
    open(reference: Fields) {
      // A user search during the handshake takes precedence over automatic restoration.
      if (!isReady && !isClosed) {
        queued = reference;
      }
      if (isReady && !isClosed) {
        port1.postMessage({ type: 'open', reference });
      }
    },
    receive(message: Fields) {
      const waiting = pending.get(Number(message.id));
      if (!waiting || isClosed) {
        return;
      }

      pending.delete(Number(message.id));
      clearTimeout(waiting.timer);
      const data = record(message.data);
      if (waiting.command.op === 'activity') {
        origins.clear();
        session?.('');
        if (!data.error && Array.isArray(data.events)) {
          for (const raw of data.events) {
            const event = record(raw);
            if (event.agent && event.agent === event.session) {
              origins.add(String(event.agent));
            }
          }
        }
      }

      evidence.response(waiting.command, data);
      port1.postMessage({ ...message, data: history.response(waiting.command, data) });
      if (waiting.command.op === 'clear' && !data.error) {
        clearHistory();
      }
      if (data.error) {
        share(null);
        notify('reselect');
      }
    },
  };
}

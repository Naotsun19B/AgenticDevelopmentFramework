// The contract between the turn-ending guard and whoever classifies a closing
// sentence, and the one way a classifier is asked.
//
// A classifier is a pure codec: it turns a ClosingInput into a transport
// request, and the transport's reply into a ClosingOutcome. The host owns every
// transport (its model client, its HTTP client, its timer), so a classifier
// never touches the network or a model itself, and the guard never knows which
// model or service sits behind a classifier.
//
// Every failure comes back as { ok: false }; the guard then lets its regexes decide.

import { type ClosingDecision, type ClosingInput, type ClosingParseError, validateClosing } from './turn-ending';

/** Tokens one request cost, when the transport reports them. */
export interface ProviderUsage {
  /** Tokens read. */
  input_tokens: number;

  /** Tokens written. */
  output_tokens: number;
}

/** Why a classifier gave no decision. */
export type ClassifierFailure =
  | ClosingParseError
  | 'timeout'
  | 'unavailable'
  | 'api-error'
  | 'http-error'
  | 'empty-reply'
  | 'not-configured'
  | 'not-implemented'
  | 'exception';

/** How much effort a model is asked to spend, where the host's model client takes such a setting. */
export type ModelEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** A completion asked of a model the host reaches through its own client. */
export interface ModelRequest {
  /** Which transport runs the request. */
  kind: 'model';

  /** The model, by the name the host's client knows it under. */
  model: string;

  /** The system prompt. */
  system: string;

  /** The prompt. */
  prompt: string;

  /** Most tokens the reply may have. */
  maxTokens: number;

  /** How much effort the model is asked to spend. */
  effort?: ModelEffortLevel;
}

/** A request sent over HTTP. */
export interface HttpRequest {
  /** Which transport runs the request. */
  kind: 'http';

  /** Where the request goes. */
  url: string;

  /** The HTTP method. */
  method: 'POST' | 'GET';

  /** The request headers. */
  headers: Record<string, string>;

  /** The request body. */
  body?: string;
}

/** A request that cannot be sent now: the classifier is not implemented, has no credential, and so on. */
export interface NoRequest {
  /** Which transport runs the request: none. */
  kind: 'none';

  /** Why nothing is sent. */
  failure: ClassifierFailure;
}

/** What the host runs on a classifier's behalf. */
export type TransportRequest = ModelRequest | HttpRequest | NoRequest;

/**
 * What a transport came back with. A transport that failed before any reply
 * (a timeout, a refused request) is reported as 'failed'.
 */
export type TransportReply =
  | { kind: 'model'; text: string; usage: ProviderUsage }
  | { kind: 'http'; status: number; ok: boolean; text: string }
  | { kind: 'failed'; failure: ClassifierFailure; usage?: ProviderUsage };

/** A reply that carries an answer. */
export type AnsweredReply = Exclude<TransportReply, { kind: 'failed' }>;

/** What a classifier is told besides its input. */
export interface ProviderContext {
  /** The value of the classifier's credential variable, when it declares one. */
  credential?: string;
}

/** A classifier's decision, or why there is none. */
export type ClosingOutcome =
  | { ok: true; decision: ClosingDecision; usage?: ProviderUsage }
  | { ok: false; failure: ClassifierFailure; usage?: ProviderUsage };

/** Someone who can say what kind of sentence closes a turn. */
export interface ClosingClassifier {
  /** Stable id used in settings, records and the status line. */
  readonly id: string;

  /** The environment variable holding this classifier's key, if any. */
  readonly credentialEnv?: string;

  /**
   * The confidence below which the guard ignores this classifier's label and
   * the regexes decide; the guard's general floor when absent. A classifier
   * whose confidence is a calibrated probability can ask for a different floor.
   */
  readonly confidenceMin?: number;

  /** Turns the question into the request the host sends. */
  request(input: ClosingInput, context: ProviderContext): TransportRequest;

  /** Turns the transport's reply into a decision. */
  interpret(reply: AnsweredReply): ClosingOutcome;
}

/** Runs one request on the host's transports, within a time limit. Must not throw for a transport failure. */
export type SendRequest = (request: TransportRequest, timeoutMs: number) => Promise<TransportReply>;

/** What one classification runs with. */
export interface ClassifyOptions {
  /** The value of the classifier's credential variable, when it declares one. */
  credential?: string;

  /** How long the transport may take, in milliseconds. */
  timeoutMs: number;
}

/**
 * Asks a classifier about one closing sentence and returns its decision, or why there is none.
 *
 * Never throws. A classifier's own parse is not trusted: its decision is
 * checked against the schema once more before it is returned.
 */
export async function classifyClosing(
  classifier: ClosingClassifier,
  input: ClosingInput,
  send: SendRequest,
  options: Readonly<ClassifyOptions>,
): Promise<ClosingOutcome> {
  try {
    const request = classifier.request(input, { credential: options.credential });
    const reply = await send(request, options.timeoutMs);
    if (reply.kind === 'failed') {
      return { ok: false, failure: reply.failure, usage: reply.usage };
    }

    const outcome = classifier.interpret(reply);
    if (!outcome.ok) {
      return outcome;
    }

    const checked = validateClosing(outcome.decision);

    return (
      checked.ok ?
      { ...outcome, decision: checked.decision } :
      { ok: false, failure: checked.error, usage: outcome.usage }
    );
  } catch {
    return { ok: false, failure: 'exception' };
  }
}

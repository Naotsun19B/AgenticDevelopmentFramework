// Builds the small, redacted snapshot a provider classifies. The router must
// not become a context cost of its own, so every field is capped and the
// transcript, full logs and environment are never included.

export type RoutingEvent = 'user_prompt' | 'tool_result'

export type RoutingInput = {
  event: RoutingEvent
  current_model: string | null
  user_goal: string
  active_workflow: string | null
  last_tool?: string
  last_tool_role?: string
  result_status?: 'ok' | 'error'
  result_excerpt?: string
  recent_actions: string[]
  retry_count: number
}

export const GOAL_LIMIT = 1200
export const EXCERPT_LIMIT = 3000
export const EXCERPT_TAIL = 1200
const ERROR_LINE_LIMIT = 15
const ERROR_LINE_WIDTH = 240
const RECENT_ACTION_LIMIT = 6

const ERROR_LINE = /\b(error|fatal|failed|failure|exception|unresolved|cannot|not found|denied)\b|LNK\d{4}|C\d{4}:/i

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b(api[_-]?key|token|secret|password|passwd)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi,
]

export const redact = (text: string): string =>
  SECRET_PATTERNS.reduce(
    (out, pattern) =>
      out.replace(pattern, (match, name?: string, sep?: string) =>
        typeof name === 'string' && typeof sep === 'string' ? `${name}${sep}[REDACTED]` : '[REDACTED]',
      ),
    text,
  )

export const truncateMiddle = (text: string, limit: number): string => {
  if (text.length <= limit) {
    return text
  }
  const marker = '\n…\n'
  const head = Math.floor((limit - marker.length) / 2)
  const tail = limit - marker.length - head

  return text.slice(0, head) + marker + text.slice(text.length - tail)
}

export const goalExcerpt = (text: string): string => redact(truncateMiddle(text.trim(), GOAL_LIMIT))

// Error-like lines first (where build and tool failures usually say why),
// then the tail of the output (where the summary usually is).
export const resultExcerpt = (text: string): string => {
  const lines = text.split(/\r?\n/)
  const errors = lines
    .filter(line => ERROR_LINE.test(line))
    .slice(0, ERROR_LINE_LIMIT)
    .map(line => (line.length > ERROR_LINE_WIDTH ? `${line.slice(0, ERROR_LINE_WIDTH)}…` : line))
  const tail = text.length > EXCERPT_TAIL ? text.slice(text.length - EXCERPT_TAIL) : text
  const body = errors.length > 0 ? `[error lines]\n${errors.join('\n')}\n[tail]\n${tail}` : tail

  return redact(truncateMiddle(body, EXCERPT_LIMIT))
}

export const pushRecentAction = (actions: readonly string[], action: string): string[] =>
  [...actions, action].slice(-RECENT_ACTION_LIMIT)

// FNV-1a; a cache key, not a security boundary.
export const hashText = (text: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }

  return (hash >>> 0).toString(16)
}

export const cacheKey = (input: RoutingInput): string =>
  [
    input.event,
    hashText(input.user_goal),
    hashText(input.result_excerpt ?? ''),
    input.last_tool ?? '',
    input.last_tool_role ?? '',
    input.active_workflow ?? '',
  ].join('|')

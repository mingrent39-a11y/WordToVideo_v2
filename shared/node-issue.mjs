import { cleanIssueMessage } from './agent-error-log.mjs';

// Tag errors at a known boundary. Keep the original cause for local debugging.
export class NodeFailure extends Error {
  constructor(code, message, { cause, ...context } = {}) {
    super(message, { cause });
    Object.assign(this, context, { code });
  }
}

// Preserve the original exception, including SyntaxError and gateway-specific fields.
export function annotateError(error, context) {
  if (error instanceof Error && Object.isExtensible(error)) return Object.assign(error, context);
  return Object.assign(new Error(error?.message ?? String(error), {cause:error}), context);
}

const statusCodes = {
  needs_input: 'USER_INPUT_REQUIRED', needs_review: 'USER_INPUT_REQUIRED',
  blocked: 'UPSTREAM_MISSING', invalid_input: 'INVALID_INPUT', invalid_output: 'MODEL_OUTPUT_INVALID',
  needs_reframe: 'REFRAME_REQUIRED', unknown: 'SUBMISSION_UNKNOWN',
};

function classify(error) {
  for (let current = error, depth = 0; current && depth < 6; current = current.cause, depth++) {
    if (current instanceof NodeFailure) return current.code;
    if (current.nodeCode) return current.nodeCode;
    if (current.name === 'AbortError') return 'CANCELLED';
    if (current.stage === 'configure') return 'CONFIG_INVALID';
    if (Object.hasOwn(statusCodes, current.status)) return statusCodes[current.status];
    // Older gateways only carry the HTTP status in their diagnostic string.
    const text = current.message ?? current.issue ?? current;
    const http = Number(current.http_status ?? (Number(current.status) || /\bHTTP (\d{3})\b/.exec(text)?.[1]));
    if ([401, 403].includes(http)) return 'AUTH_FAILED';
    if (http === 429) return 'RATE_LIMITED';
    if ([408, 502, 503, 504].includes(http)) return 'SERVICE_UNAVAILABLE';
    if (http >= 400 && http < 600) return 'SERVICE_ERROR';
    if (['EAI_AGAIN', 'ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(current.code)
        || current.name === 'TimeoutError') return 'SERVICE_UNAVAILABLE';
    if (current.code === 'ART_PLAN_TRUNCATED') return 'MODEL_OUTPUT_INVALID';
  }
  return 'NODE_FAILED';
}

// Only emit small, serializable diagnostics. Never copy the request, response or stack.
export function nodeIssue(source, context = {}) {
  const code = context.code ?? classify(source);
  const issue = {
    code,
    message: cleanIssueMessage(source?.message ?? source?.issue ?? source?.reason ?? source) || '节点执行失败',
    retryable: context.retryable ?? ['MODEL_OUTPUT_INVALID', 'RATE_LIMITED', 'SERVICE_UNAVAILABLE'].includes(code),
  };
  for (const key of ['scene_id', 'shot_id', 'location_id', 'asset_id']) {
    const id = context[key] ?? source?.[key];
    if (typeof id === 'string' && id) issue[key] = id;
  }
  return issue;
}

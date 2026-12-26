export function interactionTransport(env) {
  const ms=Number(env.INTERACTION_TIMEOUT_MS);
  return {
    timeoutMs:Number.isSafeInteger(ms) && ms>0 && ms<=2_147_483_647?ms:600_000,
    stream:env.INTERACTION_STREAM!=='off'
  };
}

export async function readChatStream(response, key, onContent, onUsage) {
  if (!response.body) throw new Error('模型网关返回了空的流式响应');
  const stream = response.body.pipeThrough(new TextDecoderStream());
  let buffer = '';
  let dataLines = [];
  let content = '';
  let finishReason = null;
  let completionTokens = null;

  async function readEvent() {
    if (!dataLines.length) return false;
    const data = dataLines.join('\n');
    dataLines = [];
    if (data.trim() === '[DONE]') return true;
    let event;
    try { event = JSON.parse(data); }
    catch { throw new Error('模型网关返回了无效的流式事件'); }
    if (event?.error) {
      const message = event.error.message;
      throw new Error(typeof message === 'string'
        ? '网关流式响应报错：' + message.replaceAll(key, '[已隐藏]').slice(0, 500)
        : '网关流式响应报错');
    }
    const choice = event?.choices?.find(item => item.index === 0) || event?.choices?.[0];
    if (Number.isInteger(event?.usage?.completion_tokens)) completionTokens = event.usage.completion_tokens;
    if (event?.usage || event?.cost != null || event?.total_cost != null || event?.cost_usd != null)
      onUsage?.(event);
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta.length) {
      if (!content) await onContent?.();
      content += delta;
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    return false;
  }

  function readLine(line) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) return readEvent();
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    return false;
  }

  for await (const chunk of stream) {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (await readLine(line)) return { content, finishReason, completionTokens };
    }
  }
  if ((buffer && await readLine(buffer)) || await readEvent() || finishReason) {
    return { content, finishReason, completionTokens };
  }
  throw new Error('模型网关流式响应提前中断，未收到结束标记');
}

const FABLE_ACTION_MAX_TOKENS = 24_576;

export function actionModelSettings(model, env) {
  const configuredMaxTokens = Number(env.ACTION_MAX_TOKENS);
  const isFable = model === 'claude-fable-5-2';
  const maxTokens = Number.isSafeInteger(configuredMaxTokens) && configuredMaxTokens > 0
    ? configuredMaxTokens
    : isFable ? FABLE_ACTION_MAX_TOKENS : undefined;
  return { maxTokens, reasoningEffort: isFable ? 'low' : undefined };
}

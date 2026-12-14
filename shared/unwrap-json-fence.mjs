export function unwrapJsonFence(content) {
  if (typeof content !== 'string') return content;
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const inlineFenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (inlineFenced) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      return inlineFenced[1].trim();
    }
  }
  return trimmed;
}

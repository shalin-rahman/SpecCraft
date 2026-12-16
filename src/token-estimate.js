// Token estimate (product scope §6.11, spec 015). Provider-independent and deterministic; budgets keep a 10% margin
// because this is an estimate, not a tokenizer.
export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 4);
}

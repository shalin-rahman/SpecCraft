// Token estimate (product scope §6.11, spec 015). Provider-independent and deterministic; budgets keep a 10% margin
// because this is an estimate, not a tokenizer.
// Named in every context manifest (D-50), so a reader knows the budget is checked against this estimate, not a model's tokenizer.
export const TOKEN_ESTIMATOR = "chars/4";

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 4);
}

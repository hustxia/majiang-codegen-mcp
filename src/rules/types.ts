/** 护栏规则结构（与主仓库 gen_guardrail_rule 表对应） */
export interface GuardrailRule {
  code: string;
  industry: string;
  category: "BLACKLIST" | "WHITELIST" | "CONFLICT" | "BOUNDARY" | "CLARIFY" | string;
  severity: "BLOCK" | "WARN" | "INFO" | string;
  triggerType: "KEYWORD" | "MISSING" | "COMBO" | "CLARIFY" | string;
  triggerExpr: string;
  title: string;
  reason: string;
  suggestion: string;
  sortNo: number;
}

export interface GuardrailRuleFile {
  meta: { source: string; exportedAt: string; count: number; industries: string[] };
  rules: GuardrailRule[];
}

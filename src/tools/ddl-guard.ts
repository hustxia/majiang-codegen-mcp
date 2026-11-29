/**
 * ddl_guard —— 需求文本 + DDL 双输入的护栏体检（纯函数，无 I/O）。
 *
 * 两类检查：
 * 1) 规则引擎（数据源：主仓库 V9.25.1 种子导出的 guardrail-rules.json，28 条）：
 *    KEYWORD(BLACKLIST/BOUNDARY)：命中即报，BLOCK→error / WARN→warn；
 *    MISSING(WHITELIST)：moduleKeyword 未出现即报；
 *    COMBO(CONFLICT)：有关键词命中时提示澄清（有 answers 时精确判定）；
 *    CLARIFY：列出待澄清问题。
 * 2) DDL 静态契约（来自主仓库模板注册表真实翻车口径）：
 *    审计列显式声明（create_time/update_time/create_by/update_by/deleted 应由 BaseEntity 提供）；
 *    状态列/备注列覆盖率 ≥85%；单表业务列 ≥8；表名列名 snake_case。
 */
import { parseDdl } from "./table-diff.js";
import type { GuardrailRule } from "../rules/types.js";

export interface DdlGuardInput {
  industry?: string;
  systemName?: string;
  description?: string;
  moduleNames?: string[];
  /** 需求/说明文本（未提供时与 description 合并参与关键词匹配） */
  text?: string;
  /** 全量建表 DDL（可选，提供时执行 DDL 契约检查） */
  ddl?: string;
  /** 澄清问题答案（可选，key=questionCode） */
  answers?: Record<string, string>;
}

export interface DdlGuardFinding {
  severity: "error" | "warn" | "info";
  source: "rule" | "ddl";
  code: string;
  title: string;
  detail: string;
  suggestion: string;
}

const SEVERITY_MAP: Record<string, DdlGuardFinding["severity"]> = {
  BLOCK: "error",
  WARN: "warn",
  INFO: "info",
};

const AUDIT_COLUMNS = new Set(["create_time", "update_time", "create_by", "update_by", "deleted"]);

function comboExpr(expr: string): { questionCode: string; answer: string; keyword: string } {
  const j = JSON.parse(expr) as { questionCode: string; answer: string; keyword: string };
  return j;
}

function missingExpr(expr: string): { moduleKeyword: string } {
  return JSON.parse(expr) as { moduleKeyword: string };
}

export function checkSystem(rules: GuardrailRule[], input: DdlGuardInput): DdlGuardFinding[] {
  const findings: DdlGuardFinding[] = [];
  const matched = input.industry
    ? rules.filter((r) => r.industry === input.industry)
    : rules;
  const corpus = [input.systemName, input.description, input.text, ...(input.moduleNames ?? [])]
    .filter(Boolean)
    .join("\n");

  for (const rule of matched) {
    const sev = SEVERITY_MAP[rule.severity] ?? "info";
    if (rule.triggerType === "KEYWORD") {
      const re = new RegExp(rule.triggerExpr.split("|").join("|"), "i");
      if (re.test(corpus)) {
        findings.push({
          severity: sev, source: "rule", code: rule.code, title: rule.title,
          detail: `命中关键词模式「${rule.triggerExpr}」。${rule.reason}`,
          suggestion: rule.suggestion,
        });
      }
    } else if (rule.triggerType === "MISSING") {
      const kw = missingExpr(rule.triggerExpr).moduleKeyword;
      if (corpus && !new RegExp(kw, "i").test(corpus)) {
        findings.push({
          severity: sev, source: "rule", code: rule.code, title: rule.title,
          detail: `描述与模块清单中未出现「${kw}」。${rule.reason}`,
          suggestion: rule.suggestion,
        });
      }
    } else if (rule.triggerType === "COMBO") {
      const expr = comboExpr(rule.triggerExpr);
      const kwHit = expr.keyword && new RegExp(expr.keyword.split("|").join("|"), "i").test(corpus);
      const answered = input.answers?.[expr.questionCode];
      if (kwHit && answered === undefined) {
        findings.push({
          severity: "info", source: "rule", code: rule.code, title: `${rule.title}（待澄清）`,
          detail: `命中关键词「${expr.keyword}」，但未提供问题 ${expr.questionCode} 的答案，无法精确判定组合冲突。`,
          suggestion: `回答澄清问题 ${expr.questionCode} 后重新检查；规则口径：${expr.answer} 时冲突。`,
        });
      } else if (kwHit && answered === expr.answer) {
        findings.push({
          severity: sev, source: "rule", code: rule.code, title: rule.title,
          detail: `${expr.questionCode}=${answered} 且命中「${expr.keyword}」，构成组合冲突。${rule.reason}`,
          suggestion: rule.suggestion,
        });
      }
    } else if (rule.triggerType === "CLARIFY") {
      findings.push({
        severity: "info", source: "rule", code: rule.code, title: `${rule.title}（澄清问题）`,
        detail: rule.reason || "该行业存在需前置澄清的事项。",
        suggestion: rule.suggestion,
      });
    }
  }
  return findings;
}

export function checkDdl(ddl: string): DdlGuardFinding[] {
  const findings: DdlGuardFinding[] = [];
  const tables = parseDdl(ddl);
  if (!tables.length) return findings;

  for (const t of tables) {
    // 1) 审计列撞名：BaseEntity 已提供，显式声明会在生成物中产生冲突
    const audit = [...t.columns.keys()].filter((c) => AUDIT_COLUMNS.has(c));
    if (audit.length) {
      findings.push({
        severity: "error", source: "ddl", code: `DDL-AUDIT-${t.name}`,
        title: "审计列不应在业务表 DDL 中显式声明",
        detail: `表 ${t.name} 显式声明了 ${audit.join(", ")}；Majiang CodeGen 的 BaseEntity 已统一提供这些列，撞名会导致生成物字段重复/覆盖。`,
        suggestion: "从业务 DDL 中移除审计列，交给基座统一注入。",
      });
    }
    // 2) 单表业务列下限
    if (t.columns.size > 0 && t.columns.size < 8) {
      findings.push({
        severity: "warn", source: "ddl", code: `DDL-THIN-${t.name}`,
        title: "单表业务列过少",
        detail: `表 ${t.name} 仅 ${t.columns.size} 列（阈值 8），通常是主数据/字典粒度不足或拆表过细。`,
        suggestion: "检查是否漏掉状态、排序、备注等常规业务列，或该表应并入主数据。",
      });
    }
    // 3) 命名规范：snake_case
    const badNames = [t.name, ...t.columns.keys()].filter((n) => !/^[a-z][a-z0-9_]*$/.test(n));
    if (badNames.length) {
      findings.push({
        severity: "warn", source: "ddl", code: `DDL-NAME-${t.name}`,
        title: "命名不符合 snake_case",
        detail: `表 ${t.name} 中不符合规范的标识符：${badNames.join(", ")}。`,
        suggestion: "统一改为小写 snake_case，避免生成物手工改名。",
      });
    }
  }

  // 4) 状态列覆盖率
  const stCoverage = tables.filter((t) =>
    [...t.columns.keys()].some((c) => c === "status" || c.endsWith("_status"))
  ).length / tables.length;
  if (stCoverage < 0.85) {
    findings.push({
      severity: "warn", source: "ddl", code: "DDL-STATUS-COVERAGE",
      title: "状态列覆盖率不足",
      detail: `仅 ${(stCoverage * 100).toFixed(1)}% 的表有 status/status 列（阈值 85%）；列表页普遍需要启停筛选。`,
      suggestion: "为业务表补充 status tinyint（0=正常 1=停用），或确认该表确无启停语义。",
    });
  }
  // 5) 备注列覆盖率
  const rmCoverage = tables.filter((t) =>
    [...t.columns.keys()].some((c) => c.includes("remark") || c.includes("comment"))
  ).length / tables.length;
  if (rmCoverage < 0.85) {
    findings.push({
      severity: "warn", source: "ddl", code: "DDL-REMARK-COVERAGE",
      title: "备注列覆盖率不足",
      detail: `仅 ${(rmCoverage * 100).toFixed(1)}% 的表有 remark 类列（阈值 85%），审核驳回等场景缺备注会返工。`,
      suggestion: "为业务表补充 remark varchar(512)。",
    });
  }
  return findings;
}

export function renderGuardReport(input: DdlGuardInput, findings: DdlGuardFinding[]): string {
  const lines: string[] = [];
  const scope = input.industry ? `行业 ${input.industry}` : "全行业规则";
  lines.push(`## ddl_guard 体检报告（${scope}${input.systemName ? ` · ${input.systemName}` : ""}）`);
  const errors = findings.filter((f) => f.severity === "error").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const infos = findings.filter((f) => f.severity === "info").length;
  lines.push(`共 ${findings.length} 项发现：${errors} error / ${warns} warn / ${infos} info。`);
  for (const f of findings) {
    lines.push(`- [${f.severity.toUpperCase()}] ${f.code} · ${f.title}`);
    lines.push(`  ${f.detail}`);
    lines.push(`  建议: ${f.suggestion}`);
  }
  if (!findings.length) lines.push("全部通过，未命中任何护栏规则或 DDL 契约问题。");
  return lines.join("\n");
}

/**
 * 护栏规则导出器：从主仓库 V9.25.1 种子 SQL 解析 gen_guardrail_rule 元组，
 * 生成 src/rules/guardrail-rules.json（ddl_guard 独立工具的数据源）。
 *
 * 用法：node --import tsx scripts/export-guardrail-rules.ts <seed.sql> [输出路径]
 * 同步约定：主仓库种子变更后需重新导出（方案第六节防漂移措施，后续接入主仓库 CI）。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { GuardrailRule } from "../src/rules/types.js";

/** SQL 单引号字符串常量：支持 '' 转义 */
function readString(sql: string, i: number): { value: string; next: number } {
  if (sql[i] !== "'") throw new Error(`expected ' at ${i}`);
  let out = "";
  i++;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      if (sql[i + 1] === "'") {
        out += "'";
        i += 2;
      } else return { value: out, next: i + 1 };
    } else {
      out += ch;
      i++;
    }
  }
  throw new Error("unterminated string literal");
}

/** 解析一个 (...) 元组，返回顶层逗号切分的原始 token 列表（保留字符串引号语义） */
function parseTuple(sql: string, start: number): { tokens: string[]; next: number } | null {
  while (start < sql.length && /\s/.test(sql[start])) start++;
  if (sql[start] !== "(") return null;
  let i = start + 1;
  let depth = 1;
  const tokens: string[] = [];
  let current = "";
  let inString = false;
  const flush = () => {
    tokens.push(current.trim());
    current = "";
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (inString) {
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          current += "''";
          i += 2;
          continue;
        }
        inString = false;
      }
      current += ch;
      i++;
      continue;
    }
    if (ch === "'") {
      inString = true;
      current += ch;
      i++;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") {
      depth--;
      if (depth === 0) {
        flush();
        return { tokens, next: i + 1 };
      }
    }
    if (ch === "," && depth === 1) {
      flush();
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  throw new Error("unterminated tuple");
}

function unquote(token: string): string {
  token = token.trim();
  if (token.startsWith("'") && token.endsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
  return token;
}

const COLUMN_ORDER = [
  "id", "rule_code", "industry", "category", "severity", "trigger_type",
  "trigger_expr", "title", "reason", "suggestion", "sort_no", "enabled", "create_time",
] as const;

export function parseGuardrailSeed(sql: string): GuardrailRule[] {
  const anchor = sql.indexOf("INSERT INTO gen_guardrail_rule");
  if (anchor < 0) throw new Error("种子文件中未找到 gen_guardrail_rule 的 INSERT 语句");
  const valuesIdx = sql.indexOf("VALUES", anchor);
  const endIdx = sql.indexOf("ON DUPLICATE KEY", valuesIdx);
  const body = sql.slice(valuesIdx + "VALUES".length, endIdx < 0 ? undefined : endIdx);

  const rules: GuardrailRule[] = [];
  let i = 0;
  while (true) {
    while (i < body.length) {
      if (/\s/.test(body[i]) || body[i] === ",") {
        i++;
      } else if (body.startsWith("--", i)) {
        const eol = body.indexOf("\n", i);
        i = eol < 0 ? body.length : eol + 1;
      } else break;
    }
    if (i >= body.length || body[i] !== "(") break;
    const tuple = parseTuple(body, i);
    if (!tuple) break;
    const raw = tuple.tokens.map((t) => (t.startsWith("'") ? unquote(t) : t));
    if (raw.length !== COLUMN_ORDER.length) {
      throw new Error(`元组列数不符：期望 ${COLUMN_ORDER.length}，实际 ${raw.length}`);
    }
    const row: Record<string, string> = {};
    COLUMN_ORDER.forEach((col, idx) => (row[col] = raw[idx]));
    rules.push({
      code: row["rule_code"],
      industry: row["industry"],
      category: row["category"],
      severity: row["severity"],
      triggerType: row["trigger_type"],
      triggerExpr: row["trigger_expr"],
      title: row["title"],
      reason: row["reason"],
      suggestion: row["suggestion"],
      sortNo: Number(row["sort_no"]) || 0,
    });
    i = tuple.next;
  }
  return rules;
}

export function main(): void {
  const seedPath = process.argv[2];
  const outPath = process.argv[3] ?? "src/rules/guardrail-rules.json";
  if (!seedPath) {
    console.error("用法: node --import tsx scripts/export-guardrail-rules.ts <V9.25.1种子.sql> [输出.json]");
    process.exit(1);
  }
  const rules = parseGuardrailSeed(readFileSync(seedPath, "utf-8"));
  const industries = [...new Set(rules.map((r) => r.industry))];
  const payload = {
    meta: {
      source: "V9.25.1__guardrail_seed.sql (Majiang CodeGen M2.1)",
      exportedAt: new Date().toISOString().slice(0, 10),
      count: rules.length,
      industries,
    },
    rules,
  };
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  console.log(`导出 ${rules.length} 条规则 → ${outPath}，行业: ${industries.join(", ")}`);
}

if (process.argv[1] && process.argv[1].endsWith("export-guardrail-rules.ts")) main();

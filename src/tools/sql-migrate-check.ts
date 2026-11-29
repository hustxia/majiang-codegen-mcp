/**
 * sql_migrate_check —— SQL 迁移脚本静态体检（纯函数，无 I/O）。
 * 检查规则来自 Majiang CodeGen CI 真实翻车记录（GitHub verify 门禁）：
 *  - 裸 ADD COLUMN 撞已有列 → ERROR 1060 Duplicate column
 *  - 字典序执行 V9.21.1 排在 V9.21 前 → ERROR 1146 Table doesn't exist
 *  - CREATE TABLE 不带 IF NOT EXISTS → 重跑 ERROR 1050
 *  - 迁移脚本内含 CREATE DATABASE / USE → 全新库 CI 执行中断
 *  - DELIMITER 语句 → JDBC/Spring script 解析器不认识
 */

export interface SqlFile {
  name: string;
  content: string;
}

export interface Finding {
  severity: "error" | "warn" | "info";
  rule: string;
  file: string;
  line: number;
  message: string;
  fix?: string;
}

const CONDITIONAL_DDL_FIX =
  "改为条件 DDL：SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '<表>' AND column_name = '<列>'); SET @s := IF(@c = 0, 'ALTER TABLE <表> ADD COLUMN ...', 'SELECT 1'); PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;";

/** 解析文件名里的数字版本号：V9.21.2 → [9,21,2]，无法解析返回 null */
export function parseVersion(name: string): number[] | null {
  const m = name.match(/^V(\d+(?:\.\d+)*)/i);
  if (!m) return null;
  const parts = m[1].split(".").map(Number);
  return parts.every((n) => Number.isFinite(n)) ? parts : null;
}

/** 字典序与数字版本序不一致时，返回第一对错序的文件名 */
export function firstOrderMismatch(names: string[]): [string, string] | null {
  const lexSorted = [...names].sort();
  const numSorted = [...names].sort((a, b) => {
    const va = parseVersion(a) ?? [Number.MAX_SAFE_INTEGER];
    const vb = parseVersion(b) ?? [Number.MAX_SAFE_INTEGER];
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      const d = (va[i] ?? 0) - (vb[i] ?? 0);
      if (d !== 0) return d;
    }
    return a.localeCompare(b);
  });
  for (let i = 0; i < lexSorted.length; i++) {
    if (lexSorted[i] !== numSorted[i]) return [lexSorted[i], numSorted[i]];
  }
  return null;
}

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split("\n").length;
}

export function checkMigrations(files: SqlFile[]): Finding[] {
  const findings: Finding[] = [];

  for (const file of files) {
    // 1) 裸 ADD COLUMN（无 information_schema 条件判断的 ALTER ... ADD COLUMN）
    const bareAdd = /ALTER\s+TABLE\s+`?[\w]+`?\s+ADD\s+(?:COLUMN\s+(?!IF\s+NOT\s+EXISTS))/gi;
    let m: RegExpExecArray | null;
    while ((m = bareAdd.exec(file.content)) !== null) {
      const hasConditional = /information_schema/i.test(file.content);
      if (!hasConditional) {
        findings.push({
          severity: "error",
          rule: "bare-add-column",
          file: file.name,
          line: lineOf(file.content, m.index),
          message:
            "裸 ALTER TABLE ... ADD COLUMN 在已有该列的库上重跑会报 ERROR 1060 (Duplicate column)。这是 Majiang CodeGen CI 门禁真实翻车过的坑。",
          fix: CONDITIONAL_DDL_FIX,
        });
      }
    }

    // 2) CREATE TABLE 缺 IF NOT EXISTS
    const createTable = /CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/gi;
    while ((m = createTable.exec(file.content)) !== null) {
      findings.push({
        severity: "warn",
        rule: "create-table-no-if-not-exists",
        file: file.name,
        line: lineOf(file.content, m.index),
        message: "CREATE TABLE 未加 IF NOT EXISTS，脚本重跑会报 ERROR 1050 (Table already exists)。",
        fix: "改为 CREATE TABLE IF NOT EXISTS ...（种子/补丁脚本建议同时保证内容幂等）。",
      });
    }

    // 3) 迁移脚本里的建库/切换库语句
    const dbStmt = /^\s*(CREATE\s+(?:DATABASE|SCHEMA)\b[^;]*;|USE\s+`?\w+`?\s*;)/gim;
    while ((m = dbStmt.exec(file.content)) !== null) {
      findings.push({
        severity: "error",
        rule: "db-statement-in-migration",
        file: file.name,
        line: lineOf(file.content, m.index),
        message:
          "迁移脚本内含 CREATE DATABASE / USE 语句，CI 全新库按脚本逐个执行时会中断（目标库由执行器决定）。",
        fix: "把建库语句移到部署文档或执行器参数，迁移文件只含表级 DDL/DML。",
      });
    }

    // 4) DELIMITER（JDBC ScriptUtils / Spring SQL init 不支持）
    const delimiter = /^\s*DELIMITER\b/gim;
    while ((m = delimiter.exec(file.content)) !== null) {
      findings.push({
        severity: "warn",
        rule: "delimiter-statement",
        file: file.name,
        line: lineOf(file.content, m.index),
        message: "DELIMITER 语句只有 mysql CLI 认识，JDBC/Spring SQL 初始化解析器会原样下发导致语法错误。",
        fix: "改用 JDBC 兼容写法（触发器/存储过程用 BEGIN...END 且确保驱动支持，或拆到 CLI 专用脚本）。",
      });
    }
  }

  // 5) 字典序 vs 数字版本序
  const mismatch = firstOrderMismatch(files.map((f) => f.name));
  if (mismatch) {
    findings.push({
      severity: "error",
      rule: "lexicographic-order-trap",
      file: mismatch[0],
      line: 1,
      message: `按文件名字典序执行时 "${mismatch[0]}" 会排在 "${mismatch[1]}" 前面，种子脚本可能先于建表脚本执行（ERROR 1146）。`,
      fix: "执行器按数字版本段排序（如 [9,21] < [9,21,1]），禁止裸 sorted()。",
    });
  }

  // 6) 重复版本号
  const seen = new Map<string, string[]>();
  for (const f of files) {
    const v = parseVersion(f.name);
    if (!v) continue;
    const key = v.join(".");
    seen.set(key, [...(seen.get(key) ?? []), f.name]);
  }
  for (const [key, names] of seen) {
    if (names.length > 1) {
      findings.push({
        severity: "warn",
        rule: "duplicate-version",
        file: names.join(", "),
        line: 1,
        message: `版本号 V${key} 对应多个文件，执行顺序在字典序下不稳定。`,
        fix: "同一版本只保留一个文件，补丁版本递增（V9.21.2 而非两个 V9.21）。",
      });
    }
  }

  return findings;
}

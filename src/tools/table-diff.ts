/**
 * table_diff —— 两份 schema（DDL 文本）的结构 diff（纯函数，无 I/O）。
 * 面向代码生成前后的表结构契约对比：新增/删除表、新增/删除列、列类型变更。
 * 解析器是保守的正则实现：覆盖常见 CREATE TABLE 形态，不追求完整 SQL 方言。
 */

export interface TableSchema {
  name: string;
  columns: Map<string, string>;
}

export interface TableDiff {
  table: string;
  addedColumns: Array<{ column: string; type: string }>;
  removedColumns: Array<{ column: string; type: string }>;
  changedColumns: Array<{ column: string; from: string; to: string }>;
}

export interface SchemaDiff {
  addedTables: string[];
  droppedTables: string[];
  changedTables: TableDiff[];
}

const TABLE_RE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)`?\s*\(/gi;
const SKIP_LINE =
  /^\s*(PRIMARY\s+KEY|UNIQUE\s+(?:KEY|INDEX)|KEY|INDEX|CONSTRAINT|FULLTEXT|SPATIAL)\b/i;
const COL_RE = /`?(\w+)`?\s+([A-Za-z]+(?:\s*\([^)]*\))?)/g;
/** 行内扫描时跳过的 SQL 关键字（避免把 NOT NULL / DEFAULT 识别成列） */
const SQL_KEYWORDS = new Set([
  "NOT", "NULL", "DEFAULT", "PRIMARY", "UNIQUE", "KEY", "CONSTRAINT", "CHECK",
  "COMMENT", "REFERENCES", "ON", "ENGINE", "CHARACTER", "COLLATE", "AUTO_INCREMENT",
  "CURRENT_TIMESTAMP", "NOW", "IF",
]);

/** 归一化类型：折叠空白、小写化、去掉反引号 */
function normalizeType(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase().replace(/`/g, "");
}

export function parseDdl(sql: string): TableSchema[] {
  const tables: TableSchema[] = [];
  TABLE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TABLE_RE.exec(sql)) !== null) {
    const name = m[1];
    // 捕获括号平衡的表体
    let depth = 1;
    let i = TABLE_RE.lastIndex;
    while (i < sql.length && depth > 0) {
      const ch = sql[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    const body = sql.slice(TABLE_RE.lastIndex, i - 1);
    const columns = new Map<string, string>();
    for (const line of body.split("\n")) {
      if (SKIP_LINE.test(line)) continue;
      COL_RE.lastIndex = 0;
      let cm: RegExpExecArray | null;
      while ((cm = COL_RE.exec(line)) !== null) {
        const [, name, type] = cm;
        if (SQL_KEYWORDS.has(name.toUpperCase())) continue;
        columns.set(name, normalizeType(type));
      }
    }
    tables.push({ name, columns });
  }
  return tables;
}

export function diffSchemas(before: TableSchema[], after: TableSchema[]): SchemaDiff {
  const beforeMap = new Map(before.map((t) => [t.name, t]));
  const afterMap = new Map(after.map((t) => [t.name, t]));

  const addedTables = after.filter((t) => !beforeMap.has(t.name)).map((t) => t.name);
  const droppedTables = before.filter((t) => !afterMap.has(t.name)).map((t) => t.name);

  const changedTables: TableDiff[] = [];
  for (const [name, bt] of beforeMap) {
    const at = afterMap.get(name);
    if (!at) continue;
    const addedColumns: TableDiff["addedColumns"] = [];
    const removedColumns: TableDiff["removedColumns"] = [];
    const changedColumns: TableDiff["changedColumns"] = [];
    for (const [col, type] of at.columns) {
      if (!bt.columns.has(col)) addedColumns.push({ column: col, type });
    }
    for (const [col, type] of bt.columns) {
      const atType = at.columns.get(col);
      if (atType === undefined) removedColumns.push({ column: col, type });
      else if (atType !== type) changedColumns.push({ column: col, from: type, to: atType });
    }
    if (addedColumns.length || removedColumns.length || changedColumns.length) {
      changedTables.push({ table: name, addedColumns, removedColumns, changedColumns });
    }
  }
  return { addedTables, droppedTables, changedTables };
}

/** 渲染为给 LLM/人看的 Markdown 摘要 */
export function renderDiff(diff: SchemaDiff): string {
  const lines: string[] = [];
  if (diff.addedTables.length) lines.push(`新增表: ${diff.addedTables.join(", ")}`);
  if (diff.droppedTables.length) lines.push(`删除表: ${diff.droppedTables.join(", ")}`);
  if (diff.changedTables.length) {
    for (const t of diff.changedTables) {
      lines.push(`表 ${t.table}:`);
      for (const c of t.addedColumns) lines.push(`  + ${c.column} ${c.type}`);
      for (const c of t.removedColumns) lines.push(`  - ${c.column} ${c.type}`);
      for (const c of t.changedColumns)
        lines.push(`  ~ ${c.column}: ${c.from} -> ${c.to}`);
    }
  }
  if (!lines.length) lines.push("两份 schema 完全一致。");
  return lines.join("\n");
}

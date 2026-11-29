#!/usr/bin/env node
/**
 * majiang-codegen-mcp stdio 入口。
 * 第 1 层独立工具：sql_migrate_check / table_diff（零配置可用）。
 * 第 2 层平台网关（codegen_* 5 工具转发 /mcp）：M2 实现，需 CODEGEN_URL + CODEGEN_TOKEN。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { checkMigrations, type SqlFile } from "./tools/sql-migrate-check.js";
import { diffSchemas, parseDdl, renderDiff, type TableSchema } from "./tools/table-diff.js";

function renderFindings(name: string, findings: ReturnType<typeof checkMigrations>): string {
  const errors = findings.filter((f) => f.severity === "error").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const lines: string[] = [
    `## ${name} 检查结果`,
    `共 ${findings.length} 项发现：${errors} 个 error，${warns} 个 warn。`,
  ];
  for (const f of findings) {
    lines.push(`- [${f.severity.toUpperCase()}] ${f.rule} @ ${f.file}:${f.line}`);
    lines.push(`  ${f.message}`);
    if (f.fix) lines.push(`  修复建议: ${f.fix}`);
  }
  if (!findings.length) lines.push("全部通过，未发现已知翻车模式。");
  return lines.join("\n");
}

function loadSqlFiles(dir: string): SqlFile[] {
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".sql"))
    .sort()
    .map((f) => ({ name: f, content: readFileSync(join(dir, f), "utf-8") }));
}

async function main(): Promise<void> {
  const server = new McpServer({
    name: "majiang-codegen-mcp",
    version: "0.1.0",
  });

  server.tool(
    "sql_migrate_check",
    "SQL 迁移脚本静态体检：检查裸 ADD COLUMN(1060)、字典序陷阱(1146)、CREATE TABLE 缺 IF NOT EXISTS(1050)、迁移内建库语句、DELIMITER 兼容性。输入一个包含 .sql 文件的目录。",
    { dir: z.string().describe("包含 .sql 迁移脚本的目录绝对路径") },
    async ({ dir }) => {
      try {
        const files = loadSqlFiles(dir);
        if (!files.length) {
          return { content: [{ type: "text", text: `目录 ${dir} 下没有 .sql 文件。` }] };
        }
        return {
          content: [{ type: "text", text: renderFindings(`目录 ${dir}（${files.length} 个脚本）`, checkMigrations(files)) }],
        };
      } catch (e) {
        return { content: [{ type: "text", text: `读取失败: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
      }
    }
  );

  server.tool(
    "table_diff",
    "对比两份 schema DDL 的结构差异：新增/删除表、新增/删除列、列类型变更，输出 Markdown 摘要。每份输入可以是 DDL 文件路径或 DDL 文本。",
    {
      before: z.string().describe("旧 schema：.sql 文件路径，或 DDL 文本"),
      after: z.string().describe("新 schema：.sql 文件路径，或 DDL 文本"),
    },
    async ({ before, after }) => {
      const load = (v: string, label: string): TableSchema[] => {
        const text = v.trim().endsWith(".sql") && !v.includes("\n")
          ? readFileSync(v, "utf-8")
          : v;
        const tables = parseDdl(text);
        if (!tables.length) {
          throw new Error(`${label} 中未解析到任何 CREATE TABLE，请确认是建表 DDL。`);
        }
        return tables;
      };
      try {
        const diff = diffSchemas(load(before, "before"), load(after, "after"));
        return { content: [{ type: "text", text: renderDiff(diff) }] };
      } catch (e) {
        return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
      }
    }
  );

  await server.connect(new StdioServerTransport());
  // stdio 模式下服务就绪后静默等待请求，不向 stdout 打任何日志。
}

main().catch((err) => {
  console.error("majiang-codegen-mcp failed to start:", err);
  process.exit(1);
});

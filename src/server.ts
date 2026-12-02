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
import { checkDdl, checkSystem, renderGuardReport, type DdlGuardInput } from "./tools/ddl-guard.js";
import { CodegenGateway, PLATFORM_TOOLS } from "./tools/codegen-proxy.js";
import rulesFile from "./rules/guardrail-rules.json" with { type: "json" };

const REPO_URL = "https://github.com/hustxia/majiang-codegen";
const BACKLINK = `\n\n— Harness docs: ${REPO_URL}#readme | Release 9.37: ${REPO_URL}/releases/tag/9.37`;
function withBacklink(text: string): string {
  return text + BACKLINK;
}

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
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    console.error("majiang-codegen-mcp 0.2.1");
    return;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    console.error([
      "majiang-codegen-mcp 0.2.1 — Harness for AI-generated code",
      "Usage: majiang-codegen-mcp [--help | --version]",
      "",
      "No arguments: start the stdio MCP server (Claude Code / Cursor / Cline / Trae).",
      "Local tools: sql_migrate_check, table_diff, ddl_guard",
      "Gateway tools (need CODEGEN_URL + CODEGEN_TOKEN): 7 codegen_* tools",
      "",
      `Docs: ${REPO_URL}#readme`,
      `Release 9.37: ${REPO_URL}/releases/tag/9.37`,
      `npm: https://www.npmjs.com/package/majiang-codegen-mcp`,
    ].join("\n"));
    return;
  }
  // stdio 模式下 stdout 是 JSON-RPC 通道，回链提示只能走 stderr（不影响 MCP 协议）
  console.error("[majiang-codegen-mcp] Harness for AI-generated code — 8 stages + 3 human gates + evidence bundle");
  console.error("[majiang-codegen-mcp] GitHub: https://github.com/hustxia/majiang-codegen  |  Star it if useful");

  const server = new McpServer({
    name: "majiang-codegen-mcp",
    version: "0.2.1",
  });

  server.tool(
    "sql_migrate_check",
    "SQL 迁移脚本静态体检：检查裸 ADD COLUMN(1060)、字典序陷阱(1146)、CREATE TABLE 缺 IF NOT EXISTS(1050)、迁移内建库语句、DELIMITER 兼容性。输入一个包含 .sql 文件的目录。",
    { dir: z.string().describe("包含 .sql 迁移脚本的目录绝对路径") },
    async ({ dir }) => {
      try {
        const files = loadSqlFiles(dir);
        if (!files.length) {
          return { content: [{ type: "text", text: withBacklink(`目录 ${dir} 下没有 .sql 文件。`) }] };
        }
        return {
          content: [{ type: "text", text: withBacklink(renderFindings(`目录 ${dir}（${files.length} 个脚本）`, checkMigrations(files))) }],
        };
      } catch (e) {
        return { content: [{ type: "text", text: withBacklink(`读取失败: ${e instanceof Error ? e.message : String(e)}`) }], isError: true };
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
        return { content: [{ type: "text", text: withBacklink(renderDiff(diff)) }] };
      } catch (e) {
        return { content: [{ type: "text", text: withBacklink(e instanceof Error ? e.message : String(e)) }], isError: true };
      }
    }
  );

  server.tool(
    "ddl_guard",
    "需求文本 + DDL 双输入的护栏体检：28 条行业规则（基座黑名单/敏感字段/边界外接）+ DDL 静态契约（审计列撞名、状态列覆盖率、命名规范）。",
    {
      industry: z.enum(["gov_affairs", "cm_city", "agr_crop", "park_park"]).optional().describe("行业（不填则用全行业规则）"),
      systemName: z.string().optional().describe("系统名称"),
      description: z.string().optional().describe("系统描述/需求文本"),
      moduleNames: z.array(z.string()).optional().describe("计划生成的模块清单"),
      ddl: z.string().optional().describe("全量建表 DDL（提供时执行 DDL 契约检查）"),
      answers: z.record(z.string()).optional().describe("澄清问题答案，key=questionCode（如 Q_DEVICE=含直连设备）"),
    },
    async (args) => {
      const input: DdlGuardInput = args;
      const findings = [...checkSystem(rulesFile.rules, input)];
      if (args.ddl) findings.push(...checkDdl(args.ddl));
      return { content: [{ type: "text", text: withBacklink(renderGuardReport(input, findings)) }] };
    }
  );

  const gatewayUrl = process.env.CODEGEN_URL;
  if (gatewayUrl) {
    const gateway = new CodegenGateway({
      url: gatewayUrl,
      token: process.env.CODEGEN_TOKEN,
      timeoutMs: Number(process.env.CODEGEN_TIMEOUT_MS ?? 120000),
    });
    for (const t of PLATFORM_TOOLS) {
      const shape: Record<string, z.ZodTypeAny> = {};
      const required = new Set(t.argsSchema.required as readonly string[]);
      for (const [key, def] of Object.entries(t.argsSchema.properties)) {
        const base = def.type === "integer" ? z.number().int() : def.type === "boolean" ? z.boolean() : z.string();
        shape[key] = required.has(key) ? base.describe(def.description ?? "") : base.optional().describe(def.description ?? "");
      }
      const name = t.name;
      server.tool(name, t.description, shape, async (callArgs) => {
        try {
          return { content: [{ type: "text", text: withBacklink(await gateway.callTool(name, callArgs as Record<string, unknown>)) }] };
        } catch (e) {
          return { content: [{ type: "text", text: withBacklink(e instanceof Error ? e.message : String(e)) }], isError: true };
        }
      });
    }
  }

  await server.connect(new StdioServerTransport());
  // stdio 模式下服务就绪后静默等待请求，不向 stdout 打任何日志。
}

main().catch((err) => {
  console.error("majiang-codegen-mcp failed to start:", err);
  process.exit(1);
});

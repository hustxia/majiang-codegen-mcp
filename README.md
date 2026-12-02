# majiang-codegen-mcp — Harness for AI-generated code

[![npm](https://img.shields.io/badge/npm-majiang--codegen--mcp-red.svg)](https://www.npmjs.com/package/majiang-codegen-mcp) [![tests 33](https://img.shields.io/badge/tests-33%20passing-green.svg)](https://github.com/hustxia/majiang-codegen-mcp/actions) [![License: MulanPSL-2.0](https://img.shields.io/badge/License-MulanPSL--2.0-blue.svg)](https://license.coscl.org.cn/MulanPSL2)

**Give AI-generated code a harness: 8 stages + 3 human gates + a replayable evidence bundle.** This MCP server ships the deterministic half — SQL migration checks, DDL guardrails, schema diffs — and can proxy 7 tools to the [码匠 CodeGen](https://github.com/hustxia/majiang-codegen) platform (Spec → guardrail → generation → gate → inspection → converge → signature).

> ⭐ If this saves you a day of CRUD, [star the platform repo](https://github.com/hustxia/majiang-codegen) — it's the only place the full harness lives.

Built from real CI incidents: MySQL 1060 duplicate column, 1146 lexicographic version-order traps, 1050 table-exists — **deterministic rules first, LLM reasoning second**. Works standalone in Claude Code / Cursor / Cline / Trae.

中文说明见下方「中文速览」。

📖 **Full call walkthrough (client setup, JSON-RPC examples, all tool schemas, troubleshooting):** [`docs/MCP调用示范.md`](https://github.com/hustxia/majiang-codegen/blob/main/docs/MCP调用示范.md)

![majiang-codegen-mcp demo](assets/demo.gif)

## Quick start (zero config)

Add to your `claude_desktop_config.json` / `.mcp.json` — no token, no database needed:

```json
{
  "mcpServers": {
    "majiang-codegen-mcp": {
      "command": "npx",
      "args": ["-y", "majiang-codegen-mcp"]
    }
  }
}
```

> Published on npm as `majiang-codegen-mcp@0.2.1` — the config above works out of the box (Node ≥20). Source build is still available below for contributors.

Verify the backlink without starting an MCP client:

```bash
npx -y majiang-codegen-mcp@0.2.1 --help
```

Every tool result ends with a docs + Release 9.37 link. CLI help runs on stderr so it never pollutes the stdio JSON-RPC channel.


## Tools

### `sql_migrate_check`

Static-checks a directory of SQL migration scripts for failure patterns that broke real CI pipelines:

| Rule | Catches | Symptom |
| --- | --- | --- |
| `bare-add-column` | `ALTER TABLE ... ADD COLUMN` without an `information_schema` guard | MySQL `ERROR 1060 Duplicate column` on re-run |
| `lexicographic-order-trap` | patch scripts (`V9.21.1`) sorting before base (`V9.21`) | `ERROR 1146 Table doesn't exist` |
| `create-table-no-if-not-exists` | non-idempotent table DDL | `ERROR 1050 Table already exists` |
| `db-statement-in-migration` | `CREATE DATABASE` / `USE` inside migration files | fresh-DB CI run aborts |
| `delimiter-statement` | `DELIMITER` blocks | JDBC / Spring SQL parsers choke |
| `duplicate-version` | two files sharing the same version number | unstable execution order |

These rules were extracted from the Majiang CodeGen project's own CI incidents (see its `docs/growth` and pit database) — the checker ships with the real failing patterns as test fixtures.

### `table_diff`

Compares two schema DDLs (file path or inline text): added/dropped tables, added/removed columns, column type changes. Useful as a contract check before/after code generation.

### `ddl_guard`

Guardrail review with two inputs, both optional:

- **Requirement text / module list + industry**: applies 28 industry rules (4 industries × 7) exported from the Majiang CodeGen guardrail seed — foundation-blacklist keywords, sensitive-data redlines, event-center prerequisites, external-boundary items, and clarify questions. `COMBO` conflict rules turn into errors once you provide clarify answers via `answers`.
- **Full DDL**: static contract checks — audit columns declared explicitly (`create_time` etc. are provided by the platform's BaseEntity), status/remark column coverage ≥85%, minimum 8 columns per table, snake_case naming.

Example: pass `industry: "cm_city"` with a description mentioning "渣土车 GPS 轨迹入库" and the tool flags the blacklisted pattern plus the missing event-center prerequisite, and asks the `Q_DEVICE` clarify question.

## Gateway tools (self-hosted)

`codegen_spec_save` / `codegen_spec_confirm` / `codegen_converge_run` / `codegen_pipeline_run` / `codegen_pipeline_status` / **`codegen_workbench_run`** / **`codegen_workbench_status`** — proxy to a self-hosted Majiang CodeGen platform's `/mcp` endpoint. The two `codegen_workbench_*` tools (v0.2.1) drive the full 8-stage orchestration with AI suggestions at the guardrail/gate human gates. Set these env vars to enable them:

```json
{
  "mcpServers": {
    "majiang-codegen": {
      "command": "npx",
      "args": ["-y", "majiang-codegen-mcp"],
      "env": { "CODEGEN_URL": "http://localhost:8080", "CODEGEN_TOKEN": "<platform token>" }
    }
  }
}
```

## 中文速览

- `sql_migrate_check`：SQL 迁移静态体检，规则全部来自真实 CI 翻车（1060 裸加列 / 1146 字典序 / 1050 重跑 / 建库语句 / DELIMITER）。
- `table_diff`：两份 schema 的结构契约对比。
- `ddl_guard`：需求文本 + DDL 双输入护栏体检，内置 28 条行业规则（村务/城管/种植/园区）与 DDL 静态契约。
- 配置 `CODEGEN_URL`/`CODEGEN_TOKEN` 后，追加 7 个 `codegen_*` 平台网关工具，在 Claude Code / Cursor 中直接驱动自部署的生成流水线（含 v0.2.0 新增的 8 阶段工作台编排与 AI 卡点建议）。

## Discover

`MCP server` · `model context protocol` · `SQL migration lint` · `idempotent DDL` · `DDL guardrails` · `schema diff` · `AI coding agent` · `Claude Code` · `Cursor` · `code review` · `MySQL 1060/1146/1050` · `code generation`

## Local development

```bash
npm install
npm test        # node --test via tsx  (33 cases)
npm run build   # tsc -> dist/
node dist/server.js
```

## License

[MulanPSL-2.0](https://license.coscl.org.cn/MulanPSL2)

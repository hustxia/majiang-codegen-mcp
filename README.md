# majiang-codegen-mcp

MCP server for SQL migration checks and schema diffs — works standalone in Claude Code / Cursor, and (M2) as a gateway to the [Majiang CodeGen](https://github.com/hustxia/majiang-codegen) platform.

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

## Tools (M1)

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

## Gateway tools (M2, coming)

`codegen_spec_save` / `codegen_spec_confirm` / `codegen_converge_run` / `codegen_pipeline_run` / `codegen_pipeline_status` — proxy to a self-hosted Majiang CodeGen platform's `/mcp` endpoint (set `CODEGEN_URL` and `CODEGEN_TOKEN` env vars).

## Local development

```bash
npm install
npm test        # node --test via tsx
npm run build   # tsc -> dist/
node dist/server.js
```

## License

[MulanPSL-2.0](https://license.coscl.org.cn/MulanPSL2)

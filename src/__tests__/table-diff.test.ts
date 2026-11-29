import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSchemas, parseDdl, renderDiff } from "../tools/table-diff.js";

const BASE = `
CREATE TABLE gen_project (
  id bigint NOT NULL COMMENT '主键',
  project_name varchar(128) COMMENT '项目名',
  status tinyint COMMENT '状态',
  PRIMARY KEY (id),
  UNIQUE KEY uk_name (project_name)
) ENGINE=InnoDB;
CREATE TABLE gen_table (
  id bigint NOT NULL,
  table_name varchar(64) DEFAULT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB;
`;

const AFTER = `
CREATE TABLE gen_project (
  id bigint NOT NULL COMMENT '主键',
  project_name varchar(128) COMMENT '项目名',
  status tinyint COMMENT '状态',
  pay_code varchar(64) DEFAULT NULL COMMENT '支付编码',
  remark varchar(512) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_name (project_name)
) ENGINE=InnoDB;
CREATE TABLE gen_table (
  id bigint NOT NULL,
  table_name varchar(128) DEFAULT NULL,
  deleted tinyint DEFAULT 0,
  PRIMARY KEY (id)
) ENGINE=InnoDB;
`;

test("parseDdl 解析表名与列（跳过索引行）", () => {
  const tables = parseDdl(BASE);
  assert.equal(tables.length, 2);
  const p = tables.find((t) => t.name === "gen_project")!;
  assert.deepEqual([...p.columns.keys()], ["id", "project_name", "status"]);
  assert.equal(p.columns.get("id"), "bigint");
});

test("diff：新增表 / 新增列 / 类型变更", () => {
  const diff = diffSchemas(parseDdl(BASE), parseDdl(AFTER));
  assert.deepEqual(diff.addedTables, []);
  assert.deepEqual(diff.droppedTables, []);
  const p = diff.changedTables.find((t) => t.table === "gen_project")!;
  assert.deepEqual(p.addedColumns.map((c) => c.column).sort(), ["pay_code", "remark"]);
  const g = diff.changedTables.find((t) => t.table === "gen_table")!;
  assert.deepEqual(g.changedColumns, [{ column: "table_name", from: "varchar(64)", to: "varchar(128)" }]);
  assert.deepEqual(g.addedColumns, [{ column: "deleted", type: "tinyint" }]);
});

test("diff：删除表与删除列", () => {
  const diff = diffSchemas(parseDdl(AFTER), parseDdl(BASE));
  assert.deepEqual(diff.droppedTables, []);
  const g = diff.changedTables.find((t) => t.table === "gen_table")!;
  assert.ok(g.removedColumns.some((c) => c.column === "deleted"));
});

test("renderDiff 输出人类可读摘要", () => {
  const text = renderDiff(diffSchemas(parseDdl(BASE), parseDdl(AFTER)));
  assert.match(text, /\+ pay_code varchar\(64\)/);
  assert.match(text, /~ table_name: varchar\(64\) -> varchar\(128\)/);
});

test("相同 schema 零差异提示", () => {
  assert.equal(renderDiff(diffSchemas(parseDdl(BASE), parseDdl(BASE))), "两份 schema 完全一致。");
});

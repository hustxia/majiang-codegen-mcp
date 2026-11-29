import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMigrations, firstOrderMismatch, parseVersion, type SqlFile } from "../tools/sql-migrate-check.js";

const f = (name: string, content: string): SqlFile => ({ name, content });

test("parseVersion 解析数字版本段", () => {
  assert.deepEqual(parseVersion("V9.21.2__gen_table_missing_cols.sql"), [9, 21, 2]);
  assert.deepEqual(parseVersion("V9.21__spec.sql"), [9, 21]);
  assert.equal(parseVersion("999_demo_seed.sql"), null);
});

test("字典序陷阱：V9.21.1 排在 V9.21 前面", () => {
  const mismatch = firstOrderMismatch([
    "V9.21.1__spec_seed.sql",
    "V9.21.2__gen_table_missing_cols.sql",
    "V9.21__spec_artifact_converge.sql",
    "V9.22__industry.sql",
  ]);
  assert.ok(mismatch, "应检出错序");
  assert.equal(mismatch[0], "V9.21.1__spec_seed.sql");
  assert.equal(mismatch[1], "V9.21__spec_artifact_converge.sql");
});

test("即使数字版本序一致，含子版本的集合字典序仍是陷阱（工具必须持续告警）", () => {
  const mismatch = firstOrderMismatch(["V9.21__a.sql", "V9.21.1__b.sql", "V9.21.2__c.sql", "V9.22__d.sql"]);
  assert.ok(mismatch, "V9.21.1 在字典序下仍排在 V9.21 前（. < _），应持续告警");
  assert.equal(mismatch[0], "V9.21.1__b.sql");
});

test("裸 ADD COLUMN 报 error 并给条件 DDL 修复建议", () => {
  const findings = checkMigrations([
    f("V6.3__pay_enabled.sql", "ALTER TABLE gen_table ADD COLUMN pay_code varchar(64);"),
  ]);
  const hit = findings.find((x) => x.rule === "bare-add-column");
  assert.ok(hit, "应检出裸加列");
  assert.equal(hit?.severity, "error");
  assert.match(hit?.fix ?? "", /information_schema/);
});

test("已有 information_schema 条件判断的加列不报错", () => {
  const findings = checkMigrations([
    f("V9.21.2__cols.sql", "-- 条件加列\nSET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_name='gen_table' AND column_name='pay_code');\nPREPARE stmt FROM @s; EXECUTE stmt;"),
  ]);
  assert.ok(!findings.some((x) => x.rule === "bare-add-column"));
});

test("CREATE TABLE 缺 IF NOT EXISTS 报 warn", () => {
  const findings = checkMigrations([f("V1.0__base.sql", "CREATE TABLE gen_table (id bigint);")]);
  const hit = findings.find((x) => x.rule === "create-table-no-if-not-exists");
  assert.ok(hit);
  assert.equal(hit?.severity, "warn");
});

test("IF NOT EXISTS 写法不报 1050", () => {
  const findings = checkMigrations([f("V1.0__base.sql", "CREATE TABLE IF NOT EXISTS gen_table (id bigint);")]);
  assert.ok(!findings.some((x) => x.rule === "create-table-no-if-not-exists"));
});

test("迁移内含建库语句报 error", () => {
  const findings = checkMigrations([f("V1.0__db.sql", "CREATE DATABASE gen_platform;\nUSE gen_platform;")]);
  const hits = findings.filter((x) => x.rule === "db-statement-in-migration");
  assert.equal(hits.length, 2);
  assert.equal(hits[0].severity, "error");
});

test("DELIMITER 报 warn", () => {
  const findings = checkMigrations([f("V2.0__trigger.sql", "DELIMITER ;;\nCREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN END;;\nDELIMITER ;")]);
  assert.ok(findings.some((x) => x.rule === "delimiter-statement"));
});

test("端到端：完整坏目录一次性检出全部规则", () => {
  const findings = checkMigrations([
    f("V9.21.1__seed.sql", "INSERT INTO gen_converge_item VALUES (1);"),
    f("V9.21.2__cols.sql", "ALTER TABLE gen_table ADD COLUMN pay_code varchar(64);"),
    f("V9.21__table.sql", "CREATE TABLE gen_converge_item (id bigint);"),
    f("V9.22__db.sql", "CREATE DATABASE gen_x;"),
  ]);
  const rules = new Set(findings.map((x) => x.rule));
  assert.ok(rules.has("bare-add-column"));
  assert.ok(rules.has("lexicographic-order-trap"));
  assert.ok(rules.has("db-statement-in-migration"));
  assert.ok(rules.has("create-table-no-if-not-exists"));
});

test("不含子版本号的干净脚本集零发现", () => {
  const findings = checkMigrations([
    f("V9.21__table.sql", "CREATE TABLE IF NOT EXISTS t (id bigint);"),
    f("V9.22__seed.sql", "INSERT INTO t VALUES (1);"),
  ]);
  assert.deepEqual(findings, []);
});

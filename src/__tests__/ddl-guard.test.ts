import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkDdl, checkSystem, renderGuardReport } from "../tools/ddl-guard.js";
import type { GuardrailRuleFile } from "../rules/types.js";

const rulesFile = JSON.parse(
  readFileSync(new URL("../rules/guardrail-rules.json", import.meta.url), "utf-8")
) as GuardrailRuleFile;

test("规则文件包含 28 条、4 行业", () => {
  assert.equal(rulesFile.meta.count, 28);
  assert.equal(rulesFile.rules.length, 28);
  assert.deepEqual([...new Set(rulesFile.rules.map((r) => r.industry))].sort(),
    ["agr_crop", "cm_city", "gov_affairs", "park_park"]);
});

test("BLACKLIST：描述含「用户管理」命中基座黑名单", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "生成一个城市管理的用户管理系统",
  });
  const hit = findings.find((f) => f.code === "CM-B01");
  assert.ok(hit, "应命中 CM-B01 基座黑名单");
  assert.equal(hit?.severity, "error");
});

test("BLACKLIST：敏感字段明文命中等保红线", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "gov_affairs",
    description: "居民信息登记，含身份证明文字段，导出不脱敏",
  });
  assert.ok(findings.some((f) => f.code === "GOV-B02"));
});

test("MISSING：城管缺事件中心报 warn", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "渣土车管理系统",
    moduleNames: ["车辆台账", "告警查询"],
  });
  const hit = findings.find((f) => f.code === "CM-W01");
  assert.ok(hit);
  assert.equal(hit?.severity, "warn");
  assert.match(hit?.detail ?? "", /事件中心/);
});

test("MISSING：模块清单包含事件中心则不报", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "城管案件全流程",
    moduleNames: ["事件中心", "渣土车监管"],
  });
  assert.ok(!findings.some((f) => f.code === "CM-W01"));
});

test("COMBO：有关键词但无答案 → info 待澄清", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "渣土车管理系统，车辆定位展示",
  });
  const hit = findings.find((f) => f.code === "CM-C01");
  assert.ok(hit);
  assert.equal(hit?.severity, "info");
  assert.match(hit?.title ?? "", /待澄清/);
});

test("COMBO：答案=含直连设备 且关键词命中 → error", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "渣土车管理系统，GPS轨迹入库",
    answers: { Q_DEVICE: "含直连设备" },
  });
  const hit = findings.find((f) => f.code === "CM-C01");
  assert.ok(hit);
  assert.equal(hit?.severity, "error");
});

test("COMBO：答案=只台账 不构成冲突", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "cm_city",
    description: "渣土车台账系统",
    answers: { Q_DEVICE: "只台账" },
  });
  const hit = findings.find((f) => f.code === "CM-C01");
  assert.ok(!hit, "只台账不应命中 CM-C01");
});

test("CLARIFY：列出行业澄清问题", () => {
  const findings = checkSystem(rulesFile.rules, { industry: "agr_crop", description: "水肥一体化" });
  assert.ok(findings.some((f) => f.code === "AGR-Q1" && f.severity === "info"));
});

test("行业过滤：不传行业也会命中通用基座黑名单（4 行业各自一份）", () => {
  const findings = checkSystem(rulesFile.rules, { description: "通用后台：用户管理、角色管理" });
  assert.ok(findings.filter((f) => f.title.includes("基座")).length >= 1);
});

test("DDL：审计列显式声明报 error", () => {
  const findings = checkDdl(`
    CREATE TABLE biz_task (
      id bigint NOT NULL,
      task_name varchar(128) DEFAULT NULL,
      status tinyint DEFAULT 1,
      remark varchar(512) DEFAULT NULL,
      create_time datetime DEFAULT NULL,
      deleted tinyint DEFAULT 0,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB;
  `);
  const hit = findings.find((f) => f.code === "DDL-AUDIT-biz_task");
  assert.ok(hit);
  assert.equal(hit?.severity, "error");
  assert.match(hit?.detail ?? "", /create_time, deleted/);
});

test("DDL：状态列与备注列覆盖率不足", () => {
  const findings = checkDdl(`
    CREATE TABLE a_orders (id bigint NOT NULL, order_no varchar(64) DEFAULT NULL, PRIMARY KEY (id)) ENGINE=InnoDB;
    CREATE TABLE a_items (id bigint NOT NULL, sku varchar(64) DEFAULT NULL, PRIMARY KEY (id)) ENGINE=InnoDB;
  `);
  assert.ok(findings.some((f) => f.code === "DDL-STATUS-COVERAGE"));
  assert.ok(findings.some((f) => f.code === "DDL-REMARK-COVERAGE"));
});

test("DDL：覆盖率达标不报", () => {
  const tables = Array.from({ length: 4 }, (_, i) => `
    CREATE TABLE t_biz_${i} (
      id bigint NOT NULL, biz_name varchar(64) DEFAULT NULL, status tinyint DEFAULT 1,
      remark varchar(512) DEFAULT NULL, sort_no int DEFAULT 0, ext_json text,
      operator varchar(32) DEFAULT NULL, biz_date date DEFAULT NULL,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB;
  `).join("\n");
  assert.ok(!checkDdl(tables).some((f) => f.code.startsWith("DDL-STATUS") || f.code.startsWith("DDL-REMARK")));
});

test("DDL：大驼峰命名报 warn", () => {
  const findings = checkDdl(`
    CREATE TABLE BizTask (Id bigint NOT NULL, TaskName varchar(64) DEFAULT NULL, PRIMARY KEY (Id)) ENGINE=InnoDB;
  `);
  assert.ok(findings.some((f) => f.code === "DDL-NAME-BizTask"));
});

test("渲染报告包含汇总与建议", () => {
  const findings = checkSystem(rulesFile.rules, {
    industry: "gov_affairs",
    description: "用户管理系统，明文导出",
  });
  const text = renderGuardReport({ industry: "gov_affairs" }, findings);
  assert.match(text, /## ddl_guard 体检报告/);
  assert.match(text, /error/);
});

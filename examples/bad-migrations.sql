-- 示例：sql_migrate_check 能抓到的五类问题（来自 Majiang CodeGen CI 真实翻车）

-- [error] 裸加列：重跑报 ERROR 1060 Duplicate column
ALTER TABLE gen_table ADD COLUMN pay_code varchar(64);

-- [warn] 缺 IF NOT EXISTS：重跑报 ERROR 1050
CREATE TABLE gen_converge_item (id bigint);

-- [error] 迁移内建库：CI 全新库执行中断
CREATE DATABASE gen_platform;
USE gen_platform;

-- [warn] DELIMITER：JDBC/Spring SQL 解析器不认识
DELIMITER ;;
CREATE TRIGGER t_gen BEFORE INSERT ON gen_table FOR EACH ROW BEGIN SET NEW.id = 1; END;;
DELIMITER ;

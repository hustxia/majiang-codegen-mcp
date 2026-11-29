-- 示例：干净的迁移（零发现）

CREATE TABLE IF NOT EXISTS gen_converge_item (
  id bigint NOT NULL,
  item_key varchar(64) DEFAULT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

INSERT INTO gen_converge_item (id, item_key) VALUES (1, 'demo');

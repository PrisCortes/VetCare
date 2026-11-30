ALTER TABLE vc_sync_conflicts ADD COLUMN reviewed_at BIGINT NULL AFTER created_at;
ALTER TABLE vc_sync_conflicts ADD COLUMN reviewed_by CHAR(32) NULL AFTER reviewed_at;
ALTER TABLE vc_sync_conflicts ADD INDEX vc_sync_conflicts_reviewed (reviewed_at,created_at);
ALTER TABLE vc_sync_conflicts ADD CONSTRAINT vc_sync_conflicts_reviewed_by FOREIGN KEY (reviewed_by) REFERENCES vc_auth_users(id);
CREATE TABLE IF NOT EXISTS vc_sync_entity_clocks (
 entity_type ENUM('owner','patient','consultation','sanitary') NOT NULL,
 entity_id CHAR(36) NOT NULL,
 client_changed_at BIGINT NOT NULL,
 operation_id CHAR(36) NOT NULL,
 updated_at BIGINT NOT NULL,
 PRIMARY KEY (entity_type,entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 0022_booking_linkage：预定流程数据联动日志（迁移 0022）
-- 每次预约归档/联动同步一行：target_module + action 唯一，重跑幂等（UPSERT 语义）。

CREATE TABLE `booking_linkage_log_v1` (
    `id` TEXT NOT NULL,
    `appointment_id` TEXT NOT NULL,
    `appointment_no` TEXT,
    `target_module` TEXT NOT NULL,
    `action` TEXT NOT NULL,
    `status` TEXT NOT NULL DEFAULT 'done',
    `detail_json` TEXT,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at` DATETIME NOT NULL,
    `_ts` BIGINT NOT NULL,
    `ts` INTEGER NOT NULL,
    CONSTRAINT `booking_linkage_log_v1_appt_action_key` UNIQUE (`appointment_id`, `target_module`, `action`)
);

CREATE INDEX `idx_bllink_appt` ON `booking_linkage_log_v1` (`appointment_id`);
CREATE INDEX `idx_bllink_module_ts` ON `booking_linkage_log_v1` (`target_module`, `created_at`);

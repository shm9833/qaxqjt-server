-- 邮箱切换：software_mail_messages_v1.mailbox 默认值由旧邮箱更新为 qaxqjt@163.com
-- SQLite 不支持 ALTER COLUMN DEFAULT，按表重建方式变更默认值（不改 0001 基线）
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_software_mail_messages_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailbox" TEXT NOT NULL DEFAULT 'qaxqjt@163.com',
    "message_id" TEXT NOT NULL,
    "from_address" TEXT,
    "to_address" TEXT,
    "subject" TEXT,
    "body_text" TEXT,
    "received_at" DATETIME,
    "parsed_code" TEXT,
    "parsed_customer_no" TEXT,
    "linked_customer_id" TEXT,
    "parse_status" TEXT NOT NULL DEFAULT 'pending',
    "parse_error" TEXT,
    "source" TEXT NOT NULL DEFAULT 'imap',
    "processed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

INSERT INTO "new_software_mail_messages_v1" (
    "id", "mailbox", "message_id", "from_address", "to_address", "subject",
    "body_text", "received_at", "parsed_code", "parsed_customer_no",
    "linked_customer_id", "parse_status", "parse_error", "source",
    "processed_at", "created_at", "_ts"
)
SELECT
    "id", "mailbox", "message_id", "from_address", "to_address", "subject",
    "body_text", "received_at", "parsed_code", "parsed_customer_no",
    "linked_customer_id", "parse_status", "parse_error", "source",
    "processed_at", "created_at", "_ts"
FROM "software_mail_messages_v1";

DROP TABLE "software_mail_messages_v1";
ALTER TABLE "new_software_mail_messages_v1" RENAME TO "software_mail_messages_v1";

CREATE UNIQUE INDEX "uk_swmm_message_id" ON "software_mail_messages_v1"("message_id");
CREATE INDEX "idx_swmm_status" ON "software_mail_messages_v1"("parse_status");
CREATE INDEX "idx_swmm_cust" ON "software_mail_messages_v1"("linked_customer_id");

PRAGMA foreign_keys=ON;

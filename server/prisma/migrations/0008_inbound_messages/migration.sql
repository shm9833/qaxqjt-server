-- 通用入站消息处理：消息主表（状态机 pending/processing/done/failed）
CREATE TABLE "inbound_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "source" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payload_json" TEXT NOT NULL,
    "result_json" TEXT,
    "dedupe_key" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "error_code" TEXT,
    "last_error" TEXT,
    "locked_by" TEXT,
    "locked_at" DATETIME,
    "next_run_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- 幂等键：SQLite 唯一索引允许多个 NULL，未传 dedupeKey 的消息不受影响
CREATE UNIQUE INDEX "uk_inbound_dedupe" ON "inbound_messages"("dedupe_key");
CREATE INDEX "idx_inbound_status_run" ON "inbound_messages"("status", "next_run_at");
CREATE INDEX "idx_inbound_type_created" ON "inbound_messages"("type", "created_at");
CREATE INDEX "idx_inbound_stale" ON "inbound_messages"("status", "locked_at");

-- 处理尝试日志：每次 claim/成功/失败各留一行，便于追溯
CREATE TABLE "inbound_message_logs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "message_id" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "error_code" TEXT,
    "error" TEXT,
    "duration_ms" INTEGER,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);

CREATE INDEX "idx_inbound_log_msg" ON "inbound_message_logs"("message_id", "created_at");

-- 一期：小程序用户标签/分组/基础信息 + 双端同步（变更日志、任务队列、冲突记录）
-- 说明：仅新增列与表，不改动既有列；敏感字段 id_card 仅存密文。

ALTER TABLE "ticket_wx_users" ADD COLUMN "id_card" TEXT;
ALTER TABLE "ticket_wx_users" ADD COLUMN "tags_json" TEXT;
ALTER TABLE "ticket_wx_users" ADD COLUMN "group_name" TEXT;
ALTER TABLE "ticket_wx_users" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ticket_wx_users" ADD COLUMN "source_updated_at" DATETIME;

CREATE INDEX "idx_twx_group" ON "ticket_wx_users"("group_name");

CREATE TABLE "ticket_wx_user_changes_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "openid" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'admin',
  "actor" TEXT,
  "action" TEXT NOT NULL DEFAULT 'update',
  "patch_json" TEXT,
  "before_json" TEXT,
  "checksum" TEXT,
  "change_ts" BIGINT NOT NULL,
  "applied_at" DATETIME,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT NOT NULL
);
CREATE INDEX "idx_twxc_user_created" ON "ticket_wx_user_changes_v1"("user_id", "created_at");
CREATE INDEX "idx_twxc_created" ON "ticket_wx_user_changes_v1"("created_at");

CREATE TABLE "ticket_wx_sync_tasks_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "change_id" TEXT,
  "user_id" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'incremental',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 3,
  "next_retry_at" DATETIME,
  "last_error" TEXT,
  "latency_ms" INTEGER,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL,
  "finished_at" DATETIME,
  "_ts" BIGINT NOT NULL
);
CREATE INDEX "idx_twxt_status_retry" ON "ticket_wx_sync_tasks_v1"("status", "next_retry_at");
CREATE INDEX "idx_twxt_user" ON "ticket_wx_sync_tasks_v1"("user_id");

CREATE TABLE "ticket_wx_sync_conflicts_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "change_id" TEXT,
  "field" TEXT NOT NULL,
  "local_value" TEXT,
  "remote_value" TEXT,
  "winner" TEXT NOT NULL,
  "reason" TEXT,
  "resolved_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT NOT NULL
);
CREATE INDEX "idx_twxf_user_created" ON "ticket_wx_sync_conflicts_v1"("user_id", "created_at");

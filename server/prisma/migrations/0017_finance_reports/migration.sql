-- 0017_finance_reports
-- 目的：I-07 报表定时生成 + 导出 + 推送（快照落库，可追溯可复算）+ 订阅配置

CREATE TABLE "fin_report_snapshots_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "report_key" TEXT NOT NULL,
  "period_type" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "payload_json" TEXT NOT NULL,
  "row_count" INTEGER NOT NULL DEFAULT 0,
  "checksum" TEXT NOT NULL,
  "metrics_json" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "file_name" TEXT,
  "file_path" TEXT,
  "pushed_at" DATETIME,
  "pushed_to" TEXT,
  "generated_by" TEXT NOT NULL DEFAULT 'system',
  "generated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_frep_key_period" ON "fin_report_snapshots_v1"("report_key", "period_type", "period");
CREATE INDEX "idx_frep_period" ON "fin_report_snapshots_v1"("period");

CREATE TABLE "fin_report_subscriptions_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "report_key" TEXT NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'email',
  "target" TEXT NOT NULL,
  "role_filter" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_fsub_key_channel_target" ON "fin_report_subscriptions_v1"("report_key", "channel", "target");

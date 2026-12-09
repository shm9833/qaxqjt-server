-- 0019_finance_push_logs
-- 目的：补建 I-07/I-04 推送能力短板（G3 推送失败不可见 + G1 企微通道 + G4 channel 分流）
--
-- 背景：
--   整改前 finance-alerts.notify / finance-reports.pushSnapshot 推送失败仅 console.error，
--   不落库、不重试、不告警 —— 邮件发不出去 = 告警静默丢失，财务以为系统在跑实际无人收到。
--   本迁移新增推送日志表，使每次投递（成功/失败）可追溯、可重试、可在后台查看。

CREATE TABLE "fin_push_logs_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,                  -- alert | report
  "channel" TEXT NOT NULL,               -- email | wecom
  "target" TEXT,                         -- 收件人 / webhook（webhook 落库前脱敏）
  "subject" TEXT,
  "ref_id" TEXT,                         -- 关联 alert_id / snapshot_id
  "status" TEXT NOT NULL DEFAULT 'pending', -- pending | success | failed
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "next_retry_at" DATETIME,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE INDEX "idx_fpush_kind_status" ON "fin_push_logs_v1"("kind", "status");
CREATE INDEX "idx_fpush_ref" ON "fin_push_logs_v1"("ref_id");
CREATE INDEX "idx_fpush_retry" ON "fin_push_logs_v1"("status", "next_retry_at");

-- 告警表新增：记录实际投递成功的渠道（JSON 数组，如 ["email","wecom"]）
ALTER TABLE "fin_alerts_v1" ADD COLUMN "notified_channels" TEXT;

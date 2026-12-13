-- 0021_lottery_draw_flow
-- 目的：为抽奖转盘两阶段流程提供数据库级幂等锁与完整操作日志。
-- 点击起转时写入 spinning  attempt；完整动画结束后才提交开奖/触发财务。
-- 可空唯一键 active_order_key / active_user_key 保证流程中不可重复提交；
-- finance_user_period_key 保证同一用户同一周期最多触发一次财务抽奖。

CREATE TABLE "lottery_draw_attempts" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "request_id" TEXT NOT NULL,
  "period_key" TEXT NOT NULL,
  "order_no" TEXT NOT NULL,
  "order_id" TEXT,
  "account_id" TEXT,
  "user_id" TEXT,
  "user_type" TEXT,
  "status" TEXT NOT NULL DEFAULT 'spinning',
  "finance_eligible" BOOLEAN NOT NULL DEFAULT false,
  "finance_triggered" BOOLEAN NOT NULL DEFAULT false,
  "active_order_key" TEXT,
  "active_user_key" TEXT,
  "finance_user_period_key" TEXT,
  "spin_token_hash" TEXT NOT NULL,
  "reserved_tier_json" TEXT,
  "result_json" TEXT,
  "error_code" TEXT,
  "error_message" TEXT,
  "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" DATETIME,
  "expired_at" DATETIME,
  "client_ip" TEXT,
  "user_agent" TEXT,
  "fingerprint" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT NOT NULL
);

CREATE UNIQUE INDEX "idx_lotatt_request" ON "lottery_draw_attempts"("request_id");
CREATE UNIQUE INDEX "idx_lotatt_active_order" ON "lottery_draw_attempts"("active_order_key");
CREATE UNIQUE INDEX "idx_lotatt_active_user" ON "lottery_draw_attempts"("active_user_key");
CREATE UNIQUE INDEX "idx_lotatt_fin_user_period" ON "lottery_draw_attempts"("finance_user_period_key");
CREATE INDEX "idx_lotatt_period_order_status" ON "lottery_draw_attempts"("period_key", "order_no", "status");
CREATE INDEX "idx_lotatt_user_period" ON "lottery_draw_attempts"("user_id", "period_key");

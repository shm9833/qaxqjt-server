-- 0024_ops_center
-- ① 智能客服待办闭环：分配 / 优先级 / 分类 / SLA / 升级 / 闭环
-- ② 飞书消息中心：统一管理、分发与追踪
-- ③ 业务单据 ↔ 财务凭证 关联（订单 / 预约 / 结算 / 派息 / 退款）

ALTER TABLE "kefu_question" ADD COLUMN "assignee_id" TEXT;
ALTER TABLE "kefu_question" ADD COLUMN "assignee_name" TEXT;
ALTER TABLE "kefu_question" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE "kefu_question" ADD COLUMN "category" TEXT;
ALTER TABLE "kefu_question" ADD COLUMN "due_at" DATETIME;
ALTER TABLE "kefu_question" ADD COLUMN "closed_at" DATETIME;
ALTER TABLE "kefu_question" ADD COLUMN "sla_minutes" INTEGER;
ALTER TABLE "kefu_question" ADD COLUMN "escalated_at" DATETIME;
ALTER TABLE "kefu_question" ADD COLUMN "auto_note" TEXT;

CREATE INDEX "idx_kefu_assignee" ON "kefu_question"("assignee_id", "status");
CREATE INDEX "idx_kefu_due" ON "kefu_question"("status", "due_at");

CREATE TABLE "feishu_message_log_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "msg_type" TEXT NOT NULL DEFAULT 'text',
  "template" TEXT,
  "title" TEXT,
  "content" TEXT NOT NULL,
  "target" TEXT,
  "biz_type" TEXT,
  "biz_ref" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "error_code" TEXT,
  "error_msg" TEXT,
  "sent_at" DATETIME,
  "created_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX "idx_fml_status" ON "feishu_message_log_v1"("status", "created_at");
CREATE INDEX "idx_fml_biz" ON "feishu_message_log_v1"("biz_type", "biz_ref");

CREATE TABLE "fin_doc_links_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "voucher_no" TEXT NOT NULL,
  "ledger_id" TEXT,
  "doc_type" TEXT NOT NULL,
  "doc_no" TEXT NOT NULL,
  "relation" TEXT NOT NULL DEFAULT 'source',
  "remark" TEXT,
  "created_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX "idx_fdoc_unique" ON "fin_doc_links_v1"("voucher_no", "doc_type", "doc_no");
CREATE INDEX "idx_fdoc_doc" ON "fin_doc_links_v1"("doc_type", "doc_no");

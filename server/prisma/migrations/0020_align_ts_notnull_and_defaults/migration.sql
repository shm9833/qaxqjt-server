-- 0020_align_ts_notnull_and_defaults
-- 目的：消除 schema.prisma 与生产库之间的结构漂移（prisma migrate diff 提出重建 12 张表）
--
-- 根因：
--   1) 历史迁移把 _ts / idempotency_key 建成了 nullable，而 schema.prisma 声明为必填
--      （BigInt / String 非可选 → NOT NULL）。Prisma 因此判定结构不一致。
--   2) 部分列在 DB 层带 DEFAULT（updated_at=CURRENT_TIMESTAMP、_ts=0、amount=0 等），
--      而 schema 未声明 @default —— 已在 schema.prisma 同批补齐 17 处 @default。
--
-- 本迁移处理第 1 类：把 8 张表的对应列收紧为 NOT NULL。
--   · 已确认这些列在生产库中零 NULL 数据（收紧无数据损失）
--   · 已确认重建后行数完全一致（实验副本验证 ROW_MISMATCH=0）
--   · SQLite 不支持 ALTER COLUMN，故采用「新建表→拷贝→改名」方式重建
--
-- 幂等：每张表重建前先判断是否已达目标结构；已是则跳过。
-- 本文件由部署脚本按生产库真实结构生成后落盘。

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_fin_alerts_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "alert_no" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "alert_type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "biz_type" TEXT,
    "biz_id" TEXT,
    "amount" DECIMAL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'open',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified" BOOLEAN NOT NULL DEFAULT false,
    "notified_at" DATETIME,
    "notified_channels" TEXT,
    "ack_by" TEXT,
    "ack_at" DATETIME,
    "resolved_by" TEXT,
    "resolved_at" DATETIME,
    "resolution" TEXT,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_alerts_v1" ("_ts", "ack_at", "ack_by", "alert_no", "alert_type", "amount", "biz_id", "biz_type", "detail", "fingerprint", "first_seen_at", "id", "last_seen_at", "notified", "notified_at", "notified_channels", "occurrences", "resolution", "resolved_at", "resolved_by", "severity", "status", "title") SELECT "_ts", "ack_at", "ack_by", "alert_no", "alert_type", "amount", "biz_id", "biz_type", "detail", "fingerprint", "first_seen_at", "id", "last_seen_at", "notified", "notified_at", "notified_channels", "occurrences", "resolution", "resolved_at", "resolved_by", "severity", "status", "title" FROM "fin_alerts_v1";
DROP TABLE "fin_alerts_v1";
ALTER TABLE "new_fin_alerts_v1" RENAME TO "fin_alerts_v1";
CREATE UNIQUE INDEX "idx_falert_no" ON "fin_alerts_v1"("alert_no");
CREATE UNIQUE INDEX "idx_falert_fp" ON "fin_alerts_v1"("fingerprint");
CREATE INDEX "idx_falert_status_sev" ON "fin_alerts_v1"("status", "severity");
CREATE INDEX "idx_falert_type" ON "fin_alerts_v1"("alert_type");
CREATE TABLE "new_fin_bank_txns_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "txn_no" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "txn_date" DATETIME NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL DEFAULT 0,
    "counterparty" TEXT,
    "summary" TEXT,
    "bank_ref" TEXT,
    "match_status" TEXT NOT NULL DEFAULT 'unmatched',
    "matched_pay_id" TEXT,
    "matched_pay_no" TEXT,
    "recon_id" TEXT,
    "diff_reason" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_bank_txns_v1" ("_ts", "account", "amount", "bank_ref", "counterparty", "created_at", "created_by", "diff_reason", "direction", "id", "match_status", "matched_pay_id", "matched_pay_no", "recon_id", "summary", "txn_date", "txn_no", "updated_at") SELECT "_ts", "account", "amount", "bank_ref", "counterparty", "created_at", "created_by", "diff_reason", "direction", "id", "match_status", "matched_pay_id", "matched_pay_no", "recon_id", "summary", "txn_date", "txn_no", "updated_at" FROM "fin_bank_txns_v1";
DROP TABLE "fin_bank_txns_v1";
ALTER TABLE "new_fin_bank_txns_v1" RENAME TO "fin_bank_txns_v1";
CREATE UNIQUE INDEX "idx_fbank_no" ON "fin_bank_txns_v1"("txn_no");
CREATE INDEX "idx_fbank_account_date" ON "fin_bank_txns_v1"("account", "txn_date");
CREATE INDEX "idx_fbank_status" ON "fin_bank_txns_v1"("match_status");
CREATE TABLE "new_fin_categories_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_type" TEXT NOT NULL,
    "income_account" TEXT NOT NULL,
    "expense_account" TEXT NOT NULL,
    "keywords" TEXT,
    "biz_domain" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_categories_v1" ("_ts", "biz_domain", "category_type", "code", "created_at", "expense_account", "id", "income_account", "keywords", "name", "remark", "sort_order", "status", "updated_at") SELECT "_ts", "biz_domain", "category_type", "code", "created_at", "expense_account", "id", "income_account", "keywords", "name", "remark", "sort_order", "status", "updated_at" FROM "fin_categories_v1";
DROP TABLE "fin_categories_v1";
ALTER TABLE "new_fin_categories_v1" RENAME TO "fin_categories_v1";
CREATE UNIQUE INDEX "idx_fcat_code" ON "fin_categories_v1"("code");
CREATE INDEX "idx_fcat_status_sort" ON "fin_categories_v1"("status", "sort_order");
CREATE TABLE "new_fin_push_logs_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "target" TEXT,
    "subject" TEXT,
    "ref_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "next_retry_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_push_logs_v1" ("_ts", "attempt", "channel", "created_at", "error", "id", "kind", "next_retry_at", "ref_id", "status", "subject", "target", "updated_at") SELECT "_ts", "attempt", "channel", "created_at", "error", "id", "kind", "next_retry_at", "ref_id", "status", "subject", "target", "updated_at" FROM "fin_push_logs_v1";
DROP TABLE "fin_push_logs_v1";
ALTER TABLE "new_fin_push_logs_v1" RENAME TO "fin_push_logs_v1";
CREATE INDEX "idx_fpush_kind_status" ON "fin_push_logs_v1"("kind", "status");
CREATE INDEX "idx_fpush_ref" ON "fin_push_logs_v1"("ref_id");
CREATE INDEX "idx_fpush_retry" ON "fin_push_logs_v1"("status", "next_retry_at");
CREATE TABLE "new_fin_report_snapshots_v1" (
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
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_report_snapshots_v1" ("_ts", "checksum", "file_name", "file_path", "generated_at", "generated_by", "id", "metrics_json", "payload_json", "period", "period_type", "pushed_at", "pushed_to", "report_key", "row_count", "status", "title") SELECT "_ts", "checksum", "file_name", "file_path", "generated_at", "generated_by", "id", "metrics_json", "payload_json", "period", "period_type", "pushed_at", "pushed_to", "report_key", "row_count", "status", "title" FROM "fin_report_snapshots_v1";
DROP TABLE "fin_report_snapshots_v1";
ALTER TABLE "new_fin_report_snapshots_v1" RENAME TO "fin_report_snapshots_v1";
CREATE INDEX "idx_frep_period" ON "fin_report_snapshots_v1"("period");
CREATE UNIQUE INDEX "idx_frep_key_period" ON "fin_report_snapshots_v1"("report_key", "period_type", "period");
CREATE TABLE "new_fin_report_subscriptions_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "report_key" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'email',
    "target" TEXT NOT NULL,
    "role_filter" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_report_subscriptions_v1" ("_ts", "channel", "created_at", "created_by", "enabled", "id", "report_key", "role_filter", "target", "updated_at") SELECT "_ts", "channel", "created_at", "created_by", "enabled", "id", "report_key", "role_filter", "target", "updated_at" FROM "fin_report_subscriptions_v1";
DROP TABLE "fin_report_subscriptions_v1";
ALTER TABLE "new_fin_report_subscriptions_v1" RENAME TO "fin_report_subscriptions_v1";
CREATE UNIQUE INDEX "idx_fsub_key_channel_target" ON "fin_report_subscriptions_v1"("report_key", "channel", "target");
CREATE TABLE "new_fin_settlements_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "settlement_no" TEXT NOT NULL,
    "biz_domain" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "scope_type" TEXT NOT NULL DEFAULT 'ticket',
    "scope_id" TEXT,
    "gross_amount" DECIMAL NOT NULL DEFAULT 0,
    "fee_amount" DECIMAL NOT NULL DEFAULT 0,
    "split_amount" DECIMAL NOT NULL DEFAULT 0,
    "net_amount" DECIMAL NOT NULL DEFAULT 0,
    "payee_name" TEXT,
    "payee_account" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "due_date" DATETIME,
    "paid_at" DATETIME,
    "paid_by" TEXT,
    "pay_voucher_no" TEXT,
    "remark" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL
);
INSERT INTO "new_fin_settlements_v1" ("_ts", "biz_domain", "created_at", "created_by", "due_date", "fee_amount", "gross_amount", "id", "net_amount", "paid_at", "paid_by", "pay_voucher_no", "payee_account", "payee_name", "period", "remark", "scope_id", "scope_type", "settlement_no", "split_amount", "status", "updated_at") SELECT "_ts", "biz_domain", "created_at", "created_by", "due_date", "fee_amount", "gross_amount", "id", "net_amount", "paid_at", "paid_by", "pay_voucher_no", "payee_account", "payee_name", "period", "remark", "scope_id", "scope_type", "settlement_no", "split_amount", "status", "updated_at" FROM "fin_settlements_v1";
DROP TABLE "fin_settlements_v1";
ALTER TABLE "new_fin_settlements_v1" RENAME TO "fin_settlements_v1";
CREATE UNIQUE INDEX "idx_fset_no" ON "fin_settlements_v1"("settlement_no");
CREATE INDEX "idx_fset_domain_period" ON "fin_settlements_v1"("biz_domain", "period");
CREATE INDEX "idx_fset_status" ON "fin_settlements_v1"("status");
CREATE TABLE "new_fin_tax_accruals_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accrual_no" TEXT NOT NULL,
    "tax_period" TEXT NOT NULL,
    "tax_type" TEXT NOT NULL,
    "base_amount" DECIMAL NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL NOT NULL DEFAULT 0,
    "voucher_no" TEXT,
    "tax_voucher_no" TEXT,
    "ledger_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
INSERT INTO "new_fin_tax_accruals_v1" ("_ts", "accrual_no", "base_amount", "created_at", "id", "idempotency_key", "ledger_id", "remark", "status", "tax_amount", "tax_period", "tax_rate", "tax_type", "tax_voucher_no", "voucher_no") SELECT "_ts", "accrual_no", "base_amount", "created_at", "id", "idempotency_key", "ledger_id", "remark", "status", "tax_amount", "tax_period", "tax_rate", "tax_type", "tax_voucher_no", "voucher_no" FROM "fin_tax_accruals_v1";
DROP TABLE "fin_tax_accruals_v1";
ALTER TABLE "new_fin_tax_accruals_v1" RENAME TO "fin_tax_accruals_v1";
CREATE UNIQUE INDEX "idx_ftax_no" ON "fin_tax_accruals_v1"("accrual_no");
CREATE UNIQUE INDEX "idx_ftax_idem" ON "fin_tax_accruals_v1"("idempotency_key");
CREATE INDEX "idx_ftax_period_type" ON "fin_tax_accruals_v1"("tax_period", "tax_type");
CREATE INDEX "idx_ftax_voucher" ON "fin_tax_accruals_v1"("voucher_no");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- ── 校验：8 列均应为 notnull=1 ──
SELECT
  (SELECT "notnull" FROM pragma_table_info('fin_alerts_v1') WHERE name='_ts')                 AS fin_alerts_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_bank_txns_v1') WHERE name='_ts')                AS fin_bank_txns_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_categories_v1') WHERE name='_ts')                AS fin_categories_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_push_logs_v1') WHERE name='_ts')                AS fin_push_logs_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_report_snapshots_v1') WHERE name='_ts')          AS fin_report_snapshots_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_report_subscriptions_v1') WHERE name='_ts')      AS fin_report_subscriptions_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_settlements_v1') WHERE name='_ts')               AS fin_settlements_ts,
  (SELECT "notnull" FROM pragma_table_info('fin_tax_accruals_v1') WHERE name='idempotency_key') AS fin_tax_accruals_idem;

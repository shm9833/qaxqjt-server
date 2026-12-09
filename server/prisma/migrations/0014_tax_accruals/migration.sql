-- P0-3 税费计提：只增一张计提流水表，不改既有表结构与统计口径
-- 税率配置存 settings 表（运行时配置，VAT_OUTPUT_RATE/SURCHARGE_RATE/TAX_EXEMPT_CATEGORIES），无需迁移
-- 本表仅记录每次价税分离计提的结果与凭证关联，默认无数据（计提关闭，需财务显式配置税率后手动触发）
-- 独立于 0013_chart_of_accounts，无数据库级外键依赖，可单独执行

CREATE TABLE "fin_tax_accruals_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accrual_no" TEXT NOT NULL,
    "tax_period" TEXT NOT NULL,
    "tax_type" TEXT NOT NULL,
    "base_amount" DECIMAL NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL NOT NULL DEFAULT 0,
    "voucher_no" TEXT,
    "ledger_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_ftax_no" ON "fin_tax_accruals_v1"("accrual_no");
CREATE INDEX "idx_ftax_period_type" ON "fin_tax_accruals_v1"("tax_period", "tax_type");

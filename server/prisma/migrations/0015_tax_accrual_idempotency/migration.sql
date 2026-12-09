-- 0015_tax_accrual_idempotency
-- 目的：为税费计提加幂等保障（I-02）。同一张收入凭证只能计提一次，重复计提会被数据库唯一约束拦下。
--
-- 变更内容：
--   1. fin_tax_accruals_v1 增加 tax_voucher_no  —— 计提生成的 TAXL 凭证号（与源凭证号区分）
--   2. fin_tax_accruals_v1 增加 idempotency_key  —— 幂等键 voucherNo:taxType，唯一索引
--
-- 兼容性：
--   - 仅新增列，不修改/删除既有数据，不影响现有 0 行计提记录
--   - 旧行 idempotency_key 允许为 NULL（SQLite 唯一索引允许多个 NULL），不阻塞回滚

ALTER TABLE "fin_tax_accruals_v1" ADD COLUMN "tax_voucher_no" TEXT;

ALTER TABLE "fin_tax_accruals_v1" ADD COLUMN "idempotency_key" TEXT;

CREATE UNIQUE INDEX "idx_ftax_idem" ON "fin_tax_accruals_v1"("idempotency_key");

CREATE INDEX "idx_ftax_voucher" ON "fin_tax_accruals_v1"("voucher_no");

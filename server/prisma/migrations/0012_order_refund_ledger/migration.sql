-- P0 订单域退款红冲：订单退款单增加红字凭证/退款流水关联字段（只增列，不改历史数据）
ALTER TABLE "order_refunds" ADD COLUMN "voucher_no" TEXT;
ALTER TABLE "order_refunds" ADD COLUMN "ledger_id" TEXT;
ALTER TABLE "order_refunds" ADD COLUMN "pay_no" TEXT;

CREATE INDEX "idx_refund_voucher" ON "order_refunds"("voucher_no");

-- 票务退款冲正：退款单表 + 订单退款字段（只增，不改历史数据）
CREATE TABLE "ticket_refunds_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "refund_no" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "order_no" TEXT NOT NULL,
    "event_id" TEXT,
    "session_id" TEXT,
    "refund_type" TEXT NOT NULL DEFAULT 'full',
    "amount" DECIMAL NOT NULL DEFAULT 0,
    "fee_amount" DECIMAL NOT NULL DEFAULT 0,
    "split_rate" DECIMAL NOT NULL DEFAULT 1.0000,
    "split_amount" DECIMAL NOT NULL DEFAULT 0,
    "net_amount" DECIMAL NOT NULL DEFAULT 0,
    "channel" TEXT NOT NULL DEFAULT 'offline',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "requested_by" TEXT,
    "approved_by" TEXT,
    "external_ref" TEXT,
    "voucher_no" TEXT,
    "ledger_id" TEXT,
    "seats_released" INTEGER NOT NULL DEFAULT 0,
    "refunded_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX "idx_trefund_no" ON "ticket_refunds_v1"("refund_no");
CREATE INDEX "idx_trefund_order" ON "ticket_refunds_v1"("order_id");
CREATE INDEX "idx_trefund_status" ON "ticket_refunds_v1"("status", "created_at");

ALTER TABLE "ticket_orders_v1" ADD COLUMN "refund_no" TEXT;
ALTER TABLE "ticket_orders_v1" ADD COLUMN "refund_amount" DECIMAL NOT NULL DEFAULT 0;
ALTER TABLE "ticket_orders_v1" ADD COLUMN "refunded_at" DATETIME;

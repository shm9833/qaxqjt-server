-- 0018_refund_approval
-- 目的：I-09 退款审批工作流 + 微信原路退款渠道回写
--
-- 新增列（order_refunds）：
--   approval_status      审批状态 pending/approved/rejected（默认 approved 兼容存量自动审批路径）
--   approved_at          审批时间
--   rejected_reason      驳回原因
--   refund_channel_real  实际出款渠道（微信原路退款成功后回写）
--   channel_txn_id       微信退款单号
--   refunded_at          实际退款完成时间

ALTER TABLE "order_refunds" ADD COLUMN "approval_status" TEXT NOT NULL DEFAULT 'approved';

ALTER TABLE "order_refunds" ADD COLUMN "approved_at" DATETIME;

ALTER TABLE "order_refunds" ADD COLUMN "rejected_reason" TEXT;

ALTER TABLE "order_refunds" ADD COLUMN "refund_channel_real" TEXT;

ALTER TABLE "order_refunds" ADD COLUMN "channel_txn_id" TEXT;

ALTER TABLE "order_refunds" ADD COLUMN "refunded_at" DATETIME;

-- 订单收款渠道（I-09）：不再硬编码 transfer，由下单/收款时登记真实渠道
ALTER TABLE "orders" ADD COLUMN "pay_channel" TEXT;

ALTER TABLE "orders" ADD COLUMN "pay_account" TEXT;

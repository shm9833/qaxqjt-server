-- 小程序用户后台管理：新增启用状态与内部备注字段
-- 说明：仅新增列并给出默认值，不改变既有数据与对客链路。
ALTER TABLE "ticket_wx_users" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "ticket_wx_users" ADD COLUMN "remark" TEXT;
ALTER TABLE "ticket_wx_users" ADD COLUMN "disabled_at" DATETIME;
ALTER TABLE "ticket_wx_users" ADD COLUMN "disabled_by" TEXT;

CREATE INDEX "idx_twx_status" ON "ticket_wx_users"("status");

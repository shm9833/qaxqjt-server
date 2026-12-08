-- 剧院订座演出分账方案：三方角色（手续费/平台/剧院）比例配置与生效状态
CREATE TABLE "ticket_split_schemes_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheme_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'ticket',
    "roles_json" TEXT NOT NULL,
    "fee_ratio" DECIMAL NOT NULL DEFAULT 0,
    "platform_ratio" DECIMAL NOT NULL DEFAULT 0,
    "theatre_ratio" DECIMAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "effective_at" DATETIME,
    "remark" TEXT,
    "created_by" TEXT,
    "updated_by" TEXT,
    "published_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX "idx_tss_no" ON "ticket_split_schemes_v1"("scheme_no");
CREATE INDEX "idx_tss_status" ON "ticket_split_schemes_v1"("status", "effective_at");

ALTER TABLE "ticket_orders_v1" ADD COLUMN "split_scheme_id" TEXT;

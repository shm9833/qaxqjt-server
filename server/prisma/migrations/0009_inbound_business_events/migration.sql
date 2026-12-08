-- 外部入站业务事件镜像表：处理器写入与状态更新的示例落点
CREATE TABLE "inbound_business_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "entity" TEXT,
    "entity_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'received',
    "payload_json" TEXT,
    "result_json" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "_ts" BIGINT NOT NULL
);

-- 同来源下 eventId 幂等
CREATE UNIQUE INDEX "uk_inbound_biz_source_event" ON "inbound_business_events"("source", "event_id");
CREATE INDEX "idx_inbound_biz_entity" ON "inbound_business_events"("entity", "entity_id");

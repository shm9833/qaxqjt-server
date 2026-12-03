-- 审批流程与消息通知配置增强：仅新增列/表，不删除既有字段
-- 1) 流程版本：结构版本、草稿/发布状态、变更说明、创建人
ALTER TABLE "approval_flow_versions" ADD COLUMN "schema_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "approval_flow_versions" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'draft';
ALTER TABLE "approval_flow_versions" ADD COLUMN "change_note" TEXT;
ALTER TABLE "approval_flow_versions" ADD COLUMN "created_by" TEXT;

-- 2) 审批实例：发起人（节点式流程的撤回/通知/审批人解析依据）
ALTER TABLE "approval_instances" ADD COLUMN "initiator" TEXT;
ALTER TABLE "approval_instances" ADD COLUMN "initiator_name" TEXT;

-- 3) 审批任务：处理人、截止时间、超时动作、转交轨迹
ALTER TABLE "approval_tasks" ADD COLUMN "assignee" TEXT;
ALTER TABLE "approval_tasks" ADD COLUMN "assignee_name" TEXT;
ALTER TABLE "approval_tasks" ADD COLUMN "due_at" DATETIME;
ALTER TABLE "approval_tasks" ADD COLUMN "timeout_action" TEXT;
ALTER TABLE "approval_tasks" ADD COLUMN "transfer_from" TEXT;
ALTER TABLE "approval_tasks" ADD COLUMN "transfer_at" DATETIME;

-- 4) 消息模板：接收对象配置
ALTER TABLE "message_templates" ADD COLUMN "recipients" TEXT NOT NULL DEFAULT '';

-- 5) 消息模板版本历史表
CREATE TABLE "message_template_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'system',
    "title_tpl" TEXT NOT NULL,
    "body_tpl" TEXT NOT NULL,
    "channels" TEXT NOT NULL DEFAULT 'inapp',
    "recipients" TEXT NOT NULL DEFAULT '',
    "page_path" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "change_note" TEXT,
    "created_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ts" BIGINT NOT NULL
);

CREATE UNIQUE INDEX "uk_mtv_code_ver" ON "message_template_versions"("code", "version");
CREATE INDEX "idx_mtv_code" ON "message_template_versions"("code", "created_at");

-- 6) 启用中的版本标记（历史数据保持 draft 默认值，不影响既有实例）
UPDATE "approval_flow_versions"
SET "status" = 'published'
WHERE EXISTS (
    SELECT 1 FROM "approval_flow_defs" d
    WHERE d."flow_code" = "approval_flow_versions"."flow_code"
      AND d."active_version" = "approval_flow_versions"."version"
);

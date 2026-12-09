-- P0-2 会计科目体系 + 复式记账：只增新表，不改既有流水表结构与统计口径
-- 新增：会计科目表 fin_accounts_v1、复式分录表 fin_journal_lines_v1
-- 科目初始化：19 个小企业会计准则常用科目（按剧团业务裁剪）
-- 独立于 0012_order_refund_ledger，无外键依赖，可单独执行

CREATE TABLE "fin_accounts_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_code" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_type" TEXT NOT NULL,
    "parent_code" TEXT,
    "direction" TEXT NOT NULL DEFAULT 'credit',
    "status" TEXT NOT NULL DEFAULT 'active',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_facc_code" ON "fin_accounts_v1"("account_code");
CREATE INDEX "idx_facc_type" ON "fin_accounts_v1"("account_type");

CREATE TABLE "fin_journal_lines_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voucher_no" TEXT NOT NULL,
    "ledger_id" TEXT,
    "line_no" INTEGER NOT NULL,
    "account_code" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "summary" TEXT,
    "debit_amount" DECIMAL NOT NULL DEFAULT 0,
    "credit_amount" DECIMAL NOT NULL DEFAULT 0,
    "biz_type" TEXT,
    "source" TEXT NOT NULL DEFAULT 'auto',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_fjl_voucher_line" ON "fin_journal_lines_v1"("voucher_no", "line_no");
CREATE INDEX "idx_fjl_account" ON "fin_journal_lines_v1"("account_code");
CREATE INDEX "idx_fjl_voucher" ON "fin_journal_lines_v1"("voucher_no");

-- 初始化标准会计科目表（小企业会计准则常用科目，按剧团业务裁剪）
INSERT INTO "fin_accounts_v1" ("id","account_code","account_name","account_type","parent_code","direction","status","_ts") VALUES
('acc_1001','1001','库存现金','asset',NULL,'debit','active',0),
('acc_1002','1002','银行存款','asset',NULL,'debit','active',0),
('acc_1122','1122','应收账款','asset',NULL,'debit','active',0),
('acc_2202','2202','应付账款','liability',NULL,'credit','active',0),
('acc_2221','2221','应交税费','liability',NULL,'credit','active',0),
('acc_222101','222101','应交增值税-销项税额','liability','2221','credit','active',0),
('acc_4001','4001','实收资本','equity',NULL,'credit','active',0),
('acc_6001','6001','主营业务收入','income',NULL,'credit','active',0),
('acc_600101','600101','主营业务收入-演出服务','income','6001','credit','active',0),
('acc_600102','600102','主营业务收入-票务收入','income','6001','credit','active',0),
('acc_6051','6051','其他业务收入','income',NULL,'credit','active',0),
('acc_6401','6401','主营业务成本','cost',NULL,'debit','active',0),
('acc_6601','6601','销售费用','expense',NULL,'debit','active',0),
('acc_6602','6602','管理费用','expense',NULL,'debit','active',0),
('acc_6603','6603','财务费用','expense',NULL,'debit','active',0),
('acc_660201','660201','管理费用-工资薪酬','expense','6602','debit','active',0),
('acc_660202','660202','管理费用-差旅费','expense','6602','debit','active',0),
('acc_660203','660203','管理费用-道具设备','expense','6602','debit','active',0),
('acc_6403','6403','税金及附加','expense',NULL,'debit','active',0);

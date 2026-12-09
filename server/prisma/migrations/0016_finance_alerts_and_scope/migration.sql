-- 0016_finance_alerts_and_scope
-- 目的：I-04 告警闭环 + I-05 业务域分离 + I-06 分账结算 + I-03 银行流水 + I-10 分类受控值域
--
-- 新增表：
--   fin_alerts_v1        异常账务告警（去重指纹 + 处置状态机 open→ack→resolved）
--   fin_categories_v1    凭证分类受控字典（科目映射唯一来源，替代两套自由文本正则）
--   fin_settlements_v1   分账结算单（把"只算不结"补成可执行结算）
--   fin_bank_txns_v1     银行流水（导入后与系统流水逐笔核销）
--
-- 新增列：
--   fin_ledger_v1.category_code  受控分类编码
--   fin_ledger_v1.biz_domain     业务域（booking_service/ticket/other）
--   fin_payments_v1.biz_domain   业务域（资金流可按业务线拆分）

CREATE TABLE "fin_alerts_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "alert_no" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "alert_type" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'warning',
  "title" TEXT NOT NULL,
  "detail" TEXT,
  "biz_type" TEXT,
  "biz_id" TEXT,
  "amount" DECIMAL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'open',
  "occurrences" INTEGER NOT NULL DEFAULT 1,
  "first_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notified" BOOLEAN NOT NULL DEFAULT false,
  "notified_at" DATETIME,
  "ack_by" TEXT,
  "ack_at" DATETIME,
  "resolved_by" TEXT,
  "resolved_at" DATETIME,
  "resolution" TEXT,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_falert_no" ON "fin_alerts_v1"("alert_no");
CREATE UNIQUE INDEX "idx_falert_fp" ON "fin_alerts_v1"("fingerprint");
CREATE INDEX "idx_falert_status_sev" ON "fin_alerts_v1"("status", "severity");
CREATE INDEX "idx_falert_type" ON "fin_alerts_v1"("alert_type");

CREATE TABLE "fin_categories_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category_type" TEXT NOT NULL,
  "income_account" TEXT NOT NULL,
  "expense_account" TEXT NOT NULL,
  "keywords" TEXT,
  "biz_domain" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "remark" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_fcat_code" ON "fin_categories_v1"("code");
CREATE INDEX "idx_fcat_status_sort" ON "fin_categories_v1"("status", "sort_order");

INSERT INTO "fin_categories_v1" ("id","code","name","category_type","income_account","expense_account","keywords","biz_domain","status","sort_order","remark","_ts")
VALUES
  ('fcat_ticket','ticket_income','演出票务收入','income','600102','6602','票务,演出票务收入,票务收入','ticket','active',10,'剧院售票收入（I-05 业务域隔离）',0),
  ('fcat_booking','booking_income','演出服务收入','income','600101','6602','演出收入,演出服务,演出服务收入,预约演出','booking_service','active',20,'预约演出服务费（I-05 业务域隔离）',0),
  ('fcat_labor','labor_cost','人员成本','expense','6051','660201','人员,工资,薪酬,社保,人员成本','other','active',30,'工资薪酬类支出',0),
  ('fcat_prop','prop_cost','道具设备','expense','6051','660203','道具,设备,服装,道具设备','other','active',40,'道具设备类支出',0),
  ('fcat_travel','travel_cost','差旅杂费','expense','6051','660202','差旅,交通,杂费,食宿,差旅杂费','other','active',50,'差旅交通类支出',0),
  ('fcat_tax','tax_surcharge','税金及附加','expense','6051','6403','税金,附加,税费,税金及附加','other','active',60,'税费计提支出',0),
  ('fcat_settlement','settlement_pay','分账结算付款','expense','6051','2202','分账结算,结算付款,剧院结算','ticket','active',65,'支付剧院分成：借 2202 应付账款 / 贷 1002 银行存款',0),
  ('fcat_other_income','other_income','其他收入','income','6001','6602','其他收入,其他','other','active',70,'兜底收入分类',0),
  ('fcat_other_expense','other_expense','其他支出','expense','6001','6602','','other','active',80,'兜底支出分类',0);

CREATE TABLE "fin_settlements_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "settlement_no" TEXT NOT NULL,
  "biz_domain" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "scope_type" TEXT NOT NULL DEFAULT 'ticket',
  "scope_id" TEXT,
  "gross_amount" DECIMAL NOT NULL DEFAULT 0,
  "fee_amount" DECIMAL NOT NULL DEFAULT 0,
  "split_amount" DECIMAL NOT NULL DEFAULT 0,
  "net_amount" DECIMAL NOT NULL DEFAULT 0,
  "payee_name" TEXT,
  "payee_account" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "due_date" DATETIME,
  "paid_at" DATETIME,
  "paid_by" TEXT,
  "pay_voucher_no" TEXT,
  "remark" TEXT,
  "created_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_fset_no" ON "fin_settlements_v1"("settlement_no");
CREATE INDEX "idx_fset_domain_period" ON "fin_settlements_v1"("biz_domain", "period");
CREATE INDEX "idx_fset_status" ON "fin_settlements_v1"("status");

CREATE TABLE "fin_bank_txns_v1" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "txn_no" TEXT NOT NULL,
  "account" TEXT NOT NULL,
  "txn_date" DATETIME NOT NULL,
  "direction" TEXT NOT NULL,
  "amount" DECIMAL NOT NULL DEFAULT 0,
  "counterparty" TEXT,
  "summary" TEXT,
  "bank_ref" TEXT,
  "match_status" TEXT NOT NULL DEFAULT 'unmatched',
  "matched_pay_id" TEXT,
  "matched_pay_no" TEXT,
  "recon_id" TEXT,
  "diff_reason" TEXT,
  "created_by" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "_ts" BIGINT
);

CREATE UNIQUE INDEX "idx_fbank_no" ON "fin_bank_txns_v1"("txn_no");
CREATE INDEX "idx_fbank_account_date" ON "fin_bank_txns_v1"("account", "txn_date");
CREATE INDEX "idx_fbank_status" ON "fin_bank_txns_v1"("match_status");

ALTER TABLE "fin_ledger_v1" ADD COLUMN "category_code" TEXT;

ALTER TABLE "fin_ledger_v1" ADD COLUMN "biz_domain" TEXT;

ALTER TABLE "fin_payments_v1" ADD COLUMN "biz_domain" TEXT;

ALTER TABLE "fin_payments_v1" ADD COLUMN "pay_account" TEXT;

-- 0023_lottery_bonus_finance：签约抽奖奖金支出财务分类（迁移 0023）
--
-- 背景：抽奖派息真实出账（lottery_payouts 已 paid），但此前 fin_ledger_v1 中
--       与抽奖/奖金相关的凭证数为 0 —— 奖金是剧院真实成本却没进总账，
--       导致财务收支月度汇总"确认支出"漏算、净利虚高、账实差异巡检看不到。
-- 口径：计提 借 6602 管理费用 / 贷 2202 应付账款；打款 借 2202 / 贷 1002 银行存款。
--
-- 本迁移只补一条"财务分类字典"记录（后台分类下拉展示用），
-- 不改表结构、不改已有数据，幂等（code 唯一，冲突则忽略）。

INSERT OR IGNORE INTO "fin_categories_v1"
  ("id","code","name","category_type","income_account","expense_account","keywords","biz_domain","status","sort_order","remark","_ts")
VALUES
  ('fcat_lottery_bonus','lottery_bonus','签约抽奖奖金支出','expense','6001','6602','抽奖奖金,签约抽奖,奖金支出','booking_service','active',68,'签约抽奖奖金：计提 借 6602 管理费用 / 贷 2202 应付账款；打款 借 2202 / 贷 1002 银行存款',0);

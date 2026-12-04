-- 账号配置对齐：系统默认管理员邮箱统一为 admin@qinxian-opera.com
-- 仅更新用户名为 admin 的账号，避免影响其他账号；幂等可重复执行。
UPDATE "accounts_v2"
SET "email" = 'admin@qinxian-opera.com',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "username" = 'admin'
  AND ("email" IS NULL OR "email" = '' OR "email" = 'admin@qaxqjt.cn');

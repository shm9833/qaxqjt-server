/* 本地隔离环境准备：复制 dev.db → e2e.db，创建测试管理员，关闭登录验证码。
 * 仅用于本地验收测试，不连接生产、不修改 dev.db。 */
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const prismaDir = path.join(ROOT, 'server', 'prisma');
const srcDb = path.join(prismaDir, 'dev.db');
const e2eDb = path.join(prismaDir, 'e2e.db');

if (!fs.existsSync(e2eDb)) {
  if (!fs.existsSync(srcDb)) throw new Error('dev.db 不存在，无法准备测试库');
  fs.copyFileSync(srcDb, e2eDb);
  console.log('COPIED dev.db -> e2e.db');
} else {
  console.log('e2e.db 已存在，直接复用');
}

const abs = e2eDb.replace(/\\/g, '/');
process.env.DATABASE_URL = `file:${abs}`;

const { PrismaClient } = require(path.join(ROOT, 'server', 'node_modules', '@prisma', 'client'));
const bcrypt = require(path.join(ROOT, 'server', 'node_modules', 'bcryptjs'));
const prisma = new PrismaClient();

(async () => {
  const passwordHash = await bcrypt.hash('E2e@Test1234', 10);
  await prisma.accountsV2.upsert({
    where: { username: 'e2e_admin' },
    create: {
      id: 'acc_e2e_admin',
      username: 'e2e_admin',
      passwordHash,
      realName: '验收测试管理员',
      role: 'super_admin',
      status: 'active',
      forcePwdChange: false,
      failedLoginCount: 0,
      ts: BigInt(Date.now())
    },
    update: {
      passwordHash,
      role: 'super_admin',
      status: 'active',
      forcePwdChange: false,
      failedLoginCount: 0,
      lockedUntil: null,
      ts: BigInt(Date.now())
    }
  });

  await prisma.setting.upsert({
    where: { key: 'security.login.captcha.enabled' },
    create: {
      id: 'sett_e2e_captcha',
      key: 'security.login.captcha.enabled',
      value: '0',
      group: 'security',
      description: '验收测试：关闭登录验证码',
      isPublic: false,
      ts: BigInt(Date.now())
    },
    update: { value: '0', ts: BigInt(Date.now()) }
  });

  console.log('DB_URL=' + process.env.DATABASE_URL);
  console.log('ADMIN=e2e_admin / E2e@Test1234');
  console.log('CAPTCHA=disabled');
  await prisma.$disconnect();
})().catch(async e => {
  console.error('PREP_FAILED', e.message);
  try { await prisma.$disconnect(); } catch (_) {}
  process.exit(1);
});

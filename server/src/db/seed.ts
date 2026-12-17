import bcrypt from 'bcryptjs';
import { seedRbac } from '../rbac.js';

export function runSeed(db: any): void {
  const seedAdmin = db
    .prepare(`SELECT id FROM users WHERE username = 'admin'`)
    .get() as { id: number } | undefined;
  if (!seedAdmin) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare(
      `INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)`
    ).run('admin', hash, '管理员', 'admin');
  }
  
  const seededProjectId = seedDemo();
  seedProjectDimensions();
  // 仅迁移系统自带的旧演示项目，不修改用户创建的项目。
  db.prepare(`UPDATE projects SET name = '星测商城', code = 'XCSB', description = '星测商城四端业务测试项目：门店 Web 端、用户端、员工端、运营管理端及公共能力', updated_at = datetime('now','localtime') WHERE code = 'MALL-DEMO'`).run();
  // 组织归组兜底：只收编 seed 自己刚造的演示项目（迁移 118 已一次性归组存量）。
  // 不得按 org_id IS NULL 全量收编——用户新建的「未分组」项目会在每次重启后被静默吞进默认组织，
  // 并经组织成员短路获得可见性（违反 deny-by-default 与前端 NULL=未分组 语义）。
  const defaultOrg = db.prepare(`SELECT id FROM organizations WHERE code = 'XCSB-ORG'`).get() as { id: number } | undefined;
  if (defaultOrg && seededProjectId) {
    db.prepare(`UPDATE projects SET org_id = ? WHERE id = ? AND org_id IS NULL`).run(defaultOrg.id, seededProjectId);
  }
  
  function seedProjectDimensions() {
    const endpoints = [
      ['store_web', '门店 Web 端'],
      ['user_app', '用户端'],
      ['employee_app', '员工端'],
      ['ops_admin', '运营管理端'],
      ['shared_platform', '公共能力'],
    ];
    const projects = db.prepare(`SELECT id FROM projects`).all() as { id: number }[];
    const insert = db.prepare(`INSERT OR IGNORE INTO project_endpoints (project_id, endpoint_key, name, sort) VALUES (?, ?, ?, ?)`);
    const domainInsert = db.prepare(`INSERT OR IGNORE INTO business_domains (project_id, name, code, endpoint_id, sort) SELECT ?, ?, ?, id, ? FROM project_endpoints WHERE project_id = ? AND endpoint_key = ?`);
    const domains = [
      ['用户与账号', 'identity', 'shared_platform'],
      ['权限与角色', 'access', 'shared_platform'],
      ['消息通知', 'notification', 'shared_platform'],
      ['支付结算', 'payment', 'shared_platform'],
      ['文件与附件', 'file', 'shared_platform'],
      ['数据字典', 'dictionary', 'shared_platform'],
    ];
    const tx = db.transaction(() => {
      for (const project of projects) {
        // 只回填从未配置过端的项目；否则用户删除的默认端会在每次重启后复活
        const hasEndpoints = db.prepare(`SELECT 1 FROM project_endpoints WHERE project_id = ? LIMIT 1`).get(project.id);
        if (hasEndpoints) continue;
        endpoints.forEach(([key, name], index) => insert.run(project.id, key, name, index));
        domains.forEach(([name, code, endpointKey], index) => domainInsert.run(project.id, name, code, index, project.id, endpointKey));
      }
    });
    tx();
  }
  function seedDemo(): number | null {
    const existing = db.prepare(`SELECT COUNT(*) AS n FROM projects`).get() as { n: number };
    if (existing.n > 0) return null;
    const proj = db
      .prepare(`INSERT INTO projects (name, code, description) VALUES (?, ?, ?)`)
      .run('星测商城', 'XCSB', '星测商城四端业务测试项目：门店 Web 端、用户端、员工端、运营管理端及公共能力');
    const pid = Number(proj.lastInsertRowid);
    const mods: Record<string, number> = {};
    for (const [name, sort] of [['登录 / 注册', 1], ['购物车', 2], ['支付', 3], ['订单管理', 4]] as const) {
      const r = db.prepare(`INSERT INTO modules (project_id, name, sort) VALUES (?, ?, ?)`).run(pid, name, sort);
      mods[name] = Number(r.lastInsertRowid);
    }
    const demoCases = [
      ['TC-L01', '正确账号密码登录', '登录 / 注册', 'P0', '功能', ['核心流程', '冒烟'], '已注册有效账号', ['打开登录页', '输入正确账号密码', '点击登录'], '登录成功，跳转首页', '张三'],
      ['TC-L02', '密码错误提示', '登录 / 注册', 'P1', '功能', ['异常场景'], '已注册账号', ['打开登录页', '输入错误密码', '点击登录'], '提示「密码错误」，停留在登录页', '张三'],
      ['TC-L03', '账号不存在提示', '登录 / 注册', 'P1', '功能', ['异常场景'], '', ['打开登录页', '输入未注册账号', '点击登录'], '提示「账号不存在」', '张三'],
      ['TC-L04', '连续失败 5 次锁定', '登录 / 注册', 'P1', '安全', ['安全'], '已注册账号', ['连续输入错误密码 5 次', '第 6 次输入正确密码'], '账号被锁定 30 分钟，提示联系管理员', '张三'],
      ['TC-L05', '记住登录状态', '登录 / 注册', 'P2', '功能', [], '已注册账号', ['勾选「记住我」并登录', '关闭浏览器重新打开'], '免登录直接进入首页', '张三'],
      ['TC-C01', '加入购物车', '购物车', 'P0', '功能', ['核心流程'], '已登录，商品有库存', ['进入商品详情页', '点击「加入购物车」'], '购物车数量 +1，角标更新', '李四'],
      ['TC-C02', '购物车数量修改', '购物车', 'P1', '功能', [], '购物车有 2 件商品', ['修改某商品数量为 5'], '数量更新，合计金额正确', '李四'],
      ['TC-C03', '商品库存不足提示', '购物车', 'P1', '功能', ['边界'], '某商品库存仅 3 件', ['尝试把数量改为 10'], '提示库存不足，数量回退到最大可购数', '李四'],
      ['TC-C04', '清空购物车', '购物车', 'P2', '功能', [], '购物车有商品', ['点击清空按钮', '确认弹窗点「确定」'], '购物车清空，显示空状态', '李四'],
      ['TC-P01', '余额支付成功', '支付', 'P0', '功能', ['核心流程', '冒烟'], '余额充足', ['提交订单', '选择余额支付', '输入支付密码', '确认支付'], '支付成功，订单状态变为已支付', '王五'],
      ['TC-P02', '余额不足支付失败', '支付', 'P1', '功能', ['异常场景'], '余额不足', ['提交订单', '选择余额支付'], '提示余额不足，可选择其他支付方式', '王五'],
      ['TC-P03', '支付超时取消', '支付', 'P2', '功能', ['边界'], '待支付订单', ['进入收银台后不支付，等待超时'], '订单超时自动关闭，提示支付超时', '王五'],
      ['TC-P04', '支付密码错误上限', '支付', 'P1', '安全', ['安全'], '余额充足', ['支付时连续输入 3 次错误密码'], '第 3 次后当日锁定支付功能', '王五'],
      ['TC-O01', '提交订单', '订单管理', 'P0', '功能', ['核心流程'], '购物车有商品，收货地址已填', ['进入结算页', '确认地址与商品', '提交订单'], '订单创建成功，跳转支付', '赵六'],
      ['TC-O02', '订单列表分页', '订单管理', 'P2', '功能', [], '已有 30 个订单', ['进入订单列表', '翻页查看'], '每页 10 条，翻页正常，数据不重复', '赵六'],
      ['TC-O03', '取消未支付订单', '订单管理', 'P1', '功能', ['异常场景'], '有待支付订单', ['进入订单详情', '点击取消订单'], '订单取消成功，库存释放', '赵六'],
    ];
    const insertCase = db.prepare(
      `INSERT INTO cases (external_id, project_id, module_id, title, priority, type, tags, precondition, steps, expected, author, status)
       VALUES (?, ?, ?, ?, ?, '功能', ?, ?, ?, ?, ?, 'active')`
    );
    const caseIds: number[] = [];
    const tx = db.transaction(() => {
      for (const c of demoCases) {
        const r = insertCase.run(c[0], pid, mods[c[2] as string], c[1], c[3], JSON.stringify(c[5]), c[6], JSON.stringify(c[7]), c[8], c[9]);
        caseIds.push(Number(r.lastInsertRowid));
      }
    });
    tx();
    const ver = db.prepare(`INSERT INTO versions (project_id, name, code, owner, description) VALUES (?, ?, ?, ?, ?)`)
      .run(pid, 'v1.0.0', 'release-1.0', '测试组', '首个版本冒烟与回归');
    const vid = Number(ver.lastInsertRowid);
    const addVc = db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (?, ?)`);
    const tx2 = db.transaction(() => {
      for (const cid of caseIds) addVc.run(vid, cid);
    });
    tx2();
    const round = db.prepare(`INSERT INTO rounds (version_id, name, created_by, status) VALUES (?, '第 1 轮', '管理员', 'running')`).run(vid);
    const rid = Number(round.lastInsertRowid);
    const insertRec = db.prepare(
      `INSERT INTO exec_records (case_id, version_id, round_id, executor, result, duration_ms, note, snapshot, attachments)
       VALUES (?, ?, ?, '管理员', ?, ?, ?, ?, '[]')`
    );
    const tx3 = db.transaction(() => {
      for (let i = 0; i < caseIds.length; i++) {
        const cid = caseIds[i];
        const c = demoCases[i];
        const result = i === 1 || i === 3 || i === 10 ? 'failed' : i === 2 || i === 13 ? 'skipped' : 'passed';
        const note = result === 'failed' ? `实际表现与预期不符，详见缺陷跟踪` : '';
        insertRec.run(
          cid,
          vid,
          rid,
          result,
          Math.round(8000 + Math.random() * 30000),
          note,
          JSON.stringify({ title: c[1], steps: c[7], expected: c[8], priority: c[3] })
        );
      }
    });
    tx3();
    console.log('[seed] 已生成示例项目「星测商城」');
    return pid;
  }
  seedRbac();
}

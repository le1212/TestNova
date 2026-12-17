/**
 * 首屏并发压测（k6）：验证「页面 2 秒内」标准在 30 并发下是否守住。
 * 路径：/ 首页 HTML → /health → /assets antd 与主 bundle（br）→ /api/projects（鉴权 401 快拒）。
 * 阈值：p95 < 2000ms、错误率 < 1%——不达标 k6 以非零退出码结束（与自动化资产同一判定口径）。
 * 用法：k6 run server/perf/k6-homepage-smoke.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:3001';

export const options = {
  scenarios: {
    homepage_rush: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '15s', target: 10 },
        { duration: '30s', target: 30 },
        { duration: '30s', target: 30 },
        { duration: '10s', target: 0 },
      ],
    },
  },
  thresholds: {
    'http_req_duration{scenario:homepage_rush}': ['p(95)<2000'],
    // 401 快拒是预期响应，不算失败：以 check 通过率做正确性判据
    checks: ['rate>0.99'],
  },
};

export default function () {
  // 1. 首页 HTML（index.html no-cache，每次回源）
  const home = http.get(`${BASE}/`);
  check(home, { '首页 200': (r) => r.status === 200 });

  // 2. 健康检查（轻量哨兵）
  const health = http.get(`${BASE}/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  // 3. 首屏静态资源（预压缩协商，取入口 chunk）
  const indexAsset = home.json('') || home;
  const scripts = indexAsset ? String(indexAsset.body).match(/assets\/index-[^"]+\.js/g) || [] : [];
  if (scripts.length) {
    const res = http.get(`${BASE}/${scripts[0]}`, { headers: { 'Accept-Encoding': 'br' } });
    check(res, { '入口 chunk 200': (r) => r.status === 200 });
  }

  // 4. API 快拒路径（未带令牌的 /api/projects：覆盖鉴权中间件真实负载）
  const api = http.get(`${BASE}/api/projects`);
  check(api, { '鉴权快拒 401': (r) => r.status === 401 });

  sleep(1);
}

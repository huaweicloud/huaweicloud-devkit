import assert from 'node:assert/strict';
import test from 'node:test';

import { callTool } from '../plugins/huaweicloud-core/src/tools.mjs';

// Read-only searches must not reach the network for upgrade checks.
process.env.HUAWEICLOUD_SKIP_HCLOUD_PREINSTALL = '1';
process.env.HUAWEICLOUD_DEVKIT_SKIP_UPDATE = '1';

// Issue #680 evaluation set: 15 Chinese natural-language queries and the skill
// each one must route to. Acceptance gate: >= 13/15 correct top-1 routes.
const CASES = [
  { query: '帮我查一下我账号在华北北京四有哪些云主机', accept: ['huawei-ecs'] },
  { query: '创建一台 2C4G 的 Ubuntu 云服务器', accept: ['huawei-ecs'] },
  { query: '把本地 dist 目录部署成一个公网静态网站', accept: ['huawei-obs'] },
  { query: '给这台服务器绑定一个弹性公网IP', accept: ['huawei-vpc'] },
  { query: '看一下我的云数据库MySQL实例的状态', accept: ['huawei-rds'] },
  { query: '创建一个 Redis 缓存实例用于会话存储', accept: ['huawei-cloud-dds-dcs-instance-management'] },
  { query: '给生产环境的服务器配置一个每日备份策略', accept: ['huawei-cbr'] },
  { query: '我的ECS启动失败了 帮我分析原因', accept: ['huawei-ecs'] },
  { query: '开设一个 Kubernetes 集群用于微服务部署', accept: ['huawei-cce'] },
  { query: '部署一个函数处理图片自动压缩', accept: ['huawei-functiongraph'] },
  { query: '查一下我账号这个月的费用情况', accept: ['huawei-billing'] },
  { query: '把应用日志指标推送到云监控告警', accept: ['huawei-cloud-eye'] },
  { query: '申请HTTPS证书并配置到我的域名', accept: ['huawei-iac'] },
  { query: '我账号下的用户都有哪些权限 帮我审计一下', accept: ['huawei-iam'] },
  { query: '帮我领一下华为云的代金券', accept: ['huawei-voucher'] },
];

function topSkill(result) {
  return result.ok && result.results.length > 0 ? result.results[0].name : null;
}

test('Issue #680: Chinese natural-language queries route to the correct skill', async () => {
  let correct = 0;
  const mismatches = [];
  for (const { query, accept } of CASES) {
    const result = await callTool('huaweicloud_search_docs', { query });
    const top = topSkill(result);
    if (accept.includes(top)) {
      correct += 1;
    } else {
      mismatches.push(`${query} -> ${top} (expected ${accept.join('|')})`);
    }
  }
  assert.ok(correct >= 13, `Chinese routing accuracy ${correct}/15 is below the 13/15 gate: ${mismatches.join('; ')}`);
});

test('Issue #680: ASCII queries still route and are not regressed', async () => {
  const ecs = await callTool('huaweicloud_search_docs', { query: 'ECS' });
  assert.ok(ecs.ok);
  assert.ok(ecs.results.length > 0, 'ECS query should return results');
  assert.equal(ecs.results[0].name, 'huawei-ecs');

  const obs = await callTool('huaweicloud_search_docs', { query: 'OBS' });
  assert.ok(obs.ok);
  assert.ok(obs.results.length > 0, 'OBS query should return results');
  assert.equal(obs.results[0].name, 'huawei-obs');
});

test('Issue #680: filler words and dist do not cause false routing', async () => {
  const ubuntu = await callTool('huaweicloud_search_docs', { query: '创建一台 2C4G 的 Ubuntu 云服务器' });
  assert.ok(ubuntu.ok);
  assert.ok(ubuntu.results.length > 0);
  assert.equal(ubuntu.results[0].name, 'huawei-ecs', 'filler word "的" must not route to FunctionGraph');

  const dist = await callTool('huaweicloud_search_docs', { query: '把本地 dist 目录部署成一个公网静态网站' });
  assert.ok(dist.ok);
  assert.ok(dist.results.length > 0);
  assert.equal(dist.results[0].name, 'huawei-obs', 'build directory "dist" must not route to DDS/DCS');
});

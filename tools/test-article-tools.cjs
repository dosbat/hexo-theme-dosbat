'use strict';
const assert = require('node:assert/strict');
const choose = require('../lib/article-tools');
const catalog = require('../lib/tool-catalog').available(
  ['calc','dev','electric','probe','ports'].map(radar_section=>({layout:'radar', radar_section}))
);
function ids(title,tags=[],configured,available=catalog) {
  return choose({title,tags,configured,description:''},available).tools.map(item=>item.id);
}
for (const [term,id] of Object.entries({
  'IP 地址规划':'calc:cidr','Linux 文件权限':'calc:chmod','定时任务':'calc:cron',
  '磁盘阵列':'calc:raid','网站证书':'probe:ssl','网络带宽':'calc:transfer',
  '电缆选型':'elec:cable','JSON 格式化':'dev:minify','监控存储':'elec:cctv'
})) {
  assert.deepEqual(ids(term),[id]);
  assert.deepEqual(ids('实践记录',[term]),[id]);
}
assert.deepEqual(ids('电气施工'),['elec:cable','elec:power']);
assert.deepEqual(ids('IP 归属地'),['probe:ip']);
assert.deepEqual(ids('MySQL 授权与回收权限'),[]);
assert.deepEqual(ids('RAID',[],[]),[]);
assert.deepEqual(ids('RAID',[],['missing','calc:cron','calc:cron','dev:diff','calc:raid']),['calc:cron','dev:diff']);
assert.deepEqual(ids('RAID',[],undefined,[]),[]);
console.log('Article tool rules, overrides, deduplication, limits and missing tools verified.');

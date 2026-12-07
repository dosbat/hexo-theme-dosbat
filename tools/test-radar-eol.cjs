'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const radar = fs.readFileSync(path.join(__dirname,'../source/js/radar.js'),'utf8');
const at = '2026-12-07T03:53:48.770Z';
// Release records from source/data/radar/eol.json at ae55a75.
const records = [
  ['RabbitMQ','4.2','2025-10-27','2026-07-31','2030-06-30',true],
  ['MariaDB','10.6','2021-07-06','2026-07-06','2029-08-23',true],
  ['MariaDB','10.11','2023-02-16','2028-02-16','2028-02-16',false],
  ['MongoDB','8.2','2025-09-30','2026-07-31',null,true],
  ['Redis','8.12','2026-11-22',null,null,false],
  ['PostgreSQL','6.2','1997-10-02',null,null,true],
  ['Elasticsearch','9.5','2026-08-04',null,null,false],
  ['Valkey','9.2','2026-11-19','2031-11-19',null,false,'2029-11-19'],
  ['Windows Server','2016','2016-10-15','2027-01-12','2030-01-12',false,'2022-01-11','2030-01-07']
];
const products = new Map();
for (const [name,version,released,eol,extendedUntil,ended,activeUntil,securityUntil] of records) {
  if (!products.has(name)) products.set(name,{
    id:name.toLowerCase().replaceAll(' ','-'), name, url:'https://endoflife.date/'+name.toLowerCase().replaceAll(' ','-'), checkedAt:at, releases:[]
  });
  products.get(name).releases.push({version,released,eol,extendedUntil,ended,activeUntil,securityUntil});
}

// Implement the DOM methods used by the radar's EOL view.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.textContent = '';
    this.value = '';
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name,value) { this.attributes.set(name,value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(event,listener) { this.listeners.set(event,listener); }
  fire(event) { this.listeners.get(event)?.(); }
  showModal() { this.open = true; }
  focus() {}
  querySelectorAll(tag) {
    return this.children.filter(child=>child instanceof Element).flatMap(child=>
      [...(child.tag===tag?[child]:[]),...child.querySelectorAll(tag)]);
  }
  querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null; }
  add(tag) { const child = new Element(tag); this.append(child); return child; }
  createTHead() { return this.add('thead'); }
  createTBody() { return this.add('tbody'); }
  insertRow() { return this.add('tr'); }
  insertCell() { return this.add('td'); }
}

async function render(instant = at) {
  const target = new Element('div');
  const root = new Element('div');
  root.dataset = {radarKey:'lifecycle',siteBase:'/',firstView:'eol'};
  const nodes = new Map([
    ['[data-output=eol]',target],['#radar-updated',new Element('time')],['#radar-refresh',new Element('button')]
  ]);
  root.querySelector = selector=>nodes.get(selector) ?? null;
  class Clock extends Date {
    constructor(...args) { super(...(args.length?args:[instant])); }
  }
  vm.runInNewContext(radar,{
    document:{querySelector:()=>root,createElement:tag=>new Element(tag)},
    window:{addEventListener() {}}, location:new URL('https://dosbat.com/tools/lifecycle/?view=eol'),
    Node:Element, Option:class extends Element { constructor(text,value) {
      super('option'); this.textContent=text; this.value=value;
    } },
    URL, URLSearchParams, Date:Clock, AbortSignal,
    fetch:async url=>{
      assert.equal(url.pathname,'/data/radar/eol.json');
      return {ok:true,json:async()=>({at,items:[...products.values()]})};
    }
  },{filename:'radar.js'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(target.querySelector('tbody'),'EOL table should render');
  const find = (name,version)=>{
    const row = target.querySelector('tbody')?.children.find(({children})=>
      children[0].querySelector('a')?.textContent===name&&children[0].querySelector('small')?.textContent===version);
    assert.ok(row,name+' '+version+' should render');
    const [, ,phase,next,regular,extended,security,finish,action] = row.children;
    action.querySelector('button').fire('click');
    const dialog = target.querySelector('dialog');
    const [,meter] = dialog.children;
    return {
      active:dialog.querySelectorAll('dd')[2].textContent,regular:regular.textContent,extended:extended.textContent,
      phase:phase.children[0].textContent,end:finish.querySelector('strong').textContent,
      next:next.querySelector('strong')?.textContent,security:security.textContent,
      status:meter.children[0].textContent,expired:meter.className.split(' ').includes('expired'),
      progress:meter.querySelector('progress')
    };
  };
  return Object.assign(find,{target});
}

test('December snapshot shows extended support and both dates for RabbitMQ and MariaDB',async()=>{
  const find = await render();
  const rabbit = find('RabbitMQ','4.2');
  assert.equal(rabbit.status,'常规维护已结束 · 延长支持剩余 1301 天');
  assert.equal(rabbit.phase,'延长支持');
  assert.equal(rabbit.regular,'2026-07-31');
  assert.equal(rabbit.end,'2030-07-01');
  assert.equal(rabbit.extended,'2030-06-30');
  assert.equal(rabbit.expired,false);
  assert.equal(rabbit.progress.value,129);
  assert.equal(rabbit.progress.attributes.get('aria-label'),'已用延长支持周期');
  const maria = find('MariaDB','10.6');
  assert.equal(maria.status,'常规维护已结束 · 延长支持剩余 990 天');
  assert.equal(maria.expired,false);
});

test('RabbitMQ switches phases at the Beijing midnight after each deadline',async()=>{
  for (const [instant,status,expired] of [
    ['2026-07-30T15:59:59Z','常规维护剩余 1 天',false],
    ['2026-07-31T15:59:59Z','常规维护今天截止',false],
    ['2026-07-31T16:00:00Z','常规维护已结束 · 延长支持剩余 1429 天',false],
    ['2030-06-30T15:59:59Z','常规维护已结束 · 延长支持今天截止',false],
    ['2030-06-30T16:00:00Z','全部支持已结束 1 天',true]
  ]) {
    const row = (await render(instant))('RabbitMQ','4.2');
    assert.equal(row.status,status,instant);
    assert.equal(row.expired,expired,instant);
  }
});

test('MongoDB without extended support and MariaDB with matching dates close after the deadline',async()=>{
  for (const [name,version,instant] of [
    ['MongoDB','8.2','2026-07-31'],['MariaDB','10.11','2028-02-16']
  ]) {
    const deadline = (await render(instant+'T15:59:59Z'))(name,version);
    assert.equal(deadline.status,'常规维护今天截止');
    const following = (await render(instant+'T16:00:00Z'))(name,version);
    assert.equal(following.status,'全部支持已结束 1 天');
    assert.equal(following.expired,true);
  }
});

test('Missing dates, confirmed EOL and active-support dates have separate meanings',async()=>{
  const find = await render();
  for (const [name,version] of [['Redis','8.12'],['Elasticsearch','9.5']]) {
    const row = find(name,version);
    assert.equal(row.status,'常规维护截止日期未公布');
    assert.equal(row.regular,'未公布');
    assert.equal(row.extended,'暂无记录');
    assert.equal(row.progress,null);
    assert.equal(row.expired,false);
  }
  assert.equal(find('PostgreSQL','6.2').status,'全部支持已结束 · 日期未公布');
  const valkey = find('Valkey','9.2');
  assert.equal(valkey.active,'2029-11-19');
  assert.equal(valkey.status,'常规维护剩余 1808 天');
});

test('Ledger combines search, category and status filters and sorts end dates',async()=>{
  const find = await render();
  const {target} = find;
  const search = target.querySelector('input');
  const [category,phase] = target.querySelectorAll('select');
  const rowCount = ()=>target.querySelector('tbody')?.children.length ?? 0;
  const card = key=>target.querySelectorAll('button').find(button=>button.dataset.phase===key);
  const dates = ()=>target.querySelector('tbody').children.map(row=>row.children[7].querySelector('strong').textContent);
  assert.equal(rowCount(),9);
  assert.equal(card('all').querySelector('strong').textContent,'9');
  assert.equal(card('extended').querySelector('strong').textContent,'3');

  card('extended').fire('click');
  assert.equal(phase.value,'extended');
  assert.equal(card('extended').attributes.get('aria-pressed'),'true');
  assert.equal(rowCount(),3);
  category.value='数据库';
  category.fire('change');
  assert.equal(rowCount(),1);
  assert.equal(find('MariaDB','10.6').end,'2029-08-24');

  search.value='rabbit 4.2';
  search.fire('input');
  assert.equal(rowCount(),0);
  category.value='';
  category.fire('change');
  assert.equal(rowCount(),1);
  assert.equal(find('RabbitMQ','4.2').phase,'延长支持');

  search.value='';
  search.fire('input');
  const sort=target.querySelectorAll('button').find(button=>button.className==='radar-eol-sort');
  sort.fire('click');
  assert.deepEqual(dates(),['2029-08-24','2030-01-08','2030-07-01']);
  sort.fire('click');
  assert.deepEqual(dates(),['2030-07-01','2030-01-08','2029-08-24']);
});

test('Windows Server 2016 keeps mainstream, extended support, and ESU distinct',async()=>{
  const find = await render();
  const server = find('Windows Server','2016');
  assert.equal(server.phase,'延长支持');
  assert.equal(server.regular,'2022-01-11');
  assert.equal(server.extended,'2027-01-12');
  assert.equal(server.next,'2027-01-12');
  assert.equal(server.security,'2030-01-07');
  const esu = (await render('2027-01-12T16:00:00Z'))('Windows Server','2016');
  assert.equal(esu.phase,'扩展安全更新（ESU）');
  assert.equal(esu.next,'2030-01-07');
  assert.equal((await render('2030-01-07T16:00:00Z'))('Windows Server','2016').phase,'生命周期结束');
});

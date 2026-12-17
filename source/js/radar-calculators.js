(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const find = selector => root.querySelector(selector);
  const fmt = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const minute = 60000;
  const day = 1440 * minute;
  const bounds = [[0,59],[0,23],[1,31],[1,12],[0,7]];
  const fieldNames = ['分钟','小时','日期','月份','星期'];

  function parse(field,min,max,isWeekday) {
    const values = new Set();
    for (const element of field.split(',')) {
      const match = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(element);
      if (!match) throw Error('字段只能使用数字、*、逗号、横线及 / 步长。');
      const [base,step] = [match[1],Number(match[2] || 1)];
      const [from,to] = base === '*' ? [min,max] : base.split('-').map(Number);
      const end = to ?? (match[2] ? max : from);
      if (from < min || end > max || end < from || step < 1) throw Error('字段取值应在 '+min+'–'+max+' 之间，步长须大于零。');
      for (let value=from;value<=end;value+=step) values.add(isWeekday&&value===7 ? 0 : value);
    }
    return values;
  }
  function upcoming(fields,offset,limit,now=Date.now()) {
    const [minutes,hours,dates,months,weekdays] = fields.map((field,index)=>{
      try { return parse(field,...bounds[index],index===4); }
      catch(error) { throw Error(fieldNames[index]+'字段：'+error.message); }
    });
    const times = [...hours].sort((a,b)=>a-b).flatMap(h=>[...minutes].sort((a,b)=>a-b).map(m=>(h*60+m)*minute));
    const localNow = now + offset;
    const firstDay = Math.floor(localNow/day)*day;
    const next = [];
    const combine = fields[2].startsWith('*') || fields[4].startsWith('*') ? (a,b)=>a&&b : (a,b)=>a||b;
    for (let date=firstDay;date<firstDay+32*366*day && next.length<limit;date+=day) {
      const calendar = new Date(date);
      if (!months.has(calendar.getUTCMonth()+1) || !combine(dates.has(calendar.getUTCDate()),weekdays.has(calendar.getUTCDay()))) continue;
      for (const time of times) {
        if (date+time <= localNow) continue;
        next.push(date+time-offset);
        if(next.length===limit) break;
      }
    }
    return next;
  }
  function node(tag,text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }
  function fieldsList(rows) {
    const list = document.createElement('dl');
    list.className = 'radar-tool-results';
    rows.forEach(([label,value])=>{
      const item = document.createElement('div');
      item.append(node('dt',label),node('dd',value));
      list.append(item);
    });
    return list;
  }
  function copyResult(text,label='复制结果') {
    const control=node('button',label);
    control.type='button';
    control.className='radar-action radar-copy-result';
    const feedback=node('span','');
    feedback.setAttribute('role','status');
    feedback.className='radar-copy-feedback';
    control.addEventListener('click',async()=>{
      try {
        await navigator.clipboard.writeText(text());
        window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message:'已复制'}}));
        feedback.textContent='已复制';
      } catch { feedback.textContent='无法访问剪贴板，请选中结果复制。'; }
    });
    const actions=node('div','');
    actions.className='radar-result-actions';
    actions.append(control,feedback);
    return actions;
  }
  function copyFields(rows) {
    return copyResult(()=>rows.map(([label,value])=>label+'：'+value).join('\n'));
  }
  function cron() {
    const output = find('#radar-cron-result');
    const fields = find('#radar-cron-expression').value.trim().split(/\s+/);
    try {
      if (fields.length!==5) throw Error('需要 5 个字段，按分钟、小时、日期、月份、星期依次填写。');
      const zone = find('#radar-cron-zone').value;
      const limit = Number(find('#radar-cron-count').value);
      const next = upcoming(fields,zone==='UTC'?0:8*60*minute,limit);
      const weekday = ['日','一','二','三','四','五','六','日'];
      function formatField(field,index) {
        if(field==='*') return '任意'+fieldNames[index];
        const label = value => index===4 ? '周'+weekday[value] : value+([' 分',' 点',' 日',' 月',''][index]);
        return field.split(',').map(part=>{
          const [base,step] = part.split('/');
          const [start,end] = base.split('-');
          const value = base==='*'?'全范围':end?label(Number(start))+'至'+label(Number(end)):label(Number(start));
          return step ? value+'起每隔 '+step+' 个单位' : value;
        }).join('、');
      }
      const description = fields.map((field,index)=>formatField(field,index));
      const rule = (fields[2].startsWith('*') || fields[4].startsWith('*')) ? '，' : ' 或 ';
      const sentence = description[3]+'，'+description[2]+rule+description[4]+'，在 '+description[1]+' '+description[0]+' 执行。';
      const format = new Intl.DateTimeFormat('zh-CN',{dateStyle:'full',timeStyle:'short',timeZone:zone});
      const list = document.createElement('ol');
      next.forEach(time=>list.append(node('li',format.format(time))));
      output.replaceChildren(node('p',sentence),node('h3','未来 '+next.length+' 次执行 · '+(zone==='UTC'?'UTC':'北京时间')),list);
      if (!next.length) output.append(node('p','未来 32 年内没有匹配时间，请检查日期和月份组合。'));
      else output.append(copyResult(()=>[fields.join(' ')+' · '+zone,...next.map(time=>format.format(time))].join('\n')));
    } catch(error) { const warning=node('p',error.message); warning.className='field-warning'; output.replaceChildren(warning); }
  }
  const raidRules = {
    '0': {minimum:2,usable:n=>n, failure:()=> '0 块',read:n=>n,write:n=>n,penalty:'无'},
    '1': {minimum:2,usable:()=>1, failure:n=>(n-1)+' 块',read:n=>n,write:()=>1,penalty:'写入每份镜像'},
    '5': {minimum:3,usable:n=>n-1, failure:()=> '1 块',read:n=>n,write:n=>n-1,penalty:'小随机写约 4 次 I/O'},
    '6': {minimum:4,usable:n=>n-2, failure:()=> '2 块',read:n=>n,write:n=>n-2,penalty:'小随机写约 6 次 I/O'},
    '10':{minimum:4,usable:n=>n/2, failure:n=>'任意 1 块；不同镜像组最多 '+n/2+' 块',read:n=>n,write:n=>n/2,penalty:'写入两份镜像'}
  };
  function raid() {
    const output = find('#radar-raid-result');
    const level = find('#radar-raid-level').value;
    const rules = raidRules[level];
    const disks = find('#radar-raid-count').valueAsNumber;
    const drive = find('#radar-raid-capacity').valueAsNumber;
    const unit = find('#radar-raid-unit').value;
    if (!Number.isInteger(disks)||disks<rules.minimum||disks>128||(level==='10'&&disks%2)) {
      output.replaceChildren(node('p','RAID '+level+' 需要 '+rules.minimum+'–128 块磁盘'+(level==='10'?'，且盘数须为偶数。':'。')));
      return;
    }
    if (!(drive>0 && drive<=1000000)) {
      output.replaceChildren(node('p','单盘容量须大于零且不超过 1,000,000 '+unit+'。'));
      return;
    }
    const usable = rules.usable(disks)*drive;
    const rawTotal = disks*drive;
    const efficiency = Math.round((usable/rawTotal)*1000)/10;
    const tb = unit==='GB'?usable/1000:usable;
    const rows=[
      ['可用容量',fmt.format(usable)+' '+unit+' ≈ '+fmt.format(tb*1e12/2**40)+' TiB'],
      ['原始总容量',fmt.format(rawTotal)+' '+unit],
      ['空间利用率',fmt.format(efficiency)+'%'],
      ['容错盘数',rules.failure(disks)],['理想并行读倍率','约 '+rules.read(disks)+'×'],
      ['理想满条带写倍率','约 '+rules.write(disks)+'×'],['写入开销',rules.penalty]
    ];
    output.replaceChildren(fieldsList(rows),copyFields(rows));
  }

  function ipv4(value) {
    const parts = value.split('.');
    if (parts.length!==4 || parts.some(part=>!/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part)>255)) {
      throw Error('IPv4 地址应包含 4 个 0–255 的十进制数。');
    }
    return parts.reduce((total,part)=>total*256+Number(part),0);
  }
  const allIPv4 = 2**32-1;
  const octets = value => [24,16,8,0].map(bits=>(value>>>bits)&255);
  const dotted = value => octets(value).join('.');
  const binary = value => octets(value).map(octet=>octet.toString(2).padStart(8,'0')).join('.');
  const hex = value => '0x'+value.toString(16).toUpperCase().padStart(8,'0');
  const hexOctets = value => octets(value).map(octet=>octet.toString(16).toUpperCase().padStart(2,'0')).join('.');

  function wholeNumber(value,min,max,message) {
    if (!Number.isSafeInteger(value) || value<min || value>max) throw Error(message);
    return value;
  }
  function readHex(text) {
    if (/^(?:[0-9a-f]{2}\.){3}[0-9a-f]{2}$/i.test(text)) return parseInt(text.replaceAll('.',''),16);
    if (/^(?:0x)?[0-9a-f]{1,8}$/i.test(text)) return parseInt(text.replace(/^0x/i,''),16);
    throw Error('请输入十六进制 IPv4，例如 C0.A8.0A.01 或 0xC0A80A01。');
  }
  function readPrefix(input) {
    const text = input.trim().replace(/^\//,'');
    if (/^\d{1,2}$/.test(text)) return wholeNumber(Number(text),0,32,'前缀长度应为 0–32。');
    const mask = /[a-fx]/i.test(text) ? readHex(text) : ipv4(text);
    const bits = Math.log2(allIPv4-mask+1);
    if (!Number.isInteger(bits)) throw Error('子网掩码的二进制 1 必须从左侧连续排列。');
    return 32-bits;
  }
  function readNetwork(text,separatePrefix) {
    const fields = text.trim().split(/\s*\/\s*|\s+/);
    if (fields.length>2 || !(separatePrefix || fields[1])) throw Error('请输入 IPv4 地址与前缀，例如 192.168.10.0/24。');
    return {
      address:ipv4(fields[0]),
      prefix:readPrefix(separatePrefix || fields[1]),
      fields
    };
  }
  function subnet(address,prefix) {
    const size = 2**(32-prefix);
    const network = Math.floor(address/size)*size;
    const last = network+size-1;
    const reserved = prefix<31 ? 1 : 0;
    return {
      size,network,first:network+reserved,end:last-reserved,hosts:size-2*reserved,
      mask:allIPv4-size+1,wildcard:size-1,broadcast:reserved?last:null
    };
  }
  function broadcastAddress(info) {
    return info.broadcast===null ? '无独立广播地址' : dotted(info.broadcast);
  }
  function showResults(id,calculate) {
    const output = find(id);
    try {
      const rows=calculate();
      output.replaceChildren(fieldsList(rows),copyFields(rows));
    }
    catch (error) { const warning=node('p',error.message); warning.className='field-warning'; output.replaceChildren(warning); }
  }
  function cidr() {
    showResults('#radar-cidr-result',()=>{
      const input = find('#radar-cidr-input');
      const mask = find('#radar-cidr-mask');
      const raw = input.value.trim();
      const {address,prefix,fields} = readNetwork(raw,/[\/\s]/.test(raw) ? '' : mask.value.trim());
      if (fields.length===2) {
        input.value=fields[0];
        mask.value=fields[1];
      }
      const info = subnet(address,prefix);
      return [
        ['网络地址',dotted(info.network)+'/'+prefix],['子网掩码',dotted(info.mask)],['反掩码',dotted(info.wildcard)],
        ['可用主机数',fmt.format(info.hosts)],['首个可用 IP',dotted(info.first)],['末个可用 IP',dotted(info.end)],
        ['广播地址',broadcastAddress(info)],['地址总数',fmt.format(info.size)]
      ];
    });
  }
  function networkMask() {
    showResults('#radar-mask-result',()=>{
      const prefix = readPrefix(find('#radar-mask-input').value);
      const info = subnet(0,prefix);
      return [
        ['CIDR 前缀','/'+prefix],['点分十进制',dotted(info.mask)],['十六进制',hexOctets(info.mask)],
        ['反掩码',dotted(info.wildcard)],['可用地址数',fmt.format(info.hosts)],['地址总数',fmt.format(info.size)]
      ];
    });
  }
  function prefixForHosts(count) {
    return 32-Math.ceil(Math.log2(wholeNumber(count,1,allIPv4-1,'主机数应为 1–4,294,967,294 的整数。')+2));
  }
  function hostMask() {
    showResults('#radar-host-mask-result',()=>{
      const prefix = prefixForHosts(find('#radar-host-mask-input').valueAsNumber);
      const info = subnet(0,prefix);
      return [['最小子网前缀','/'+prefix],['子网掩码',dotted(info.mask)],['可容纳主机数',fmt.format(info.hosts)]];
    });
  }

  let lastAddress;
  function readAddress(text,base) {
    if (base==='dotted') return ipv4(text);
    if (base==='hex') return readHex(text);
    if (base==='decimal' && /^\d{1,10}$/.test(text)) {
      return wholeNumber(Number(text),0,allIPv4,'十进制整数应在 0–4,294,967,295 范围内。');
    }
    if (base==='binary') {
      const value = text.replace(/^0b/i,'');
      if (/^[01]{1,32}$/.test(value) || /^(?:[01]{8}[. ]){3}[01]{8}$/.test(value)) {
        return parseInt(value.replace(/[. ]/g,''),2);
      }
      throw Error('请输入 1–32 位二进制数，或 4 组 8 位二进制数。');
    }
    throw Error('请输入 32 位无符号十进制整数。');
  }
  function addressFormat() {
    showResults('#radar-ip-format-result',()=>{
      const address = readAddress(find('#radar-ip-format-input').value.trim(),find('#radar-ip-base').value);
      lastAddress=address;
      return [['点分十进制',dotted(address)],['二进制',binary(address)],['十六进制',hex(address)],
        ['十进制整数',String(address)],['按位取反',dotted(allIPv4-address)]];
    });
  }
  find('#radar-ip-base').addEventListener('change',event=>{
    if (lastAddress===undefined) return;
    const format = {dotted,binary,hex,decimal:String}[event.target.value];
    find('#radar-ip-format-input').value=format(lastAddress);
    addressFormat();
  });

  const splitControls = {
    prefix:{label:'目标前缀',min:0,max:32,value:26},
    count:{label:'最少子网数',min:1,max:allIPv4+1,value:4},
    hosts:{label:'每网最少主机数',min:1,max:allIPv4-1,value:62}
  };
  const splitStatus = find('#radar-subnet-status');
  const splitList = find('#radar-subnet-list');
  const splitValue = find('#radar-subnet-value');
  const splitMode = find('#radar-subnet-mode');
  const splitPrev = find('#radar-subnet-prev');
  const splitNext = find('#radar-subnet-next');
  const pageSize=8;
  let split;
  let page=0;
  function splitSubnets() {
    try {
      const {address,prefix:parent} = readNetwork(find('#radar-subnet-parent').value,find('#radar-subnet-base').value);
      const mode = splitMode.value;
      const config = splitControls[mode];
      const value = wholeNumber(splitValue.valueAsNumber,config.min,config.max,config.label+'超出可用范围。');
      const prefix = mode==='prefix' ? value : mode==='count' ? parent+Math.ceil(Math.log2(value)) : prefixForHosts(value);
      if (prefix<parent || prefix>32) throw Error('当前父网无法满足该划分条件。');
      const parentInfo = subnet(address,parent);
      const child = subnet(0,prefix);
      split={start:parentInfo.network,prefix,count:parentInfo.size/child.size,child};
      page=0;
      splitStatus.textContent=dotted(split.start)+'/'+parent+' 可划分为 '+fmt.format(split.count)+' 个 /'+prefix+
        ' 子网，子网掩码 '+dotted(child.mask)+'，每网 '+fmt.format(child.hosts)+' 个可用地址。';
      splitList.hidden=false;
      renderSubnetPage();
    } catch (error) {
      split=null;
      splitStatus.textContent=error.message;
      splitList.hidden=true;
    }
  }
  splitList.append(copyResult(()=>[splitStatus.textContent,...Array.from(find('#radar-subnet-rows').rows,
    row=>Array.from(row.cells,cell=>cell.textContent).join('\t'))].join('\n'),'复制本页结果'));
  function renderSubnetPage() {
    const rows = find('#radar-subnet-rows');
    const first = page*pageSize;
    const end = Math.min(first+pageSize,split.count);
    const fragment = document.createDocumentFragment();
    for (let index=first;index<end;index++) {
      const info = subnet(split.start+index*split.child.size,split.prefix);
      const row = document.createElement('tr');
      [dotted(info.network)+'/'+split.prefix,dotted(info.first),dotted(info.end),broadcastAddress(info)]
        .forEach(value=>row.append(node('td',value)));
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    find('#radar-subnet-page').textContent=fmt.format(first+1)+'–'+fmt.format(end)+' / '+fmt.format(split.count);
    find('#radar-subnet-pagination').hidden=split.count<=pageSize;
    splitPrev.disabled=page===0;
    splitNext.disabled=end===split.count;
  }
  splitMode.addEventListener('change',()=>{
    const {label,min,max,value} = splitControls[splitMode.value];
    find('#radar-subnet-value-label').textContent=label;
    Object.assign(splitValue,{min,max,value});
    splitSubnets();
  });
  find('#radar-subnet-base').addEventListener('change',splitSubnets);
  splitPrev.addEventListener('click',()=>{if (split && page>0) {page--;renderSubnetPage();}});
  splitNext.addEventListener('click',()=>{if (split && (page+1)*pageSize<split.count) {page++;renderSubnetPage();}});

  for (const [id,calculate] of [
    ['#radar-cidr-form',cidr],['#radar-mask-form',networkMask],['#radar-host-mask-form',hostMask],
    ['#radar-ip-format-form',addressFormat],['#radar-subnet-split',splitSubnets]
  ]) {
    find(id).addEventListener('submit',event=>{event.preventDefault();calculate();});
    calculate();
  }
  find('#radar-cron-form').addEventListener('submit',event=>{event.preventDefault();cron();});
  const cronPreset = find('#radar-cron-preset');
  const cronExpression = find('#radar-cron-expression');
  cronPreset.value = cronExpression.value;
  cronPreset.addEventListener('change',()=>{
    if (!cronPreset.value) { cronExpression.focus(); return; }
    cronExpression.value = cronPreset.value;
    cron();
  });
  cronExpression.addEventListener('input',()=>{
    const value = cronExpression.value.trim();
    cronPreset.value = [...cronPreset.options].some(option=>option.value===value) ? value : '';
  });
  find('#radar-cron-zone').addEventListener('change',cron);
  find('#radar-cron-count').addEventListener('change',cron);
  find('#radar-raid-form').addEventListener('submit',event=>{event.preventDefault();raid();});
  find('#radar-raid-form').addEventListener('input',raid);
  cron();
  raid();

  /* Quick network troubleshooting command copy */
  root.querySelectorAll('[data-copy-cmd]').forEach(button => {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copyCmd);
        window.dispatchEvent(new CustomEvent('dosbat:notice',{detail:{message:'已复制'}}));
        const orig = button.textContent;
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = orig; }, 1400);
      } catch { button.textContent = '请手动复制'; }
    });
  });

  /* Chmod permission calculator */
  const chmodOctal = find('#radar-chmod-octal');
  const chmodPath = find('#radar-chmod-path');
  const chmodMatrix = find('#radar-chmod-matrix');
  const chmodOutput = find('#radar-chmod-result');
  if (chmodOctal && chmodMatrix && chmodOutput) {
    const roles = ['owner', 'group', 'other'];
    const bitsToSym = digit => ((digit & 4) ? 'r' : '-') + ((digit & 2) ? 'w' : '-') + ((digit & 1) ? 'x' : '-');
    const syncMatrixFromDigits = digits => {
      roles.forEach((role, idx) => {
        const val = digits[idx];
        chmodMatrix.querySelectorAll(`[data-chmod-role="${role}"] input[data-chmod-bit]`).forEach(box => {
          box.checked = Boolean(val & Number(box.dataset.chmodBit));
        });
      });
    };
    const readDigitsFromMatrix = () => roles.map(role => {
      let sum = 0;
      chmodMatrix.querySelectorAll(`[data-chmod-role="${role}"] input[data-chmod-bit]`).forEach(box => {
        if (box.checked) sum += Number(box.dataset.chmodBit);
      });
      return sum;
    });
    const chmodAdvice = code => {
      if (code === '777' || code.endsWith('7') || code.endsWith('6') || code.endsWith('2') || code.endsWith('3')) {
        return '注意：其他人（Other）包含写权限，生产环境存在篡改风险，建议收紧为 755 或 644。';
      }
      if (code === '600' || code === '400') return '适合 SSH 私钥、数据库凭证与敏感配置文件，仅所有者可访问。';
      if (code === '700') return '适合私有脚本或配置目录（如 ~/.ssh）。';
      if (code === '755') return '适合可执行脚本、程序与常规 Web 目录。';
      if (code === '644') return '适合常规配置文件、源码与静态资源。';
      return '请结合最小权限原则确认用户组与其他人的访问范围。';
    };
    const renderChmod = (source = 'octal') => {
      let digits;
      if (source === 'matrix') {
        digits = readDigitsFromMatrix();
        chmodOctal.value = digits.join('');
      } else {
        const raw = chmodOctal.value.trim();
        if (!/^[0-7]{3}$/.test(raw)) {
          chmodOutput.replaceChildren(node('p', '请输入 3 位八进制权限值（000–777），例如 755 或 644。'));
          return;
        }
        digits = [...raw].map(Number);
        syncMatrixFromDigits(digits);
      }
      const code = digits.join('');
      const sym = digits.map(bitsToSym).join('');
      const target = (chmodPath?.value || '').trim() || '<path>';
      const cmd = 'chmod ' + code + ' ' + target;
      const rows = [
        ['八进制表示', code],
        ['文件符号表示', '-' + sym],
        ['目录符号表示', 'd' + sym],
        ['执行命令', cmd],
        ['安全建议', chmodAdvice(code)]
      ];
      chmodOutput.replaceChildren(fieldsList(rows), copyResult(() => cmd, '复制 chmod 命令'));
    };
    find('#radar-chmod-form').addEventListener('submit', event => { event.preventDefault(); renderChmod('octal'); });
    chmodOctal.addEventListener('input', () => renderChmod('octal'));
    chmodPath?.addEventListener('input', () => renderChmod('octal'));
    chmodMatrix.addEventListener('change', () => renderChmod('matrix'));
    root.querySelectorAll('[data-chmod-preset]').forEach(btn => btn.addEventListener('click', () => {
      chmodOctal.value = btn.dataset.chmodPreset;
      renderChmod('octal');
    }));
    renderChmod('octal');
  }

  /* Transfer time estimator */
  const transferForm = find('#radar-transfer-form');
  const transferOutput = find('#radar-transfer-result');
  if (transferForm && transferOutput) {
    const formatDuration = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return '—';
      if (seconds < 1) return (seconds * 1000).toFixed(0) + ' 毫秒';
      const total = Math.round(seconds);
      const d = Math.floor(total / 86400);
      const h = Math.floor((total % 86400) / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const parts = [];
      if (d) parts.push(d + ' 天');
      if (h) parts.push(h + ' 小时');
      if (m) parts.push(m + ' 分');
      if (s || !parts.length) parts.push(s + ' 秒');
      return parts.join(' ');
    };
    const renderTransfer = () => {
      const size = find('#radar-transfer-size').valueAsNumber;
      const sizeUnit = find('#radar-transfer-size-unit').value;
      const bw = find('#radar-transfer-bw').valueAsNumber;
      const bwUnit = find('#radar-transfer-bw-unit').value;
      if (!(size > 0 && size <= 1000000)) {
        transferOutput.replaceChildren(node('p', '数据大小须大于零且不超过 1,000,000 ' + sizeUnit + '。'));
        return;
      }
      if (!(bw > 0 && bw <= 1000000)) {
        transferOutput.replaceChildren(node('p', '链路带宽须大于零且不超过 1,000,000 ' + bwUnit + '。'));
        return;
      }
      const bytes = size * ({ MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[sizeUnit]);
      const bps = bw * (bwUnit === 'Gbps' ? 1e9 : 1e6);
      const idealBytesPerSec = bps / 8;
      const realBytesPerSec = idealBytesPerSec * 0.85;
      const idealSec = bytes / idealBytesPerSec;
      const realSec = bytes / realBytesPerSec;
      const rows = [
        ['数据总量', fmt.format(size) + ' ' + sizeUnit],
        ['链路带宽', fmt.format(bw) + ' ' + bwUnit],
        ['理论峰值速率', fmt.format(idealBytesPerSec / (1024 ** 2)) + ' MiB/s（' + fmt.format(idealBytesPerSec / 1e6) + ' MB/s）'],
        ['理论最快耗时', formatDuration(idealSec)],
        ['实际估算速率 (85%)', fmt.format(realBytesPerSec / (1024 ** 2)) + ' MiB/s'],
        ['实际预计耗时 (85%)', formatDuration(realSec)]
      ];
      transferOutput.replaceChildren(fieldsList(rows), copyFields(rows));
    };
    transferForm.addEventListener('submit', event => { event.preventDefault(); renderTransfer(); });
    transferForm.addEventListener('input', renderTransfer);
    root.querySelectorAll('[data-bw-preset]').forEach(btn => btn.addEventListener('click', () => {
      const [val, unit] = btn.dataset.bwPreset.split(':');
      find('#radar-transfer-bw').value = val;
      find('#radar-transfer-bw-unit').value = unit;
      renderTransfer();
    }));
    renderTransfer();
  }
})();

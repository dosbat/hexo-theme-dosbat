(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const section = root.dataset.radarKey;
  const siteBase = new URL(root.dataset.siteBase,location.href);
  const requestedView = new URLSearchParams(location.search).get('view');
  const migrated = {'calc:ports':'tools/ports/','net:mirrors':'tools/mirrors/',
    'lifecycle:lifecycle-news':'tools/lifecycle/?view=ops','brief:notices':'tools/lifecycle/?view=notices',
    'brief:#radar-notices':'tools/lifecycle/?view=notices','brief:#radar-brief-ops':'tools/lifecycle/?view=ops'};
  const nextPage=migrated[section+':'+requestedView] || migrated[section+':'+location.hash];
  if (nextPage) {
    location.replace(new URL(nextPage,siteBase));
    return;
  }
  const state = new Map();
  const pending = new Map();
  const labels = { none:'正常', minor:'部分异常', major:'服务中断', critical:'严重中断', unknown:'状态未知' };
  const regions = new Intl.DisplayNames(['zh-CN'], { type:'region' });
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle:'medium', timeZone:'Asia/Shanghai' });
  const api = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
    ? 'http://127.0.0.1:8787/api/' : 'https://api.dosbat.com/api/';
  const data = new URL('data/radar/',siteBase);
  root.querySelectorAll('[data-brand]').forEach(icon => {
    icon.src = new URL('brands/' + icon.dataset.brand + '.svg',data);
  });
  const providers = { openai:['OpenAI','openai'], anthropic:['Anthropic','anthropic'], google:['Google','google'],
    deepseek:['DeepSeek','deepseek'], qwen:['Qwen','qwen'], 'meta-llama':['Meta','meta'], 'x-ai':['xAI','xai'],
    mistralai:['Mistral AI','mistral'], moonshotai:['Moonshot AI','moonshot'], 'z-ai':['Zhipu AI','zai'], minimax:['MiniMax','minimax'] };
  const productLogos = { 'moby/moby':'docker', 'nginx/nginx':'nginx', 'ollama/ollama':'ollama', 'openwrt/openwrt':'openwrt', 'microsoft/vscode':'vscode' };
  const monochrome = new Set(['openai','anthropic','xai','moonshot','zai','github','ollama','openwrt','vercel','sonos','elevenlabs']);
  const bitmapBrands = {tuna:'png',ustc:'png',daocloud:'png',npmmirror:'png',tencentcloud:'ico',
    porkbun:'png',spaceship:'png',namecheap:'png',godaddy:'ico',dynadot:'png',west:'png',huaweicloud:'ico',
    redhat:'ico',centos:'png',fedora:'ico',archlinux:'png',opensuse:'png',linuxmint:'ico',apple:'ico'};
  const mirrorGuides = {
    'registry-1.docker.io': ['docker','用 Docker 拉取公开镜像。探测返回 401 表示仓库可达并发出了认证挑战。',
      'docker pull docker.io/library/hello-world:latest','https://docs.docker.com/reference/cli/docker/image/pull/'],
    'docker.m.daocloud.io': ['daocloud','用镜像前缀临时拉取，无需修改 Docker 全局配置。长期使用见项目说明。',
      'docker pull m.daocloud.io/docker.io/library/hello-world:latest','https://github.com/DaoCloud/public-image-mirror'],
    'mirrors.tuna.tsinghua.edu.cn': ['tuna','这是 Ubuntu 仓库地址。先按 Ubuntu 版本和架构选择 APT 配置模板，再更新软件索引。',
      'https://mirrors.tuna.tsinghua.edu.cn/ubuntu/','https://mirrors.tuna.tsinghua.edu.cn/help/ubuntu/'],
    'mirrors.aliyun.com': ['alibabacloud','这是 Ubuntu 仓库地址。请按发行版代号和架构配置 APT，然后更新软件索引。',
      'https://mirrors.aliyun.com/ubuntu/','https://developer.aliyun.com/mirror/ubuntu'],
    'mirrors.ustc.edu.cn': ['ustc','这是 Ubuntu 仓库地址。请先查看与你的系统版本和架构对应的 APT 配置模板。',
      'https://mirrors.ustc.edu.cn/ubuntu/','https://mirrors.ustc.edu.cn/help/ubuntu.html'],
    'pypi.org': ['pypi','在虚拟环境中运行下方命令，本次安装使用 PyPI 官方源。',
      'python -m pip install --index-url https://pypi.org/simple requests','https://pip.pypa.io/en/stable/cli/pip_install/'],
    'pypi.tuna.tsinghua.edu.cn': ['tuna','在虚拟环境中运行下方命令，本次安装使用清华 PyPI 镜像。',
      'python -m pip install --index-url https://pypi.tuna.tsinghua.edu.cn/simple requests','https://mirrors.tuna.tsinghua.edu.cn/help/pypi/'],
    'registry.npmjs.org': ['npm','用 npm 查询公开包版本。--registry 只对本次命令生效。',
      'npm view npm version --registry=https://registry.npmjs.org','https://docs.npmjs.com/cli/npm-view/'],
    'registry.npmmirror.com': ['npmmirror','用 npm 查询镜像中的公开包版本，保持本机默认源配置。',
      'npm view npm version --registry=https://registry.npmmirror.com','https://npmmirror.com/'],
    'raw.githubusercontent.com': ['github','在公开仓库的文件页面点击 Raw，即可取得纯文本或原始文件地址。',
      null,'https://docs.github.com/en/repositories/working-with-files/using-files/viewing-a-file'],
    'ghfast.top': [null,'第三方代理只用于公开文件。将公开 GitHub 文件 URL 粘贴到服务首页，按页面说明生成链接。',
      null,'https://ghfast.top/']
  };
  const eolBrands = {ubuntu:'ubuntu',debian:'debian','rocky-linux':'rockylinux','windows-server':'windows11',mysql:'mysql',nginx:'nginx',python:'python',nodejs:'nodejs'};
  const localBrands = {'deepseek-r1':'deepseek',qwen3:'qwen','llama3.1':'meta'};
  const cloudBrands = {'Cloudflare Workers':'cloudflare','Vercel Hobby':'vercel','GitHub Pages':'github','Oracle Cloud':'oracle','阿里云国际站':'alibabacloud','腾讯云国际站':'tencentcloud'};
  const firstView = root.dataset.firstView;
  let active = firstView;
  let currency = 'CNY';
  try { if (localStorage.getItem('dosbat-radar-currency') === 'USD') currency = 'USD'; } catch {}
  const currencyControls = $('#radar-currency-controls');
  const currencyInput = $('input[name=radar-currency][value=' + currency + ']');
  if (currencyInput) currencyInput.checked = true;

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function brandIcon(key, lazy = false) {
    const icon = el('img',null,'radar-brand-icon' + (monochrome.has(key) ? ' mono-brand' : ''));
    icon.alt = '';
    icon.width = 18;
    icon.height = 18;
    if (lazy) icon.loading = 'lazy';
    icon.src = new URL('brands/' + key + '.' + (bitmapBrands[key] || 'svg'),data);
    return icon;
  }
  function brandLabel(name, key, fallback) {
    const label = el('span',null,'radar-brand-label');
    if (key) label.append(brandIcon(key));
    else if (fallback) {
      const mark=el('span',fallback,'radar-brand-fallback');
      mark.setAttribute('aria-hidden','true');
      label.append(mark);
    }
    label.append(name);
    return label;
  }
  function brandedAnchor(url,name,key,fallback) {
    const link=anchor(url,null);
    link.append(brandLabel(name,key,fallback));
    return link;
  }
  function anchor(href, text, cls) {
    const node = el('a', text, cls);
    const url = new URL(href);
    if (url.protocol !== 'https:') throw Error('Invalid external URL');
    node.href = url.href;
    node.rel = 'noopener noreferrer';
    node.target = '_blank';
    return node;
  }
  function when(value) { return value && !Number.isNaN(Date.parse(value)) ? date.format(new Date(value)) : '暂无'; }
  function money(value, unit, digits = 2) {
    return value == null || !Number.isFinite(value) ? '—' : new Intl.NumberFormat('zh-CN', {
      style:'currency', currency:unit, maximumFractionDigits:digits
    }).format(value);
  }
  function count(value) { return Number(value || 0).toLocaleString('zh-CN'); }
  function note(text, url, title) {
    const node = el('p', text, 'radar-note');
    if (url) node.append(' ',anchor(url,title));
    return node;
  }
  function skeleton(target, size) {
    const grid = el('div', null, 'radar-grid');
    for (let index = 0; index < size; index++) grid.append(el('div', null, 'radar-skeleton'));
    grid.setAttribute('aria-hidden','true');
    target.setAttribute('aria-busy','true');
    target.replaceChildren(grid);
  }
  function message(target, text, retry) {
    const line = el('p', text, 'radar-message');
    line.setAttribute('role','status');
    if (retry) {
      const button = el('button','重试','radar-action');
      button.type = 'button';
      button.addEventListener('click',retry);
      line.append(button);
    }
    target.replaceChildren(line);
  }
  async function json(url) {
    const response = await fetch(url,{ signal:AbortSignal.timeout(15000), credentials:'omit' });
    if (!response.ok) throw Error('HTTP ' + response.status);
    return response.json();
  }

  const services = [
    ['OpenAI','https://status.openai.com','openai'],['Claude','https://status.anthropic.com','claude'],
    ['GitHub','https://www.githubstatus.com','github'],['Cloudflare','https://www.cloudflarestatus.com','cloudflare']
  ];
  function status(rows = []) {
    const statusGrid = $('#radar-status');
    const statusMessage = $('#radar-status-message');
    const core = ['GitHub','Cloudflare','OpenAI','Claude'];
    statusGrid.replaceChildren(...core.map(name=>services.find(service=>service[0]===name)).map(([name,url,logo]) => {
      const item = rows.find(row => row.name === name);
      const level = Object.hasOwn(labels,item?.indicator) ? item.indicator : 'unknown';
      const node = anchor(url,null,'radar-status-card');
      node.dataset.level = level;
      node.append(el('span',null,'radar-dot ' + level),brandLabel(name,logo,name.slice(0,1)),el('small',labels[level]));
      if (item?.description) node.title = item.description;
      return node;
    }));
    statusGrid.removeAttribute('aria-busy');
    statusMessage.hidden = rows.some(item => item.indicator !== 'unknown');
    statusMessage.textContent = '状态快照暂不可用，可查看各服务的官方状态页。';
  }
  function table(columns, rows, label, numeric = []) {
    const wrap = el('div',null,'radar-table-wrap');
    wrap.tabIndex = 0;
    wrap.setAttribute('role','region');
    wrap.setAttribute('aria-label',label);
    const tbl = el('table',null,'radar-table');
    const head = tbl.createTHead().insertRow();
    columns.forEach((column,index) => {
      const cell = el('th',column);
      cell.scope = 'col';
      if (numeric.includes(index)) cell.className = 'radar-number';
      head.append(cell);
    });
    const body = tbl.createTBody();
    rows.forEach(row => {
      const tr = body.insertRow();
      row.forEach((value,index) => {
        const cell = tr.insertCell();
        if (numeric.includes(index)) cell.className = 'radar-number';
        if (value instanceof Node) cell.append(value);
        else cell.textContent = value;
      });
    });
    wrap.append(tbl);
    return wrap;
  }
  function pagedTable(columns, records, row, label, numeric = []) {
    const pageSize=15;
    const pages=Math.ceil(records.length/pageSize);
    const container=el('div');
    const result=el('div');
    let page=0;
    const navigation=el('div',null,'radar-subnet-pagination');
    const prev=el('button','上一页','radar-action');
    const next=el('button','下一页','radar-action');
    const range=el('span');
    range.setAttribute('role','status');
    for (const button of [prev,next]) button.type='button';
    function show() {
      const start=page*pageSize;
      result.replaceChildren(table(columns,records.slice(start,start+pageSize).map((item,index)=>row(item,start+index)),label,numeric));
      range.textContent=(page+1)+' / '+pages+' 页 · '+records.length+' 条';
      prev.disabled=page===0;
      next.disabled=page+1>=pages;
    }
    prev.addEventListener('click',()=>{page--;show();if(prev.disabled)next.focus();});
    next.addEventListener('click',()=>{page++;show();if(next.disabled)prev.focus();});
    navigation.append(prev,range,next);
    container.append(result);
    if(pages>1) container.append(navigation);
    show();
    return container;
  }
  function rowDetails(label,content) {
    const item=el('details',null,'radar-row-details');
    item.append(el('summary',label),content);
    return item;
  }
  function options(select, values, title, label = value => value) {
    const previous = select.value;
    select.replaceChildren(new Option(title,''), ...values.map(value => new Option(label(value),value)));
    if (values.includes(previous)) select.value = previous;
  }
  async function copyClone(button, repo) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
    try {
      await navigator.clipboard.writeText('git clone https://github.com/' + repo + '.git');
      $('#radar-announcement').textContent = '已复制 ' + repo + ' 的克隆命令';
      button.textContent = '已复制';
    } catch {
      $('#radar-announcement').textContent = '复制失败，可从 GitHub 项目页复制';
      button.textContent = '复制失败';
    }
    clearTimeout(button.feedbackTimer);
    button.feedbackTimer = setTimeout(() => { button.textContent = '复制克隆命令'; },1800);
  }

  const rankTranslationOptions = {sourceLanguage:'en',targetLanguage:'zh'};
  const rankTranslationStorage = 'dosbat-radar-rank-zh-v1';
  const rankDescriptions = new Map();
  let rankTranslationSnapshot;
  let rankBrowserTranslator;
  let rankTranslationSupport;
  let rankTranslationStarting;
  try {
    const entries = JSON.parse(sessionStorage.getItem(rankTranslationStorage) || '[]');
    if (Array.isArray(entries)) entries.filter(pair=>Array.isArray(pair) && typeof pair[0]==='string' && typeof pair[1]==='string')
      .slice(-100).forEach(([source,zh])=>rankDescriptions.set(source,zh));
  } catch {}

  function originalDescription(source) {
    return (source || '').replace(/\s+/g,' ').trim();
  }
  function translatedDescription(item,translations) {
    const source = originalDescription(item.description);
    return translations?.[item.name.toLowerCase()]?.[source] || rankDescriptions.get(source);
  }
  function showDescription(target,original,translation) {
    const text = el('p',translation || original);
    if (translation) text.lang='zh-CN';
    target.replaceChildren(text);
    if (!translation) {
      // Keep existing Chinese text and descriptions in scripts other than Latin unchanged.
      if (/\p{Script=Latin}/u.test(original) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/u.test(original)) {
        target.dataset.rankOriginal=original;
      }
      return;
    }
    delete target.dataset.rankOriginal;
    const details = el('details',null,'radar-rank-original');
    const summary = el('summary','查看原文');
    const source = el('p',original);
    source.lang='en';
    details.append(summary,source);
    target.append(details);
  }
  const rankTranslationInFlight = new Map();
  function translateRankDescription(target) {
    const source = target.dataset.rankOriginal;
    if (!rankTranslationInFlight.has(source)) {
      const promise = (async()=>{
        const cached=rankDescriptions.get(source);
        if (cached) return cached;
        try {
          const translation=(await rankBrowserTranslator.translate(source,{signal:AbortSignal.timeout(15000)})).trim();
          if (!translation || !/\p{Script=Han}/u.test(translation)) return '';
          rankDescriptions.set(source,translation);
          while (rankDescriptions.size>100) rankDescriptions.delete(rankDescriptions.keys().next().value);
          try { sessionStorage.setItem(rankTranslationStorage,JSON.stringify([...rankDescriptions])); } catch {}
          return translation;
        } catch { return ''; }
      })().finally(()=>rankTranslationInFlight.delete(source));
      rankTranslationInFlight.set(source,promise);
    }
    return rankTranslationInFlight.get(source).then(translation=>{
      if (translation && target.isConnected) showDescription(target,source,translation);
    });
  }
  function translateVisibleRank() {
    const output = $('[data-output=rank]');
    const waiting = [...output.querySelectorAll('[data-rank-original]')];
    const tools = $('#radar-rank-translation');
    const button = $('#radar-rank-translate');
    const status = $('#radar-rank-translation-status');
    tools.hidden=true;
    if (!waiting.length) return;
    if (rankBrowserTranslator) {
      Promise.all(waiting.map(translateRankDescription));
      return;
    }
    if (!window.Translator?.availability || !window.Translator?.create) return;
    rankTranslationSupport ||= Promise.resolve().then(()=>window.Translator.availability(rankTranslationOptions)).catch(()=>'unavailable');
    rankTranslationSupport.then(state=>{
      if (state==='unavailable' || active!=='rank' || !output.querySelector('[data-rank-original]')) return;
      if (rankBrowserTranslator) { translateVisibleRank(); return; }
      tools.hidden=false;
      button.disabled=Boolean(rankTranslationStarting);
      if (state==='available' && !rankTranslationStarting) startRankTranslation();
      else if (!rankTranslationStarting && !status.textContent) status.textContent='为暂无中文简介的项目启用浏览器本地翻译。';
    });
  }

  function startRankTranslation() {
    if (rankTranslationStarting || rankBrowserTranslator) return;
    const button = $('#radar-rank-translate');
    const status = $('#radar-rank-translation-status');
    button.disabled=true;
    status.textContent='正在准备翻译组件…';
    rankTranslationStarting=(async()=>{
      try {
        rankBrowserTranslator=await window.Translator.create({
          ...rankTranslationOptions,
          signal:AbortSignal.timeout(120000),
          monitor(monitor) {
            monitor.addEventListener('downloadprogress',event=>{
              status.textContent='正在准备翻译组件 '+Math.round(event.loaded*100)+'%';
            });
          }
        });
        status.textContent='';
        translateVisibleRank();
      } catch {
        status.textContent='暂时无法启用本地翻译，未翻译的简介仍显示原文。';
      } finally {
        rankTranslationStarting=null;
        button.disabled=false;
      }
    })();
  }
  $('#radar-rank-translate')?.addEventListener('click',startRankTranslation);
  function rank(target, payload) {
    const current = payload.period;
    const language = $('#radar-language');
    options(language,[...new Set(payload.items.map(item => item.language).filter(Boolean))].sort(),'全部语言');
    const query = $('#radar-rank-query').value.trim().toLowerCase();
    const translations = payload.translations;
    const rows = payload.items.filter(item => (!language.value || item.language === language.value) &&
      [item.name,item.description,translatedDescription(item,translations)].join(' ').toLowerCase().includes(query));
    $('#radar-rank-translation').hidden=true;
    const searchLabel = current==='forks' ? '按 Fork 数排序' : current==='active'
      ? '超过 1,000 Star 且近 7 天有推送，按候选项目的最近推送排序'
      : payload.days ? '近 '+payload.days+' 天新建项目，按总 Star 排序' : '按总 Star 排序';
    const trending = payload.source.startsWith('trending');
    const method = trending ? 'GitHub Trending'+(payload.source==='trending-partial'?' · 部分结果':'') : 'GitHub Search · '+searchLabel;
    const source = trending ? 'https://github.com/trending?since='+current
      : 'https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories';
    target.replaceChildren(note('数据来源 · '+method+(payload.partial?'（部分搜索结果）':''),source,trending?'查看 GitHub Trending':'GitHub 检索说明'));
    if (!rows.length) { target.append(el('p','没有符合当前条件的项目。','radar-message')); return; }
    const grid = el('div',null,'radar-grid');
    rows.forEach(item => {
      const card = el('article',null,'radar-card');
      const h = el('h2');
      h.append(brandedAnchor(item.url,item.name,'github'));
      card.append(h);
      if (item.description) {
        const description = el('div');
        showDescription(description,originalDescription(item.description),translatedDescription(item,translations));
        card.append(description);
      }
      const meta = el('div',null,'radar-meta');
      const summary = item.periodStars == null ? '' : ' · +'+count(item.periodStars);
      const copy = el('button','复制克隆命令','radar-action');
      copy.type = 'button';
      copy.setAttribute('aria-label','复制 ' + item.name + ' 的克隆命令');
      copy.addEventListener('click',() => copyClone(copy,item.name));
      meta.append(el('span',[item.language,count(item.stars)+' Star'+summary,
        current==='forks' && item.forks!=null ? count(item.forks)+' Fork' : '',
        current==='active' && item.pushedAt ? '推送于 '+when(item.pushedAt) : '',
        item.license && item.license!=='NOASSERTION' ? item.license : ''].filter(Boolean).join(' · ')),copy);
      card.append(meta);
      grid.append(card);
    });
    target.append(grid);
    translateVisibleRank();
  }
  function regionFlag(market, lazy = false) {
    const icon = el('img',null,'radar-flag');
    icon.src = new URL('flags/' + market.toLowerCase() + '.svg',data);
    icon.alt = '';
    icon.width = 20;
    icon.height = 15;
    if (lazy) icon.loading = 'lazy';
    icon.addEventListener('error',() => icon.remove(),{ once:true });
    return icon;
  }
  function noQuoteMarkets(markets) {
    const details = el('details',null,'radar-coverage');
    details.append(el('summary','暂无报价的地区 · ' + markets.length));
    const input = el('input');
    input.type = 'search';
    input.placeholder = '搜索地区或代码';
    input.setAttribute('aria-label','搜索暂无报价的 App Store 地区');
    const list = el('ul');
    const names = markets.map(code => [code,regions.of(code.toUpperCase())]);
    const show = () => {
      const query=input.value.trim().toLowerCase();
      list.replaceChildren(...names.filter(([code,name]) => (name + ' ' + code).toLowerCase().includes(query)).map(([code,name]) => {
        const entry=el('li',null,'radar-region');
        entry.append(regionFlag(code,true),el('span',name),el('code',code.toUpperCase()));
        return entry;
      }));
      if (!list.childElementCount) list.append(el('li','没有匹配的地区'));
    };
    details.addEventListener('toggle',() => { if (details.open) show(); });
    input.addEventListener('input',show);
    details.append(input,list);
    return details;
  }
  function prices(target, payload) {
    const app = $('input[name=radar-app]:checked').value;
    const rows = payload.items.filter(item => item.app === app);
    const allMarkets = Object.keys(payload.storefronts || {});
    const priced = new Set(rows.map(item => item.market));
    const unpriced = allMarkets.filter(market => !priced.has(market));
    target.replaceChildren(note('Apple App Store 月付 · 采集 ' + when(payload.at) + ' · 汇率 ' + when(payload.fxAt),
      'https://open.er-api.com/v6/latest/USD','查看汇率'));
    if (allMarkets.length) target.append(note('App Store 覆盖 ' + allMarkets.length + ' 个地区 · ' + rows.length + ' 个地区有报价'));
    if (!rows.length) target.append(el('p','这款订阅暂无可验证的月付价格。','radar-message'));
    else target.append(pagedTable(['排名','地区','折合 ' + currency,'对比美区'],rows,(item,index) => {
      const market = item.market.toUpperCase();
      const region = el('span');
      const link = anchor(item.url,null,'radar-region');
      if (/^[A-Z]{2}$/.test(market)) link.append(regionFlag(market));
      link.append(regions.of(market));
      region.append(link);
      const detail=el('span','当地原价 '+money(item.local,item.currency)+(item.checkedAt !== payload.at ? ' · 旧记录 '+when(item.checkedAt) : ''));
      region.append(rowDetails('原价与记录',detail));
      const d = item.delta;
      const label = item.market === 'us' ? '基准' : d == null ? '—' : (d > 0 ? '+' : '') + d + '%';
      return [index + 1,region,money(currency === 'CNY' ? item.cny : item.usd,currency),
        el('span',label,'radar-delta' + (d < 0 ? ' saving' : d > 0 ? ' higher' : ''))];
    },'订阅比价表',[0,2,3]));
    if (unpriced.length) target.append(noQuoteMarkets(unpriced));
  }
  function models(target,payload) {
    const provider = $('#radar-provider');
    const labelFor = id => Object.hasOwn(providers,id) ? providers[id][0] : id;
    const logoFor = id => Object.hasOwn(providers,id) ? providers[id][1] : null;
    const ids = [...new Set(payload.items.map(item => item.provider))].sort((a,b) => labelFor(a).localeCompare(labelFor(b)));
    options(provider,ids,'全部厂商',labelFor);
    const selectedLogo = $('#radar-provider-logo');
    const selection = logoFor(provider.value);
    selectedLogo.hidden = !selection;
    selectedLogo.replaceChildren(...(selection ? [brandIcon(selection)] : []));
    const query = $('#radar-model-query').value.trim().toLowerCase();
    const sort = $('#radar-sort').value;
    const pricing=$('input[name=radar-model-price]:checked').value;
    const rows = payload.items.filter(item => (!provider.value || item.provider === provider.value) &&
      (!pricing || (pricing==='free')===(item.input===0 && item.output===0)) &&
      (item.name + ' ' + item.id).toLowerCase().includes(query)).sort((a,b) => a[sort] - b[sort] || a.id.localeCompare(b.id));
    const rate = currency === 'CNY' ? payload.usdToCny : 1;
    target.replaceChildren(note('OpenRouter · ' + when(payload.at) + ' · 每百万 Token'
       + (currency === 'CNY' ? (rate ? ' · 汇率 ' + when(payload.fxAt) : ' · 暂无汇率，可切换美元查看') : ''),
       'https://openrouter.ai/models','查看模型原价'));
    if (!rows.length) { target.append(el('p','暂无符合条件的模型价格。','radar-message')); return; }
    target.append(pagedTable(['模型','输入价','输出价','能力'],rows,item => {
      const model = el('span',null,'radar-model-label');
      const logo = logoFor(item.provider);
      if (logo) model.append(brandIcon(logo,true));
      const label = el('span');
      label.append(el('strong',item.name),rowDetails('参数详情',el('span',item.id+' · 上下文 '+(item.context ? count(item.context) : '—'))));
      model.append(label);
      return [model,money(rate ? item.input * rate : null,currency,6),
        money(rate ? item.output * rate : null,currency,6),item.vision ? '视觉' : item.multimodal ? '多模态' : '文本'];
    },'模型 API 价格表',[1,2]));
  }
  function ops(target,payload) {
    const wrapper = el('div',null,'radar-ops');
    const kev = el('section',null,'radar-column');
    const versions = el('section',null,'radar-column');
    const snapshot=payload.brief || {};
    const feeds=snapshot.feeds || {};
    const latest=new Map(payload.kev.map(item=>[item.id,item]));
    for (const item of feeds.kev?.data || []) latest.set(item.id,{...latest.get(item.id),...item});
    const kevRows=[...latest.values()].sort((a,b)=>b.added.localeCompare(a.added));
    kev.append(el('h2','CISA 已知在野利用漏洞'),note(
      (feeds.kev?.stale || !feeds.kev && payload.kevStale ? '上次可用记录 · ' : '更新 · ') + when(feeds.kev?.at || payload.kevAt),
      'https://www.cisa.gov/known-exploited-vulnerabilities-catalog','查看官方目录'));
    const renderKev=rows=>table(['CVE','产品','收录日期','修复截止日期'],rows.map(item=>{
      const product=el('span',item.vendor+' '+item.product);
      if(item.name) product.append(el('small',item.name,'radar-id'));
      return [item.url ? anchor(item.url,item.id) : item.id,product,item.added,item.due || '—'];
    }),'CISA 已知在野利用漏洞');
    kev.append(kevRows.length ? renderKev(kevRows.slice(0,5)) : note('暂无可用的 KEV 快照。'));
    if(kevRows.length>5) kev.append(rowDetails('查看其余 '+(kevRows.length-5)+' 条记录',renderKev(kevRows.slice(5))));
    versions.append(el('h2','常用软件版本与 EOL'),note('软件发布快照 · '+when(payload.at)));
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
    const eolRows=(snapshot.eol?.items || []).flatMap(item=>{
      const release=item.releases.find(row=>row.released<=today && !row.ended);
      if(!release) return [];
      const days=(Date.parse(release.eol)-Date.parse(today))/86400000;
      return [[item.name,release.label || release.version,release.eol
        ? release.eol+(days>=0&&days<=180?' · 剩余 '+days+' 天':'') : '暂无日期']];
    });
    if(eolRows.length) versions.append(table(['软件','维护中的版本','停止维护'],eolRows,'运维生命周期提醒'));
    const kernel=feeds.kernel?.data || [];
    const labels={mainline:'主线',stable:'稳定版',longterm:'LTS'};
    if(kernel.length) versions.append(note(kernel.map(item=>labels[item.kind]+' '+item.version+'（'+when(item.date)+'）').join(' · '),
      'https://www.kernel.org/releases.html','Kernel.org'));
    versions.append(internal('tools/lifecycle/?view=eol','完整 EOL 倒计时'));
    if (payload.missing?.length) versions.append(note('部分工具未更新 · ' + payload.missing.join('、')));
    const releases = el('ul');
    payload.versions.forEach(item => {
      const node = el('li');
      const release = anchor(item.url,null);
      release.append(brandLabel(item.name + ' · ' + item.version,productLogos[item.repo]));
      node.append(release,el('p',
        (item.kind === 'tag' ? 'Tag 提交日期 ' : '发布日期 ') + when(item.at) +
        (item.checkedAt !== payload.at ? ' · 旧记录' : ''),'radar-date'));
      releases.append(node);
    });
    versions.append(payload.versions.length ? releases : note('暂无可用的软件版本。'));
    wrapper.append(kev,versions);
    target.replaceChildren(links(),wrapper);
  }

  function internal(path,label) {
    const link = el('a',label);
    link.href = new URL(path,siteBase);
    return link;
  }
  function links() {
    const node = el('div',null,'radar-context-links');
    node.append(internal('manuals/docker/','Docker 手册'),internal('manuals/linux/','Linux 手册'),internal('manuals/','全部手册'));
    return node;
  }
  function feedCard(title,items,source,filters = []) {
    const section = el('section',null,'radar-column radar-feed-card');
    section.append(el('h2',title,'radar-feed-heading'));
    const content = el('div',null,'radar-feed-content');
    function show(entries) {
      if (!entries?.length) {
        content.replaceChildren(note(entries ? '暂时没有符合筛选条件的更新。' : '这个来源暂不可用，请稍后刷新。'));
        return;
      }
      const list=el('ul',null,'radar-feed-items');
      for (const item of entries.slice(0,10)) {
        const row=el('li');
        const link=anchor(item.url,item.title,'radar-feed-title');
        const meta=el('div',null,'radar-feed-meta');
        if (item.source) meta.append(el('span',item.source,'radar-feed-source'));
        const time=el('time',when(item.date.slice(0,10)));
        time.dateTime=item.date;
        meta.append(time);
        row.append(link,meta);
        list.append(row);
      }
      content.replaceChildren(list);
    }
    if (filters.length) {
      const toolbar=el('div',null,'radar-feed-filters');
      toolbar.setAttribute('role','group');
      toolbar.setAttribute('aria-label','筛选工程动态来源');
      content.setAttribute('aria-live','polite');
      for (const [index,filter] of [{name:'全部',items}, ...filters].entries()) {
        const button=el('button',filter.name,'radar-action');
        button.type='button';
        button.setAttribute('aria-pressed',String(index===0));
        button.addEventListener('click',()=>{
          for (const option of toolbar.children) option.setAttribute('aria-pressed',String(option===button));
          show(filter.items);
        });
        toolbar.append(button);
      }
      section.append(toolbar);
    }
    show(items);
    section.append(content);
    if (source) section.append(anchor(source,'查看来源','radar-feed-footer'));
    return section;
  }
  const lifecycleFeeds = [
    ['Linux 内核版本','kernel'],
    ['Ubuntu 安全公告','ubuntu'],
    ['Kubernetes 安全公告','kubernetes']
  ];
  const marketCoins = new Set(['btc','eth','sol','bnb','xrp','doge','ada','trx','gram','sui','usdt','usdc','paxg']);
  const marketMarks = { gold:'Au',silver:'Ag',nasdaq:'IXIC',sp500:'S&P',sse:'上证',wti:'WTI',sentiment:'F&G' };
  function marketAsset(key,label) {
    const asset=el('span',null,'radar-market-asset');
    const code=key.toLowerCase()==='ton' ? 'gram' : key.toLowerCase();
    if(marketCoins.has(code)) {
      const icon=el('img',null,'radar-market-logo');
      icon.src=new URL('market-icons/'+code+'.png',data);
      icon.alt='';
      icon.width=20;
      icon.height=20;
      icon.addEventListener('error',()=>icon.remove(),{once:true});
      asset.append(icon);
    } else if(key==='fx') {
      const flags=el('span',null,'radar-market-flags');
      flags.append(regionFlag('US'),regionFlag('CN'));
      asset.append(flags);
    } else if(Object.hasOwn(marketMarks,key)){
      const mark=el('span',marketMarks[key],'radar-market-mark');
      mark.dataset.market=key;
      mark.setAttribute('aria-hidden','true');
      asset.append(mark);
    }
    asset.append(code==='gram' ? 'GRAM（原 TON）' : label);
    return asset;
  }
  function market(feeds) {
    const target=$('#radar-market');
    const tokens = feeds.crypto?.data || [];
    const gold=feeds.xau?.data;
    const silver=feeds.xag?.data;
    const fx=feeds.usd?.data;
    const prior = feed=>feed?.stale ? ' · 上次可用' : '';
    const change=value=>Number.isFinite(value) ? (value>0?'+':'')+value.toFixed(2)+'%' : '';
    const stamp=(row,feed)=>{
      const at=row?.date || feed?.at;
      return when(at)+(at?.includes('T')&&Number.isFinite(Date.parse(at))?' '+hour.format(new Date(at)):'')+prior(feed);
    };
    const cards=['BTC','ETH','SOL'].map(symbol=>{
      const row=tokens.find(item=>item.symbol===symbol);
      return [symbol,symbol,row?.usd!=null ? money(row.usd,'USD') : row?.usdt!=null ? row.usdt+' USDT' : '暂无',
        (row ? [change(row.change),row.source,stamp(row,feeds.crypto)].filter(Boolean).join(' · ') : '24 小时变化')];
    });
    cards.push(
      ['gold','国际黄金',gold ? money(gold.usd,'USD')+' / 盎司' : '暂无',gold ? money(gold.cny/31.1035,'CNY')+' / 克 · 日更 '+stamp(gold,feeds.xau) : '日更参考价'],
      ['fx','USD/CNY',fx ? fx.cny.toFixed(4) : '暂无',fx ? '日更参考汇率 · '+stamp(fx,feeds.usd) : '日更参考汇率']
    );
    const strip=el('div',null,'radar-market-strip');
    strip.tabIndex=0;
    strip.setAttribute('role','region');
    strip.setAttribute('aria-label','核心行情，可横向滚动');
    cards.forEach(([key,name,value,meta])=>{
      const item=el('article',null,'radar-market-card');
      const heading=el('h3');
      heading.append(marketAsset(key,name));
      item.append(heading,el('strong',value),el('small',meta));
      strip.append(item);
    });
    const details=el('details',null,'radar-column radar-market-details');
    details.append(el('summary','加密行情速览与全球市场'));
    const rows=tokens.map(item=>[marketAsset(item.symbol,item.symbol),item.usd!=null ? money(item.usd,'USD',5) : item.usdt!=null ? item.usdt+' USDT' : '—',
      item.cny!=null ? money(item.cny,'CNY',5) : item.usd!=null&&fx ? '约 '+money(item.usd*fx.cny,'CNY',5) : '—',
      change(item.change) || '—',item.source,stamp(item,feeds.crypto)]);
    if(rows.length) details.append(table(['币种','报价','折合人民币','24 小时变化','来源','报价时间'],rows,'加密行情'));
    else details.append(note('币种报价暂不可用。'));
    const indexes=[['纳斯达克综合指数','nasdaq'],['标普 500','sp500'],['WTI 原油期货','wti'],['上证指数','sse']].map(([name,key])=>{
      const row=feeds[key]?.data;
      return [marketAsset(key,name),row?.price!=null ? count(row.price) : '—',change(row?.change)||'—',row?.source || 'Yahoo Finance',stamp(row,feeds[key])];
    });
    indexes.push([marketAsset('silver','国际白银'),silver ? money(silver.usd,'USD')+' / 盎司 · '+money(silver.cny/31.1035,'CNY')+' / 克' : '—','—','Currency API',stamp(silver,feeds.xag)]);
    const fng=feeds.sentiment?.data;
    indexes.push([marketAsset('sentiment','加密恐慌与贪婪指数'),fng ? fng.score+' / 100':'—','—',
      anchor('https://alternative.me/crypto/fear-and-greed-index/','Alternative.me'),stamp(fng,feeds.sentiment)]);
    details.append(table(['指标','最新值','涨跌幅','来源','数据日期'],indexes,'全球市场'));
    target.replaceChildren(strip,note('行情来自定时快照。指数与期货可能延迟，休市时显示最近交易价。'),details);
  }
  function briefing(target,snapshot) {
    const feeds=snapshot.feeds || {};
    const payload=feeds.briefing?.data || {};
    market(feeds);
    const serviceFeed=feeds.status;
    const serviceTime=Date.parse(serviceFeed?.at);
    const statusFresh=Number.isFinite(serviceTime) && Date.now()-serviceTime<90*60000;
    status(statusFresh ? serviceFeed.data : []);
    $('#radar-status-time').textContent=statusFresh
      ? '采集于 '+date.format(serviceTime)+' '+hour.format(serviceTime)+(serviceFeed.stale?' · 上次可用':'')
      : '暂无近期状态快照';
    const toolbar = el('div',null,'radar-brief-toolbar');
    const title = el('h2','大家都在看');
    const refresh = el('button','刷新榜单','radar-action radar-brief-refresh');
    refresh.type = 'button';
    refresh.addEventListener('click',()=>render(true));
    toolbar.append(title,refresh);
    const wrapper = el('div',null,'radar-brief-grid');
    function repoStars(total,today) {
      const stats=el('small',null,'radar-hot-meta radar-repo-stars');
      if(total!=null) stats.append(el('span',(typeof total==='number'?count(total):total)+' Star'));
      if(today!=null) stats.append(el('span','今日 +'+count(today),'radar-repo-gain'));
      return stats.childElementCount ? stats : null;
    }
    const sections = [
      ['GitHub 今日趋势','github',payload.github,
        item=>[item.name,item.url,repoStars(item.stars,item.periodStars)],
        'https://github.com/trending?since=daily',payload.githubSource==='search'?'趋势源暂不可用，显示近期 AI 新项目。':'',true],
      ['Gitee 今日热榜',null,snapshot.gitee?.items,item=>[item.name,item.url,repoStars(item.stars)],
        snapshot.gitee?.url || 'https://gitee.com/explore',snapshot.gitee?.date ? '官方榜单快照 · '+when(snapshot.gitee.date) : '',true],
      ['Hacker News 热帖','hackernews',payload.hn,item=>[item.title,item.url,count(item.score)+' 分 · '+count(item.comments)+' 条评论']],
      ['V2EX 热门',null,payload.v2ex,item=>[item.title,item.url,(item.latest?'最新 · ':'')+count(item.comments)+' 条回复'],'https://www.v2ex.com/?tab=hot'],
      ['Hugging Face 每日论文',null,payload.papers,item=>[item.title,item.url,count(item.upvotes)+' 赞'],'https://huggingface.co/papers']
    ];
    for(const [title,logo,items,describe,source,caption,repo] of sections) {
      const section=el('section',null,repo?'radar-column radar-repo-rank':'radar-column');
      const heading=el('h2');
      if (repo) {
        const flame=el('span',null,'radar-repo-flame');
        flame.setAttribute('aria-hidden','true');
        heading.append(flame,title);
      } else heading.append(brandLabel(title,logo,title.slice(0,1)));
      section.append(heading);
      if(caption) section.append(note(caption));
      if (!items?.length && source) section.append(anchor(source,'查看官方榜单'));
      else if (!items?.length) section.append(note('该来源暂时没有可用数据。'));
      else {
        const list=el('ol',null,'radar-hot-list');
        for(const [index,item] of items.slice(0,10).entries()){
          const [name,url,meta]=describe(item);
          const li=el('li');
          const marker=el('span',null,'radar-hot-dot');
          marker.setAttribute('aria-hidden','true');
          const link=anchor(url,name,'radar-hot-title');
          link.title=name;
          li.append(marker,link);
          if (meta) li.append(meta instanceof Node ? meta : el('small',meta,'radar-hot-meta'));
          if (index<3) li.append(el('span',repo?'热':'TOP '+(index+1),'radar-hot-badge'));
          list.append(li);
        }
        section.append(list);
        if (source) section.append(anchor(source,'查看完整榜单'));
      }
      wrapper.append(section);
    }
    const feedGrid=el('div',null,'radar-feed-grid');
    const official=feedCard('官方工程动态',payload.engineering?.items,null,payload.engineering?.sources);
    if (payload.engineering?.missing?.length) {
      official.append(note('以下来源暂未更新 · '+payload.engineering.missing.join('、')));
    }
    const lifecycle=feeds.lifecycle?.data || {};
    const cutoff=Date.now()-14*86400000;
    const recent=lifecycleFeeds.flatMap(([source,key])=>(lifecycle[key] ?? [])
      .filter(item=>Date.parse(item.date)>=cutoff)
      .map(item=>({...item,source})))
      .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,10);
    const updates=feedCard('运维快讯',recent);
    updates.append(internal('tools/lifecycle/?view=ops','查看版本与安全快照'));
    feedGrid.append(updates,official);
    target.replaceChildren(toolbar,wrapper,feedGrid);
  }
  const releasePolicies = {
    ubuntu:'https://ubuntu.com/about/release-cycle', debian:'https://www.debian.org/releases/',
    'rocky-linux':'https://docs.rockylinux.org/releases/',
    'windows-server':'https://learn.microsoft.com/en-us/windows/release-health/windows-server-release-info',
    mysql:'https://www.mysql.com/support/', nginx:'https://nginx.org/en/download.html',
    python:'https://devguide.python.org/versions/', nodejs:'https://nodejs.org/en/about/previous-releases'
  };
  function eol(target,payload) {
    const prior = target.querySelector('select')?.value || '';
    const filter = el('select');
    filter.setAttribute('aria-label','筛选系统或软件');
    const tracked = payload.items.filter(item=>!item.rolling);
    options(filter,tracked.map(item=>item.name),'全部系统与软件');
    filter.value=prior;
    const controls=el('label','系统或软件');
    controls.append(filter);
    const bar=el('div',null,'radar-panel-tools');
    bar.append(controls);
    target.replaceChildren(bar,links(),note('倒计时以北京时间日历日计算，日期请结合维护计划与厂商公告核对。'));
    const result=el('div');
    target.append(result);
    const now = new Date();
    const today = Date.parse(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(now)+'T00:00:00Z');
    const renderTable=()=>{
      const selected=tracked.filter(p=>!filter.value||p.name===filter.value);
      const rows=selected.flatMap(product=>{
        const releases=product.releases.filter(row=>!row.released||Date.parse(row.released)<=today);
        return (filter.value ? releases : releases.slice(0,3)).map(row=>{
          const days=row.eol?(Date.parse(row.eol)-today)/86400000:null;
          return {product,row,days};
        });
      }).sort((a,b)=>(a.days??(a.row.ended?-Infinity:Infinity))-(b.days??(b.row.ended?-Infinity:Infinity)));
      if(!rows.length){ result.replaceChildren(note('暂时没有生命周期记录。')); return; }
      result.replaceChildren(table(['系统 / 软件','版本','结束积极支持','停止维护（EOL）','结束延长支持'],rows.map(({product,row,days})=>{
        const who=el('span');
        who.append(brandedAnchor(product.url,product.name,eolBrands[product.id]));
        const policy=releasePolicies[product.id];
        if(policy) {
          const official=el('small');
          official.append(anchor(policy,'厂商资料'));
          who.append(official);
        }
        if(product.checkedAt!==payload.at) who.append(el('small','上次有效快照 '+when(product.checkedAt),'radar-date'));
        const meter=el('span',null,'radar-meter'+(days!=null&&days<=0?' expired':days!=null&&days<=90?' urgent':''));
        meter.append(el('span',days==null?(row.ended?'已停止维护 · 日期未公布':'日期未公布'):days<0?'已停止维护 '+Math.abs(days)+' 天':days===0?'今天停止维护':'剩余 '+days+' 天'));
        if (row.eol) meter.append(el('small',row.eol,'radar-date'));
        const total=(Date.parse(row.eol)-Date.parse(row.released))/86400000;
        if(Number.isFinite(total)&&total>0&&days!==null) {
          const progress=el('progress');
          progress.max=total;
          progress.value=Math.max(0,Math.min(total,total-days));
          progress.setAttribute('aria-label','已用支持周期');
          meter.append(progress);
        }
        return [who,row.label||row.version,row.activeUntil||'—',meter,row.extendedUntil||'—'];
      }),'系统与软件生命周期'));
    };
    filter.addEventListener('change',renderTable);
    renderTable();
  }
  // Apple Support links these installers from its macOS download guide.
  const macAppStore = {
    '15':'macos-sequoia/id6596773750', '14':'macos-sonoma/id6450717509',
    '13':'macos-ventura/id1638787999', '12':'macos-monterey/id1576738294',
    '11':'macos-big-sur/id1526878132', '10.15':'macos-catalina/id1466841314',
    '10.14':'macos-mojave/id1398502828', '10.13':'macos-high-sierra/id1246284741'
  };
  function systemDownload(product,row) {
    if (product.id === 'macos' && Object.hasOwn(macAppStore,row.version)) {
      return anchor('https://apps.apple.com/app/' + macAppStore[row.version],'App Store 安装器');
    }
    if (product.id === 'arch' && row.latest) return anchor(row.latest,'镜像发行页');
    if (product.id === 'windows-server' && ['2019','2022','2025'].includes(row.version)) {
      return anchor('https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-' + row.version,'下载评估版');
    }
    if (product.id === 'windows' && /^(10|11)-/.test(row.version)) {
      return anchor('https://www.microsoft.com/software-download/windows' + row.version.split('-')[0],'官方下载入口');
    }
    return anchor(product.download,product.id==='macos'?'下载与安装说明':'官方下载入口');
  }
  function systems(target,payload) {
    const products = payload.items.filter(item=>item.family);
    const filter = el('select');
    const family = el('select');
    const history = el('select');
    family.append(new Option('全部系统',''),...['Linux','Windows','macOS'].map(name=>new Option(name,name)));
    history.append(new Option('每个系统最近 3 个版本','recent'),new Option('所有已记录版本','all'));
    const bar = el('div',null,'radar-panel-tools');
    for(const [title,input] of [['系统类别',family],['发行版',filter],['版本范围',history]]) {
      const label = el('label',title);
      label.append(input);
      bar.append(label);
    }
    const result = el('div');
    const existing = target.querySelectorAll('select');
    family.value = existing[0]?.value || '';
    history.value = existing[2]?.value || 'recent';
    const selectProducts = () => products.filter(item=>!family.value || item.family===family.value);
    options(filter,selectProducts().map(item=>item.name),'全部发行版');
    filter.value = existing[1]?.value || '';
    if (filter.selectedIndex < 0) filter.value = '';
    target.replaceChildren(bar,note('发行日期为正式版本或安装镜像发布日期。Arch、Kali 按滚动发行处理。macOS 的停止更新标记来自维护记录，Apple 未承诺固定支持截止日。下载入口可能提供当前版、历史安装方式或评估版，版本与授权以厂商页面为准。'),result);
    function renderTable() {
      const today = new Date().toISOString().slice(0,10);
      const rows = selectProducts().filter(product=>!filter.value || product.name===filter.value).flatMap(product=>{
        const released = product.releases.filter(row=>row.released && row.released<=today)
          .sort((a,b)=>b.released.localeCompare(a.released));
        return (history.value==='all' || filter.value ? released : released.slice(0,3)).map(row=>{
          const label = product.id==='windows' ? (row.label||row.version).replace('(E)','（企业／教育版）').replace('(W)','（家庭／专业版）') : row.label||row.version;
          const name = brandedAnchor(product.official,product.name,product.brand);
          const eol = product.rolling ? '滚动更新' : row.eol
            ? (product.id==='macos' ? '记录至 '+row.eol : row.eol) : row.ended ? '已停止维护' : '未公布';
          return [name,label,row.released,row.activeUntil||'—',eol,row.extendedUntil||'—',systemDownload(product,row)];
        });
      });
      result.replaceChildren(rows.length ? table(['系统／官网','版本','发布日期','结束积极支持','停止维护／更新','结束延长支持','下载'],rows,'系统版本与生命周期') : note('暂无匹配的版本。'));
    }
    family.addEventListener('change',()=>{
      options(filter,selectProducts().map(item=>item.name),'全部发行版');
      renderTable();
    });
    filter.addEventListener('change',renderTable);
    history.addEventListener('change',renderTable);
    renderTable();
  }
  function localModels(target,payload) {
    target.replaceChildren(note('热度来自 Ollama。Q4/Q8 显示权重文件大小。显存参考按全量 GPU 加载、短上下文、单会话估算；长上下文与并发会增加占用。','https://ollama.com/search','浏览 Ollama 模型'));
    const rows=payload.items.flatMap(model=>model.rows.map(row=>{
      const format=tag=>tag?anchor('https://ollama.com/library/'+model.id+':'+tag.tag,tag.gb+' GB'):'—';
      const estimate=tag=>tag?Math.ceil(tag.gb/1.073741824+1)+'–'+Math.ceil(tag.gb/1.073741824+3)+' GiB':'—';
      return [brandedAnchor(model.url,model.name,localBrands[model.id]),row.parameters.toUpperCase(),model.pulls||'暂无',format(row.q4),estimate(row.q4),format(row.q8),estimate(row.q8)];
    }));
    if(rows.length) target.append(table(['模型','参数量','Ollama 热度','Q4 文件','Q4 显存估算','Q8 文件','Q8 显存估算'],rows,'本地模型和量化参数'));
    else target.append(note('暂无可验证的量化标签。'));
  }
  function cloud(target,payload) {
    target.replaceChildren(note('官方资料核对于 '+when(payload.at)+'。额度与资格以服务商页面为准。'));
    const grid=el('div',null,'radar-grid');
    for(const item of payload.items) {
      const card=el('article',null,'radar-card');
      const h=el('h2');
      h.append(brandedAnchor(item.url,item.name,cloudBrands[item.name]));
      card.append(h,el('span',item.type,'radar-id'),el('p',item.quota),el('p',item.limit,'radar-note'));
      grid.append(card);
    }
    target.append(grid);
  }
  function mirrorUsage(url,guide) {
    const details = el('details',null,'radar-mirror-usage');
    details.append(el('summary','使用方法'));
    const [,description,example,docs] = guide || [];
    if (description) details.append(el('p',description));
    if (example) {
      const copy = el('button',example.startsWith('https://')?'复制仓库地址':'复制命令','radar-action');
      copy.type = 'button';
      const original = copy.textContent;
      copy.addEventListener('click',async () => {
        try {
          await navigator.clipboard.writeText(example);
          copy.textContent = '已复制';
        } catch {
          copy.textContent = '请选中文本复制';
        }
        $('#radar-announcement').textContent = copy.textContent;
        clearTimeout(copy.feedbackTimer);
        copy.feedbackTimer = setTimeout(()=>{ copy.textContent = original; },1800);
      });
      details.append(el('code',example,'radar-mirror-example'),copy);
    }
    if (docs) details.append(anchor(docs,'查看说明','radar-mirror-docs'));
    details.append(el('small',null,'radar-mirror-probe'));
    details.lastElementChild.append('探测地址 ',el('code',url));
    return details;
  }

  function mirrors(target,payload) {
    const label={ok:'可达',redirect:'返回重定向',limited:'HTTP 异常',timeout:'探测超时',unreachable:'连接失败'};
    const intro = note('点「使用方法」查看配置、命令和说明。探测地址用于测 HTTP 响应，浏览器直接打开可能显示 JSON、原始文件或触发下载。');
    const probe = note((payload.region ? '探测点 Vercel '+payload.region : '探测点为本地开发环境')+
      '。耗时为 HEAD 请求的响应时间，实际下载速度取决于你的网络。Docker 仓库返回 HTTP 401 时仍可能可达。');
    const rows = payload.items.map(item=>{
      const guide = mirrorGuides[new URL(item.url).hostname];
      return [brandLabel(item.name,guide?.[0],'GHF'),mirrorUsage(item.url,guide),item.category,
        label[item.state]||'未知',item.status??'—',item.ms==null?'—':item.ms+' ms'];
    });
    target.replaceChildren(intro,probe,table(['源站','怎么用','类型','状态','HTTP','响应耗时'],rows,'镜像源探测与使用',[4,5]));
  }
  function modelLogo(name, org = '') {
    const key = (org + ' ' + name).toLowerCase();
    return [
      [/claude|anthropic/,'claude'], [/gemini|gemma|google/,'google'], [/gpt|openai/,'openai'],
      [/deepseek/,'deepseek'], [/qwen|alibaba/,'qwen'], [/minimax/,'minimax'],
      [/glm|zhipu|z\.ai/,'zai'], [/kimi|moonshot/,'moonshot'], [/llama|meta/,'meta'], [/grok|xai/,'xai']
    ].find(([pattern]) => pattern.test(key))?.[1];
  }

  function benchmarks(target, payload) {
    const isSwe = $('#radar-benchmark').value === 'swe';
    const board = isSwe ? payload.swe : payload.live;
    target.replaceChildren();
    if (!board) {
      target.append(note('该榜单暂无快照。',isSwe?'https://www.swebench.com/#verified':'https://livebench.ai/','查看官方榜单'));
      return;
    }
    const label = isSwe ? 'SWE-bench Verified' : 'LiveBench 2.0';
    const intro = isSwe
      ? '按解决率排序，每个有公开名称的模型保留得分最高的提交。结果受代理框架影响。'
      : '按官方权重计算各任务套件的综合分，表中另列编程单项。';
    const release = board.release?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    target.append(note(intro + (release ? ' 榜单版本 ' + release + '。' : '') + ' 本站同步于 ' + when(board.at) + '。',
      board.url,'查看官方榜单'));
    const score = value => value == null ? '—' : value.toFixed(1);
    const columns = isSwe ? ['排名','模型','解决率','代理框架','提交日期'] : ['排名','模型','综合分','编程分'];
    const rows = board.items.map((item,index) => [
      index+1,brandLabel(item.name,modelLogo(item.name,item.org),'AI'),
      ...(isSwe ? [score(item.score)+'%',item.agent || '—',item.date || '—'] : [score(item.score),score(item.coding)])
    ]);
    target.append(table(columns,rows,label,isSwe?[0,2]:[0,2,3]));
  }

  function hardware(target, payload) {
    const rate = (item, weights) => {
      const available = item.budget ?? item.gb;
      if (available < weights + 2) return '—';
      return [0.25,0.50].map(factor => Math.max(1,Math.round(item.bandwidth * factor / weights))).join('–');
    };
    const rows = payload.items.map(item => {
      const name = anchor(item.url,item.name);
      const identity = el('div');
      identity.append(name,el('small',item.memory));
      return [identity,item.gb+' GB',item.bandwidth+' GB/s',item.power,...[4.7,20,43].map(weights=>rate(item,weights))];
    });
    target.replaceChildren(
      note('下表给出 Q4 模型单路、短上下文且权重全量加载时的粗估（tokens/s）。按理论带宽的 25%–50% ÷ 权重体积估算，假设 7B／32B／70B 权重约 4.7／20／43 GB，另留 2 GB；“—”表示此配置下不估算。核显假设能分配 16 GB，旧显卡需推理引擎和驱动支持。'),
      table(['硬件','显存／内存','带宽','标称功耗','7B Q4','32B Q4','70B Q4'],rows,'本地推理硬件',[1,2,4,5,6])
    );
  }

  function apiPricing(target,payload) {
    models(target,payload);
    const directory = $('[data-model-free-api]');
    if (payload.freeDirectory) freeApi(directory,{...payload.freeDirectory,models:payload});
    else message(directory,'免费 API 清单暂不可用。',()=>render(true));
  }

  function freeApi(target, payload) {
    const catalog = payload.models;
    target.replaceChildren(note('RPM 为每分钟请求数，RPD 为每天请求数。额度随模型、账户及地区变化，请以控制台为准。'));
    const rows = payload.items.map(item => {
      const platform = el('div');
      platform.append(brandedAnchor(item.url,item.name,item.brand,'API'));
      if (item.limits) {
        const details = el('small');
        details.append(anchor(item.limits,'限额详情'));
        platform.append(details);
      }
      return [platform,item.offer,item.rpm,item.rpd,item.card];
    });
    target.append(table(['平台','免费条件','RPM','RPD','支付验证'],rows,'免费模型 API 平台'));
    const free = (catalog?.items || []).filter(item => item.input === 0 && item.output === 0 && item.id.endsWith(':free'));
    target.append(el('h3','OpenRouter 免费模型'),note(catalog
      ? '从本站 API 价格快照筛出输入和输出均为零的 :free 条目。快照日期 ' + when(catalog.at) + '。'
      : '模型快照暂不可用，可查阅官方免费目录。','https://openrouter.ai/collections/free-models','官方免费目录'));
    if (free.length) target.append(table(['模型','模型 ID','上下文'],free.map(item => [
      brandedAnchor('https://openrouter.ai/' + item.id,item.name,providers[item.provider]?.[1],'AI'),item.id,count(item.context)
    ]),'OpenRouter 免费模型',[2]));
    else if (catalog) target.append(note('当前快照没有符合条件的模型。'));
  }

  function notices(target, payload) {
    const list = el('ol',null,'radar-extra-list');
    payload.items.slice().sort((a,b)=>b.date.localeCompare(a.date)).forEach(item => {
      const entry = el('li',null,'radar-extra-entry');
      const meta = el('p',null,'radar-extra-meta');
      const time = el('time',when(item.date));
      time.dateTime = item.date;
      meta.append(time,' · ',item.kind);
      const title = el('h3');
      title.append(brandedAnchor(item.url,item.name,item.brand,'公告'));
      entry.append(meta,title,el('p',item.text));
      if (item.policy) entry.append(anchor(item.policy,'查看当前政策'));
      list.append(entry);
    });
    target.replaceChildren(list);
  }

  function patches(target, payload) {
    const pieces = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'numeric',day:'numeric'})
      .formatToParts(new Date());
    const calendar = Object.fromEntries(pieces.map(part=>[part.type,Number(part.value)]));
    const month = calendar.month - 1;
    const today = Date.UTC(calendar.year,month,calendar.day);
    const secondTuesday = offset => {
      const first = new Date(Date.UTC(calendar.year,month+offset,1));
      return first.getTime() + (7 + (2-first.getUTCDay()+7)%7) * 864e5;
    };
    const next = secondTuesday(0) < today ? secondTuesday(1) : secondTuesday(0);
    const days = (next-today)/864e5;
    const schedule = el('div',null,'radar-extra-entry');
    schedule.append(el('h3',days ? '距补丁日还有 ' + days + ' 天' : '今天是补丁日'),
      note(new Date(next).toISOString().slice(0,10)+'（美国太平洋时间）。微软通常于当地 10:00 发布月度安全累积更新。',
        'https://learn.microsoft.com/en-us/windows/deployment/update/release-cycle','微软发布周期'));
    const translations = {
      'SQL Server linked server connections might remain open':'SQL Server 链接服务器连接可能不关闭',
      'Windows might not start on devices with old versions of the PxHlpa64.sys driver':'使用旧版 PxHlpa64.sys 驱动的设备可能无法启动 Windows',
      'Windows activation and licensing commands might fail with error 0x80041008':'Windows 激活和许可命令可能返回 0x80041008'
    };
    const items = [...(payload.client?.items || []),...(payload.server?.items || [])];
    target.replaceChildren(schedule,note('仅展示各版本最新的月度 B 累积更新。KB 可能同时列出已解决和正在调查的问题，请点开查阅适用版本、状态及处理措施。'));
    if (items.length) target.append(table(['系统版本','发布日期','KB','系统内部版本','已知问题'],items.map(item => {
      const issue = el('div');
      const headlines = item.issues || [];
      if (headlines.length) {
        const list = el('ul',null,'radar-patch-issues');
        headlines.forEach(headline => list.append(el('li',translations[headline] || headline)));
        issue.append(list);
      } else issue.append(el('p','暂无可展示的条目','radar-note'));
      issue.append(anchor(item.health,'发布健康状态'));
      return [brandLabel(item.name,'windows11','Win'),when(item.date),anchor(item.url,item.kb),item.build,issue];
    }),'微软月度安全更新'));
    else target.append(note('暂无补丁快照。','https://learn.microsoft.com/windows/release-health/','微软发布健康状态'));
  }

  const dnsProviders = [
    ['阿里公共 DNS','alibabacloud','https://dns.alidns.com/resolve'],
    ['腾讯 DNSPod','tencentcloud','https://doh.pub/dns-query'],
    ['Cloudflare','cloudflare','https://cloudflare-dns.com/dns-query']
  ];
  const dnsTypes = {A:1,AAAA:28,CNAME:5,MX:15,TXT:16,NS:2};
  const dnsForm = $('#radar-dns-form');
  const dnsField = $('#radar-dns-name');
  let dnsLast;
  let dnsRequest;
  let dnsAt;
  dnsField?.addEventListener('input',()=>dnsField.setCustomValidity(''));
  dnsForm?.addEventListener('submit', event => {
    event.preventDefault();
    const input = dnsField.value.trim().replace(/\.$/,'');
    let host;
    if (input && !/[\s:/?#@%\\]/u.test(input)) {
      try { host = new URL('https://' + input).hostname; } catch {}
    }
    if (!host || host.length > 253 || host.split('.').some(part=>!/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(part))
      || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      dnsField.setCustomValidity('请输入有效域名，例如 example.com。');
      dnsField.reportValidity();
      return;
    }
    dnsLast = { host,type:$('#radar-dns-type').value };
    lookupDns();
  });

  function showDnsTime() {
    refresher.disabled = !dnsLast || Boolean(dnsRequest);
    updated.removeAttribute('title');
    updated.removeAttribute('datetime');
    updated.textContent = dnsRequest ? '正在查询' : dnsAt ? '查询于 ' + hour.format(dnsAt) : '按需查询';
    if (dnsAt && !dnsRequest) updated.dateTime = dnsAt.toISOString();
  }

  async function lookupDns() {
    if (!dnsLast) return;
    dnsRequest?.abort();
    const request = new AbortController();
    dnsRequest = request;
    const {host,type} = dnsLast;
    const target = $('[data-output=dns]');
    const status = $('#radar-dns-status');
    status.textContent = '正在查询 ' + host + ' 的 ' + type + ' 记录…';
    showDnsTime();
    skeleton(target,3);
    const results = await Promise.all(dnsProviders.map(async ([name,brand,endpoint]) => {
      const url = new URL(endpoint);
      url.search = new URLSearchParams({name:host,type:String(dnsTypes[type])});
      try {
        const response = await fetch(url,{ headers:{Accept:'application/dns-json'}, signal:AbortSignal.any([request.signal,AbortSignal.timeout(6500)]) });
        if (!response.ok) throw Error('HTTP ' + response.status);
        const result = await response.json();
        if (!Number.isInteger(result.Status)) throw Error('响应格式异常');
        const records = [...new Set((result.Answer || []).filter(item=>typeof item.data==='string').map(item=> {
          const value = [2,5,15,28].includes(item.type) ? item.data.replace(/\.$/,'').toLowerCase() : item.data;
          return (Object.keys(dnsTypes).find(key=>dnsTypes[key]===item.type) || 'TYPE'+item.type) + ' ' + value;
        }))].sort();
        return {name,brand,url,records,code:result.Status};
      } catch (error) {
        const label = error.name==='TimeoutError' ? '查询超时' : error instanceof TypeError ? '浏览器无法直接读取' : error.message;
        return {name,brand,url,error:label};
      }
    }));
    if (dnsRequest !== request) return;
    dnsRequest = null;
    dnsAt = new Date();
    if (active==='dns') showDnsTime();
    const successful = results.filter(item=>!item.error);
    const match = new Set(successful.map(item=>JSON.stringify([item.code,item.records]))).size===1;
    status.textContent = host+' · '+type+' · '+successful.length+'/3 个服务返回结果。'+
      (successful.length < 2 ? '有效应答不足，无法比较。' : match ? '已返回的记录集合相同。' : '已返回的记录集合或状态不同。');
    const codes = {0:'NOERROR',1:'FORMERR',2:'SERVFAIL',3:'NXDOMAIN',4:'NOTIMP',5:'REFUSED'};
    const rows = results.map(item => {
      const records = el('ul',null,'radar-dns-values');
      (item.records || []).forEach(value=>records.append(el('li',value)));
      return [brandLabel(item.name,item.brand,'DNS'),item.error || (codes[item.code] || 'RCODE '+item.code),
        item.error ? anchor(item.url,'直接打开查询') : item.records.length ? records : '无应答记录'];
    });
    target.removeAttribute('aria-busy');
    target.replaceChildren(table(['解析服务','查询状态','应答记录'],rows,'DoH 解析对照'));
  }

  function aiTools(target,payload) {
    const rows = payload.items.map(item=>[
      brandedAnchor(item.url,item.name,item.brand,'AI'),item.form,item.free,item.price,item.models,item.completion
    ]);
    target.replaceChildren(note('对比个人方案和编辑方式。额度、可选模型和续费条件以各家定价页为准。'),
      table(['工具','使用方式','免费额度','月费','可用模型','补全与编辑'],rows,'AI 编程工具对比'));
  }

  function ports(target,payload) {
    const query = $('#radar-port-query').value.trim().toLowerCase();
    const protocol = $('#radar-port-protocol').value;
    const restricted = $('#radar-port-exposure').value === 'restricted';
    const range = /^(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?$/.exec(query);
    const start = range ? Number(range[1]) : 0;
    const end = range ? Number(range[2] ?? range[1]) : 65535;
    const isRestricted = item => /避免直接暴露|禁止公网直连/.test(item.exposure);
    const matches = payload.items.filter(item => {
      if (protocol && !item.protocol.includes(protocol)) return false;
      if (restricted && !isRestricted(item)) return false;
      return range ? item.port >= start && item.port <= end
        : [item.name,item.protocol,item.aliases,item.exposure].filter(Boolean).join(' ').toLowerCase().includes(query);
    });
    const caption = note('显示 '+matches.length+' / '+payload.items.length+' 项。实际端口以服务配置为准。',
      'https://www.iana.org/assignments/service-names-port-numbers/service-names-port-numbers.xhtml','IANA 端口注册表');
    caption.setAttribute('role','status');
    target.replaceChildren(caption);
    if (!matches.length) {
      target.append(note('没有匹配条目。可调整过滤条件，或输入端口号、范围、服务名。'));
      return;
    }
    const rows = matches.map(item => [
      el('code',item.port,'radar-port-number'),
      item.url ? anchor(item.url,item.name) : item.name,
      el('span',item.protocol,'radar-port-chip'),
      el('span',item.exposure,'radar-port-chip'+(isRestricted(item)?' radar-port-restricted':'')),
      item.hardening
    ]);
    target.append(table(['端口','服务','协议','暴露建议','加固建议'],rows,'端口速查',[0]));
  }

  function domainPrices(target,payload) {
    const suffix = $('#radar-domain-suffix').value;
    const rate = payload.fx?.usdToCny;
    const hasRate = Number.isFinite(rate) && rate > 0;
    const rows = payload.registrars.map(item => {
      const quote = item.quotes[suffix];
      const termPrice = (value,years) => {
        if (!Number.isFinite(value)) return '待核价';
        const term = years > 1 ? '／' + years + ' 年总价' : '／年';
        const original = money(value,item.currency) + term;
        if (!hasRate || item.currency === currency) return original;
        const converted = currency === 'CNY' ? value * rate : value / rate;
        const amount = el('span','约 ' + money(converted,currency) + term,'radar-domain-amount');
        amount.append(el('small','原价 ' + original));
        return amount;
      };
      const source = el('div');
      source.append(brandedAnchor(quote?.url || item.url,item.name,item.brand,'域名'));
      const detail = quote?.note || item.note;
      if (detail) source.append(el('small',detail));
      const offers = quote?.promotions || [];
      const promotions = offers.length ? el('div',null,'radar-domain-promotions') : '—';
      for (const offer of offers) {
        const line = el('div');
        if (offer.label) line.append(el('strong',offer.label + ' '));
        line.append(termPrice(offer.amount,offer.years),el('small',offer.terms));
        promotions.append(line);
      }
      const paymentLabel = '支付宝 ' + item.alipay + ' · 微信 ' + item.wechat;
      const payment = item.paymentUrl ? anchor(item.paymentUrl,paymentLabel) : paymentLabel;
      return [source,termPrice(quote?.register,quote?.registerYears),termPrice(quote?.renew,quote?.renewYears),
        promotions, quote?.minYears ? quote.minYears + ' 年' : '待核实', payment, quote ? when(quote.at) : '—'];
    });
    target.replaceChildren(note((hasRate ? '换算为估算值，保留注册商原币报价。汇率日期 ' + when(payload.fx.fxAt) + '。' : '汇率暂不可用，以下显示注册商原币报价。') + ' 多年总价对应标注的完整期限，结算金额以注册商为准。'),
      table(['注册商','普通首注价','标准续费价','促销与条件','最低购买年限','支付方式','核价日期'],rows,'.'+suffix+' 域名比价',[1,2]));
  }

  function projectTable(target,payload,group) {
    const cli = group==='cli';
    const live = payload.live;
    const rows = payload.items.filter(item=>item.group===group).map(item=>{
      const project = brandedAnchor('https://github.com/'+item.repo,item.name,'github','Git');
      const stars = live?.stars?.[item.repo];
      const starCell = el('div');
      starCell.append((stars ?? item.stars) == null ? '—' : count(stars ?? item.stars));
      if (!cli && stars==null && item.checkedAt) starCell.append(el('small','快照 '+when(item.checkedAt)));
      const legacy = el(cli?'a':'span',item.replaces);
      if (cli) legacy.href = new URL('manuals/linux/'+item.replaces+'/',siteBase);
      const release = item.releaseUrl && item.version ? anchor(item.releaseUrl,item.version) : '暂无 Release';
      return cli ? [legacy,project,item.language,release,starCell,item.summary] : [legacy,project,starCell,item.summary];
    });
    const text = cli
      ? 'GitHub 每日同步最近正式发布版本和 Star。点击传统命令打开 Linux 手册。'
      : live ? 'Star 来自 GitHub，经短时缓存；部分查询失败时展示快照。' : '实时 Star 暂不可用，正在展示每日快照。';
    target.replaceChildren(note(text),table(cli
      ? ['传统命令','现代工具','语言','最新版本','GitHub Star','用途']
      : ['商业软件','开源项目','GitHub Star','适用场景'],rows,cli?'现代命令行工具':'开源软件平替',[cli?4:2]));
  }

  const skillBrands = new Map([
    ['steipete/sonoscli','sonos'],['steipete/gog','google'],['steipete/github','github'],
    ['steipete/openai-whisper','openai'],['steipete/notion','notion'],['steipete/obsidian','obsidian'],
    ['steipete/gemini','googlegemini'],['steipete/nano-banana-pro','googlegemini'],['steipete/video-frames','ffmpeg'],
    ['steipete/sag','elevenlabs'],['steipete/goplaces','google'],['steipete/slack','slack'],
    ['michaelgathara/youtube-watcher','youtube']
  ]);
  function skillMark(item) {
    const mark=el('span',null,'radar-skill-mark');
    mark.setAttribute('aria-hidden','true');
    const fallback=()=>{mark.textContent=(item.name.match(/[\p{L}\p{N}]/u)?.[0] || item.id[0]).toUpperCase();};
    const key=skillBrands.get(item.id);
    if (key) {
      const icon=brandIcon(key,true);
      mark.dataset.brand=key;
      icon.addEventListener('error',fallback,{once:true});
      mark.append(icon);
    } else fallback();
    return mark;
  }
  function skills(target,payload) {
    const sort=$('#radar-skill-sort').value;
    const board=payload.boards?.[sort];
    const metric={trending:'趋势榜单 · 按 ClawHub 趋势排序',downloads:'总榜单 · 按累计下载量排序',stars:'热门榜单 · 按收藏数排序'};
    target.replaceChildren(note(metric[sort]+(board?.at ? ' · 快照 '+when(board.at) : ''),'https://clawhub.ai/','ClawHub'));
    if(!board) {target.append(note('该榜单当前没有可用快照。'));return;}
    const rows=board.items.map((item,index)=>({...item,rank:index+1}));
    target.append(pagedTable(['排名','Skill','下载','收藏'],rows,item=>{
      const label=el('div',null,'radar-skill-label');
      const content=el('div',null,'radar-skill-copy');
      content.append(anchor(item.url,item.name),el('small',item.id,'radar-id'),
        el('p',item.summaryZh || '中文简介待补充，点名称查看项目原文。','radar-skill-description'));
      label.append(skillMark(item),content);
      return [item.rank,label,item.downloads==null?'—':count(item.downloads),item.stars==null?'—':count(item.stars)];
    },'ClawHub Skill 热门榜',[0,2,3]));
  }
  const renderers = { briefing, rank, prices, models:apiPricing, ops, eol, systems, cloud, mirrors, benchmarks, hardware, patches, notices, skills,
    'local-models':localModels, 'ai-tools':aiTools, domains:domainPrices, ports,
    cli:(target,payload)=>projectTable(target,payload,'cli'),
    alternatives:(target,payload)=>projectTable(target,payload,'apps') };
  function key() {
    if (active!=='rank') return active;
    const query = new URLSearchParams({period:$('#radar-period').value});
    const track = $('input[name=radar-rank-track]:checked').value;
    if (track!=='all') query.set('track',track);
    if ($('#radar-rank-docker').checked) query.set('docker','1');
    if ($('#radar-rank-license').checked) query.set('license','permissive');
    return 'rank:'+query;
  }
  const endpoint = name => name.startsWith('rank:') ? api + 'ai-rank?' + name.slice(5)
    : name==='mirrors' ? api + name
    : new URL((name === 'systems' ? 'eol' : ['cli','alternatives'].includes(name) ? 'toolbox' : name) + '.json',data);
  const updated = $('#radar-updated');
  const refresher = $('#radar-refresh');
  const hour = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
  root.querySelectorAll('[data-net-dns]').forEach(button => button.addEventListener('click', () => {
    if (active !== 'dns') $('[data-view=dns]').click();
    dnsField.value = 'dosbat.com';
    dnsField.setCustomValidity('');
    $('#radar-dns-type').value = button.dataset.netDns;
    $('[data-view=dns]').focus();
    dnsForm.requestSubmit();
  }));
  function diagnosticHost(value, ipv6Only) {
    const input = value.trim();
    if (input.includes(':')) {
      const bare = input.replace(/^\[(.*)\]$/, '$1');
      if (!/^[a-f0-9:.]+$/i.test(bare)) return null;
      try { return new URL('http://['+bare+']/').hostname.slice(1,-1); } catch { return null; }
    }
    if (/^[\d.]+$/.test(input)) {
      return !ipv6Only && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(input) &&
        input.split('.').every(part => Number(part)<=255 && String(Number(part))===part) ? input : null;
    }
    const labels = input.replace(/\.$/,'').split('.');
    return input.length<=253 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ? input : null;
  }
  root.querySelectorAll('[data-net-controls]').forEach(controls => {
    const panel = controls.parentElement;
    const command = controls.querySelector('[data-net-command]');
    const platform = controls.querySelector('[data-net-platform]');
    const copy = controls.querySelector('[data-net-copy]');
    const code = panel.querySelector('[data-net-code]');
    const feedback = panel.querySelector('[data-net-copy-status]');
    const message = panel.querySelector('[data-net-command-note]');
    const hostField = controls.querySelector('[data-net-host-field]');
    const portField = controls.querySelector('[data-net-port-field]');
    const hostInput = controls.querySelector('[data-net-host]');
    const portInput = controls.querySelector('[data-net-port]');
    function updateCommand() {
      let template = command.selectedOptions[0].dataset[platform.value];
      const custom = template.includes('{host}');
      const view = panel.closest('[data-view-pane]').dataset.viewPane;
      const diagnosticPort = portInput?.valueAsNumber;
      const portReady = !portInput || (Number.isInteger(diagnosticPort) && diagnosticPort>=1 && diagnosticPort<=65535);
      const host = custom && diagnosticHost(hostInput.value, view==='ipv6');
      const valid = !custom || Boolean(host && portReady);
      if (host && host.includes(':') && platform.value === 'mac') {
        if (view === 'trace') template = template.replace(/^traceroute\b/,'traceroute6');
        if (view === 'ping') template = template.replace(/^ping\b/,'ping6');
      }
      hostField.hidden = !custom;
      if (portField) portField.hidden = !custom;
      message.hidden = valid;
      message.textContent = host ? '请输入 1–65535 之间的端口。' : '请输入域名或单个 IP 地址。IPv6 检测使用域名或 IPv6 地址。';
      code.parentElement.hidden = !valid;
      code.textContent = !custom ? template : valid ? template.replace('{host}',host).replace('{port}',String(diagnosticPort)) : '';
      copy.disabled = !valid;
      copy.textContent = '复制命令';
      feedback.textContent = '';
    }
    command.addEventListener('change', updateCommand);
    platform.addEventListener('change', updateCommand);
    hostInput.addEventListener('input', updateCommand);
    portInput?.addEventListener('input', updateCommand);
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        copy.textContent = feedback.textContent = '已复制命令';
      } catch {
        feedback.textContent = '复制失败，请手动选择命令。';
        copy.textContent = '请手动复制';
      }
    });
  });
  root.querySelectorAll('[data-net-parse]').forEach(form => {
    const status = form.querySelector('[role=status]');
    const result = form.querySelector('[data-net-parsed]');
    const clear = () => { status.textContent = ''; result.replaceChildren(); };
    form.addEventListener('reset', clear);
    form.addEventListener('input', clear);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const lines = form.querySelector('textarea').value.split(/\r?\n/);
      const trace = form.dataset.netParse === 'trace';
      const rows = [];
      const summaries = [];
      for (const line of lines) {
        if (trace) {
          const hop = /^\s*(\d{1,3})\s+(.+)/.exec(line);
          if (!hop) continue;
          const samples = hop[2].match(/\*|<?\s*\d+(?:\.\d+)?\s*ms\b/gi);
          if (!samples) continue;
          const address = hop[2].replace(/\*|<?\s*\d+(?:\.\d+)?\s*ms\b/gi, ' ').trim();
          rows.push([hop[1], address || '—', samples.map(value => value.trim() === '*' ? '超时' : value.trim()).join(' / ')]);
        } else {
          const latency = /(?:time|时间|時間)\s*(=|<)\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(line);
          if (latency) rows.push([rows.length + 1, '收到回包', (latency[1] === '<' ? '< ' : '') + latency[2] + ' ms']);
          if (/request timeout|request timed out|请求超时|要求等候逾時|destination (?:host |net )?unreachable|无法访问目标主机/i.test(line)) {
            rows.push([rows.length + 1, '未收到回包', '—']);
          }
          if (/\d+(?:\.\d+)?%\s*(?:packet loss|loss|丢失|遺失)/i.test(line)) summaries.push(line.trim());
        }
      }
      const counts = trace ? '已解析 '+rows.length+' 个跳点。' : '已解析 '+rows.length+' 条回包或失败记录。';
      status.textContent = rows.length ? counts : summaries.length ? '只找到统计行。' : '未识别到记录，请粘贴完整终端输出。';
      result.replaceChildren();
      if (rows.length) result.append(table(trace ? ['跳数','地址或提示','探测耗时'] : ['序号','状态','往返耗时'], rows, '本机检测结果'));
      summaries.forEach(line => result.append(note(line)));
    });
  });
  const tcpForm = $('#radar-net-tcp-form');
  tcpForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const controls = [...tcpForm.elements];
    const result = $('#radar-net-tcp-result');
    const status = $('#radar-net-tcp-status');
    const target = $('#radar-net-tcp-target').value;
    controls.forEach(control => { control.disabled = true; });
    status.textContent = '正在建立 TCP 连接…';
    skeleton(result, 2);
    try {
      const payload = await json(api+'network-tcp?'+new URLSearchParams({target}));
      const states = {connected:'已连接',timeout:'超时',refused:'连接被拒绝',unreachable:'不可达'};
      const rows = payload.items.map(item => [item.host, item.port, states[item.state] || '未知', item.ms === null ? '—' : item.ms+' ms']);
      result.replaceChildren(table(['目标','端口','连接状态','建连耗时'], rows, 'TCP 检测结果', [1,3]));
      const location = payload.region || '本地开发环境';
      status.textContent = '探测点 '+location+' · '+hour.format(new Date(payload.at))+'（北京时间）';
    } catch {
      result.replaceChildren();
      status.textContent = '暂时无法读取在线结果。请重试，或展开「在本机检测」。';
    } finally {
      result.removeAttribute('aria-busy');
      controls.forEach(control => { control.disabled = false; });
    }
  });
  const ipv6Check = $('#radar-net-ipv6-check');
  ipv6Check?.addEventListener('click', async () => {
    const result = $('#radar-net-ipv6-result');
    ipv6Check.disabled = true;
    result.textContent = '正在连接 IPv6 测试服务…';
    try {
      const response = await fetch('https://api6.ipify.org?format=json', {
        cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(5500)
      });
      if (!response.ok) throw Error('IPv6 endpoint unavailable');
      const { ip } = await response.json();
      if (!/^[\da-f.:]+$/i.test(ip) || !ip.includes(':')) throw Error('No IPv6 address');
      result.textContent = 'IPv6 连接成功 · '+ip;
    } catch {
      result.textContent = '本次未能连接 IPv6 测试服务。也可以运行下方本机命令交叉验证。';
    } finally {
      ipv6Check.disabled = false;
    }
  });
  refresher.addEventListener('click',() => render(true));
  function render(force = false) {
    const commandView = ['ping','trace','tcp','ipv6'].includes(active);
    if (commandView || ['cron','raid','cidr'].includes(active)) {
      updated.removeAttribute('title');
      updated.removeAttribute('datetime');
      updated.textContent=active === 'tcp' ? '按需检测' : commandView ? '在本机终端运行' : '浏览器本地计算';
      refresher.disabled=true;
      return;
    }
    if (active === 'dns') {
      if (force) lookupDns();
      showDnsTime();
      return;
    }
    const name = key();
    const target = $('[data-output=' + active + ']');
    if (force) state.delete(name);
    const current = state.get(name);
    if (current) {
      target.removeAttribute('aria-busy');
      refresher.disabled=false;
      const at=current.payload?.at;
      updated.removeAttribute('datetime');
      if (typeof at==='string'&&at.includes('T')&&!Number.isNaN(Date.parse(at))) {
        updated.dateTime=at; updated.textContent='更新于 '+hour.format(new Date(at)); updated.title=when(at)+'（北京时间）';
      } else { updated.textContent=at?'核对于 '+when(at):'暂无更新时间'; updated.removeAttribute('title'); }
      try {
        if (current.error) throw current.error;
        renderers[active](target,current.payload);
      } catch { message(target,'这个板块暂不可用。',() => render(true)); }
      return;
    }
    if (!pending.has(name)) {
      const feed = name.startsWith('rank:')
        ? Promise.all([json(endpoint(name)),rankTranslationSnapshot ||= json(new URL('rank-zh.json',data)).catch(()=>({}))])
            .then(([result,translations])=>({...result,translations}))
        : name === 'prices'
        ? Promise.all([json(endpoint(name)),json(new URL('storefronts.json',data)).catch(() => ({}))])
            .then(([prices,storefronts]) => ({ ...prices, storefronts }))
        : name === 'domains'
          ? Promise.all([json(endpoint(name)),json(endpoint('models')).catch(() => null)])
              .then(([domains,fx]) => ({ ...domains, fx }))
        : name === 'ops'
          ? Promise.all([json(endpoint(name)),json(endpoint('briefing')).catch(()=>null)])
              .then(([ops,brief])=>({...ops,brief}))
        : name === 'models'
          ? Promise.all([json(endpoint(name)),json(endpoint('free-api')).catch(() => null)])
              .then(([models,freeDirectory]) => ({ ...models, freeDirectory }))
          : name === 'alternatives'
            ? Promise.all([json(endpoint(name)),json(api+'project-stars').catch(()=>null)])
                .then(([snapshot,live])=>({...snapshot,at:live?.at || snapshot.at,live}))
            : json(endpoint(name));
      const request = feed.then(
        payload => state.set(name,{ payload }), error => state.set(name,{ error })
      ).finally(() => {
        pending.delete(name);
        if (key() === name) render();
      });
      pending.set(name,request);
    }
    updated.textContent='正在读取';
    refresher.disabled=true;
    skeleton(target,active === 'rank' ? 6 : 3);
  }
  const viewButtons = [...root.querySelectorAll('[data-view]')];
  const panes = [...root.querySelectorAll('[data-view-pane]')];
  function readRadarView() {
    const requested = new URLSearchParams(location.search).get('view');
    const selected = viewButtons.some(button=>button.dataset.view===requested) ? requested : null;
    active=selected || firstView;
    viewButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.view===active)));
    panes.forEach(pane=>{pane.hidden=pane.dataset.viewPane!==active;});
    const currencySlot = $('[data-view-pane=' + active + '] [data-currency-slot]');
    if (currencySlot && currencyControls && currencyControls.parentElement !== currencySlot) currencySlot.append(currencyControls);
    render();
  }
  viewButtons.forEach(button=>button.addEventListener('click',()=>{
    const url = new URL(location.href);
    url.searchParams.delete('tab');
    url.searchParams.set('view',button.dataset.view);
    if (url.href!==location.href) history.pushState(null,'',url);
    readRadarView();
  }));
  root.querySelectorAll('input[name=radar-currency]').forEach(input => input.addEventListener('change',() => {
    currency = input.value;
    try { localStorage.setItem('dosbat-radar-currency',currency); } catch {}
    if (['models','prices','domains'].includes(active)) render();
  }));
  root.querySelectorAll('input[name=radar-app],input[name=radar-model-price]').forEach(input => input.addEventListener('change',() => render()));
  ['period','language','provider','sort','benchmark','skill-sort'].forEach(id => $('#radar-' + id)?.addEventListener('change',() => render()));
  $('#radar-domain-suffix')?.addEventListener('change',()=>render());
  $('#radar-port-query')?.addEventListener('input',()=>render());
  ['protocol','exposure'].forEach(filter=>$('#radar-port-'+filter)?.addEventListener('change',()=>render()));
  root.querySelectorAll('input[name=radar-rank-track], #radar-rank-docker, #radar-rank-license')
    .forEach(input=>input.addEventListener('change',()=>render()));
  ['rank-query','model-query'].forEach(id => $('#radar-' + id)?.addEventListener('input',() => render()));
  $('#radar-ip-check')?.addEventListener('click',async event=>{
    const button=event.currentTarget, output=$('#radar-ip-result');
    button.disabled=true;
    output.textContent='正在查询出口网络…';
    try {
      const row=await json('https://api.ip.sb/geoip');
      if (typeof row.ip!=='string') throw Error('Missing public IP');
      output.textContent=[row.ip,[row.country,row.region,row.city].filter(Boolean).join(' / '),row.isp || row.organization].filter(Boolean).join(' · ');
    } catch { output.textContent='出口信息暂不可用，可稍后重试。'; }
    finally { button.disabled=false; }
  });
  window.addEventListener('popstate',readRadarView);
  readRadarView();
})();

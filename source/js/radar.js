(() => {
  'use strict';
  const root = document.querySelector('.radar');
  if (!root) return;
  const activeStrip = document.querySelector('.radar-tool-strip .radar-tool-pill[aria-current="page"]');
  if (activeStrip?.parentElement) {
    const st = activeStrip.parentElement;
    st.scrollLeft = Math.max(0, activeStrip.offsetLeft - (st.clientWidth - activeStrip.offsetWidth) / 2);
  }
  const $ = selector => root.querySelector(selector);
  const section = root.dataset.radarKey;
  const siteBase = new URL(root.dataset.siteBase,location.href);
  const requestedView = new URLSearchParams(location.search).get('view');
  const migrated = {'calc:ports':'tools/ports/',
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
    'mirrors.nju.edu.cn': [null,'南京大学 Ubuntu 镜像。按发行版代号和架构配置 APT。',
      'https://mirrors.nju.edu.cn/ubuntu/','https://mirrors.nju.edu.cn/'],
    'mirrors.bfsu.edu.cn': [null,'北外 Ubuntu 镜像。先核对发行版代号与架构。',
      'https://mirrors.bfsu.edu.cn/ubuntu/','https://mirrors.bfsu.edu.cn/help/ubuntu/'],
    'mirrors.cloud.tencent.com': ['tencentcloud','腾讯云 Ubuntu 镜像。此地址用于 APT 仓库配置。',
      'https://mirrors.cloud.tencent.com/ubuntu/','https://mirrors.cloud.tencent.com/'],
    'mirrors.huaweicloud.com': ['huaweicloud','华为云 Ubuntu 镜像。ARM 等架构请核对是否需要 Ubuntu Ports。',
      'https://mirrors.huaweicloud.com/ubuntu/','https://mirrors.huaweicloud.com/'],
    'archive.ubuntu.com': ['ubuntu','Ubuntu 官方软件包仓库。切换镜像后应保留系统已有的软件源签名配置。',
      'https://archive.ubuntu.com/ubuntu/','https://ubuntu.com/project/docs/staging/package-archive/'],
    'deb.debian.org': ['debian','Debian 官方 CDN。按系统发行版配置 APT，并保留安全更新条目。',
      'https://deb.debian.org/debian/','https://www.debian.org/mirror/list.html'],
    'dl-cdn.alpinelinux.org': [null,'Alpine 官方 CDN。APK 源请使用与本机一致的版本分支。',
      null,'https://wiki.alpinelinux.org/wiki/Repositories'],
    'ghcr.io': ['github','用于拉取公开容器镜像。私有镜像按仓库权限登录。',
      null,'https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry'],
    'registry.k8s.io': [null,'Kubernetes 官方镜像仓库，可能重定向到区域后端。',
      null,'https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-init/'],
    'pypi.org': ['pypi','在虚拟环境中运行下方命令，本次安装使用 PyPI 官方源。',
      'python -m pip install --index-url https://pypi.org/simple requests','https://pip.pypa.io/en/stable/cli/pip_install/'],
    'pypi.tuna.tsinghua.edu.cn': ['tuna','在虚拟环境中运行下方命令，本次安装使用清华 PyPI 镜像。',
      'python -m pip install --index-url https://pypi.tuna.tsinghua.edu.cn/simple requests','https://mirrors.tuna.tsinghua.edu.cn/help/pypi/'],
    'repo.huaweicloud.com': ['huaweicloud','在虚拟环境中使用华为云 PyPI 镜像，仅影响本次安装。',
      'python -m pip install --index-url https://repo.huaweicloud.com/repository/pypi/simple requests','https://www.huaweicloud.com/special/pypi-jingxiang.html'],
    'registry.npmjs.org': ['npm','用 npm 查询公开包版本。--registry 只对本次命令生效。',
      'npm view npm version --registry=https://registry.npmjs.org','https://docs.npmjs.com/cli/npm-view/'],
    'registry.npmmirror.com': ['npmmirror','用 npm 查询镜像中的公开包版本，保持本机默认源配置。',
      'npm view npm version --registry=https://registry.npmmirror.com','https://npmmirror.com/'],
    'repo.maven.apache.org': [null,'Maven Central 官方仓库。多数 Maven 项目默认使用 Central。',
      'https://repo.maven.apache.org/maven2/','https://maven.apache.org/guides/mini/guide-mirror-settings.html'],
    'maven.aliyun.com': ['alibabacloud','将阿里云公共仓库配置为 Maven 镜像前，请核对项目需要的仓库范围。',
      'https://maven.aliyun.com/repository/public','https://developer.aliyun.com/mvn/guide'],
    'raw.githubusercontent.com': ['github','在公开仓库的文件页面点击 Raw，即可取得纯文本或原始文件地址。',
      null,'https://docs.github.com/en/repositories/working-with-files/using-files/viewing-a-file'],
    'ghfast.top': [null,'第三方代理只用于公开文件。将公开 GitHub 文件 URL 粘贴到服务首页，按页面说明生成链接。',
      null,'https://ghfast.top/']
  };
  const eolBrands = {ubuntu:'ubuntu',debian:'debian','rocky-linux':'rockylinux','windows-server':'windows11',mysql:'mysql',nginx:'nginx',python:'python',nodejs:'nodejs'};
  const localBrands = {'qwen4':'qwen','qwen3.8':'qwen','gemma4':'google','qwen3-coder':'qwen','deepseek-r1':'deepseek',qwen3:'qwen','llama3.1':'meta'};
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
    const priority={critical:0,major:1,minor:2,none:3,unknown:4};
    const cards=core.map(name=>{
      const [,url,logo]=services.find(service=>service[0]===name);
      const item=rows.find(row=>row.name===name);
      const level=Object.hasOwn(labels,item?.indicator)?item.indicator:'unknown';
      const node=anchor(url,null,'radar-status-card');
      node.dataset.level=level;
      node.append(el('span',null,'radar-dot '+level),brandLabel(name,logo,name.slice(0,1)),el('small',labels[level]));
      if(item?.description) node.title=item.description;
      return node;
    });
    cards.sort((a,b)=>priority[a.dataset.level]-priority[b.dataset.level]);
    statusGrid.replaceChildren(...cards);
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
      const cell = el('th',column instanceof Node ? null : column);
      if (column instanceof Node) {
        cell.append(column);
        if (column.dataset.sort) cell.setAttribute('aria-sort',column.dataset.sort);
      }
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
    const isSnapshot = payload.source === 'snapshot';
    const trending = typeof payload.source === 'string' && payload.source.startsWith('trending');
    const method = isSnapshot
      ? '同域每日快照（实时接口暂不可达，当前展示最近一次采集的 GitHub 热门趋势）'
      : trending
        ? 'GitHub Trending'+(payload.source==='trending-partial'?' · 部分结果':'')
        : 'GitHub Search · '+searchLabel;
    const source = isSnapshot || trending ? 'https://github.com/trending?since='+(isSnapshot ? 'daily' : current)
      : 'https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories';
    target.replaceChildren(note('数据来源 · '+method+(payload.partial?'（部分搜索结果）':''),source,(isSnapshot || trending)?'查看 GitHub Trending':'GitHub 检索说明'));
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
    const quotes = payload.items.filter(item => item.app === app);
    const review = quotes.filter(item=>item.review || (item.currency==='IDR'&&item.local<=1000));
    const rows = quotes.filter(item=>!review.includes(item));
    const baseline = rows.find(item=>item.market==='us');
    const allMarkets = Object.keys(payload.storefronts || {});
    const priced = new Set(quotes.map(item => item.market));
    const unpriced = allMarkets.filter(market => !priced.has(market));
    target.replaceChildren(note('Apple App Store 月付 · 采集 ' + when(payload.at) + ' · 汇率 ' + when(payload.fxAt),
      'https://open.er-api.com/v6/latest/USD','查看汇率'));
    if (allMarkets.length) target.append(note('App Store 覆盖 ' + allMarkets.length + ' 个地区 · ' + rows.length + ' 个地区有报价'));
    if (review.length) target.append(note('待核价 · '+review.map(item=>regions.of(item.market.toUpperCase())+
      '（原记录 '+money(item.local,item.currency)+'）').join('、')+'。这些报价暂不参与排名。'));
    if (!rows.length) target.append(el('p','这款订阅暂无可验证的月付价格。','radar-message'));
    else target.append(pagedTable(['排名','地区及原价','折合 ' + currency,'对比美区'],rows,(item,index) => {
      const market = item.market.toUpperCase();
      const region = el('span');
      const link = anchor(item.url,null,'radar-region');
      if (/^[A-Z]{2}$/.test(market)) link.append(regionFlag(market));
      link.append(regions.of(market));
      region.append(link,el('small',money(item.local,item.currency),'radar-price-original'));
      const detail=el('span','当地原价 '+money(item.local,item.currency)+(item.checkedAt !== payload.at ? ' · 旧记录 '+when(item.checkedAt) : ''));
      region.append(rowDetails('原价与记录',detail));
      const d = item.delta;
      const label = item.market === 'us' ? '基准' : d != null && baseline && baseline.checkedAt===item.checkedAt
        ? (d > 0 ? '+' : '') + d + '%' : !baseline ? '无可用美区基准'
        : baseline.checkedAt!==item.checkedAt ? '与美区采集日期不同' : '差价暂无';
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
    const today=eolCalendar.format(new Date());
    const todayDate=Date.parse(today);
    const eolRows=(snapshot.eol?.items || []).flatMap(item=>{
      const entries=item.releases.filter(row=>row.released<=today)
        .map(raw=>({raw,support:eolSupport(supportDates(item,raw),todayDate)}));
      const entry=entries.find(({support})=>support.until!==null&&support.days>=0) ||
        entries.find(({support})=>support.phase==='unknown');
      if (!entry) return [];
      const {raw,support}=entry;
      return [[item.name,raw.label||raw.version,eolPhases[support.phase],
        eolDate(support.until)+(support.days>=0&&support.days<=180&&support.until!==null?' · 剩余 '+support.days+' 天':'')]];
    });
    if(eolRows.length) versions.append(table(['软件','收录版本','当前阶段','下一支持节点'],eolRows,'运维生命周期提醒'));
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
        if (item.source) {
          const isSec = /安全|CVE|USN|漏洞/i.test(item.source + ' ' + item.title);
          const isRel = /内核|版本|release/i.test(item.source);
          const tone = isSec ? 'is-red' : isRel ? 'is-amber' : 'is-neutral';
          meta.append(el('span',item.source,'radar-feed-source apple-pill ' + tone));
        }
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
    const cards=[
      ['gold','国际黄金',gold ? money(gold.usd,'USD')+' / 盎司' : '暂无',gold ? money(gold.cny/31.1035,'CNY')+' / 克 · '+stamp(gold,feeds.xau) : '日更参考价', null],
      ['fx','USD / CNY',fx ? fx.cny.toFixed(4) : '暂无',fx ? '参考汇率 · '+stamp(fx,feeds.usd) : '日更参考汇率', null],
      ...['BTC','ETH','SOL'].map(symbol=>{
        const row=tokens.find(item=>item.symbol===symbol);
        const chgVal = row && Number.isFinite(row.change) ? row.change : null;
        return [symbol,symbol,row?.usd!=null ? money(row.usd,'USD') : row?.usdt!=null ? row.usdt+' USDT' : '暂无',
          (row ? [row.source,stamp(row,feeds.crypto)].filter(Boolean).join(' · ') : '24h 行情'), chgVal];
      })
    ];
    const mHead=el('div',null,'radar-status-head');
    mHead.append(el('h2','汇率金价与行情'),el('p','定时快照 · 休市显示最近价','radar-note'));
    const strip=el('div',null,'radar-market-strip');
    strip.tabIndex=0;
    strip.setAttribute('role','region');
    strip.setAttribute('aria-label','核心行情');
    cards.forEach(([key,name,value,meta,chgVal])=>{
      const item=el('article',null,'radar-market-card');
      item.dataset.marketKey=String(key).toLowerCase();
      const top=el('div',null,'radar-market-card-top');
      const heading=el('h3');
      heading.append(marketAsset(key,name));
      top.append(heading);
      if (chgVal != null) {
        const tone = chgVal > 0 ? 'green' : chgVal < 0 ? 'red' : 'neutral';
        const pill = el('span', change(chgVal), 'apple-pill is-' + tone);
        top.append(pill);
      }
      item.append(top,el('strong',value),el('small',meta));
      strip.append(item);
    });
    const details=el('details',null,'radar-column radar-market-details');
    details.append(el('summary','展开全部加密行情与全球指数'));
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
    target.replaceChildren(mHead,strip,details);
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
    const briefActions = el('div',null,'radar-brief-actions');
    const readKey = 'dosbat-brief-read';
    let readSet = new Set();
    try { readSet = new Set(JSON.parse(localStorage.getItem(readKey) || '[]')); } catch {}
    const saveRead = () => {
      try { localStorage.setItem(readKey, JSON.stringify([...readSet].slice(-200))); } catch {}
    };
    const clearReadBtn = el('button','重置已读','radar-action radar-brief-btn');
    clearReadBtn.type = 'button';
    const copyMdBtn = el('button','复制 Markdown 简报','radar-action radar-brief-btn');
    copyMdBtn.type = 'button';
    briefActions.append(copyMdBtn, clearReadBtn);
    toolbar.append(title, briefActions);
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
          if (url && readSet.has(url)) li.classList.add('is-read');
          const marker=el('span',null,'radar-hot-dot');
          marker.setAttribute('aria-hidden','true');
          const link=anchor(url,name,'radar-hot-title');
          link.title=name;
          if (url) link.addEventListener('click', () => {
            readSet.add(url);
            li.classList.add('is-read');
            clearReadBtn.hidden = false;
            saveRead();
          });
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
    clearReadBtn.hidden = !wrapper.querySelector('li.is-read');
    clearReadBtn.addEventListener('click', () => {
      readSet.clear();
      saveRead();
      wrapper.querySelectorAll('li.is-read').forEach(node => node.classList.remove('is-read'));
      clearReadBtn.hidden = true;
    });
    copyMdBtn.addEventListener('click', async () => {
      const lines = ['# DOS/BAT 今日简报 · ' + eolCalendar.format(new Date()), ''];
      for (const [heading, , items, describe] of sections) {
        if (!items?.length) continue;
        lines.push('## ' + heading);
        for (const item of items.slice(0, 5)) {
          const [name, url] = describe(item);
          lines.push('- [' + String(name).replace(/[\[\]]/g, '') + '](' + url + ')');
        }
        lines.push('');
      }
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        copyMdBtn.textContent = '已复制 Markdown ✓';
        setTimeout(() => { copyMdBtn.textContent = '复制 Markdown 简报'; }, 1600);
      } catch {
        copyMdBtn.textContent = '无法访问剪贴板';
      }
    });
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
      .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
    const updates=feedCard('运维安全与 CVE 快讯',recent);
    updates.append(internal('tools/lifecycle/?view=ops','查看版本与安全快照'));

    const dailyBox=el('section',null,'radar-column radar-feed-card radar-60s-card');
    const dailyHead=el('div',null,'radar-60s-head');
    dailyHead.append(el('h2','每日 60 秒看世界','radar-feed-heading'));
    const dailyActions=el('div',null,'radar-60s-actions');
    const dailyExpandBtn=el('button','展开全部','radar-action radar-brief-btn');
    dailyExpandBtn.type='button';
    const dailyCopyBtn=el('button','复制简报','radar-action radar-brief-btn');
    dailyCopyBtn.type='button';
    dailyActions.append(dailyExpandBtn,dailyCopyBtn);
    dailyHead.append(dailyActions);
    const dailyMeta=el('p',null,'radar-60s-meta');
    const dailyBody=el('div',null,'radar-60s-body');
    const dailyTip=el('p',null,'radar-60s-tip');
    dailyTip.hidden=true;
    const dailyFoot=el('div',null,'radar-60s-foot');
    dailyFoot.append(el('span','免费开放 API · 每日自动更新'),anchor('https://github.com/vikiboss/60s','60s API'));
    dailyBox.append(dailyHead,dailyMeta,dailyBody,dailyTip,dailyFoot);

    let currentDaily60s = feeds.daily60s?.data || null;
    let dailyExpanded = false;
    function renderDaily60s(item) {
      currentDaily60s = item;
      if (!item || !Array.isArray(item.news) || !item.news.length) {
        dailyMeta.textContent = '正在获取今日 60 秒简报…';
        dailyBody.replaceChildren(note('正在从免费公共 API 拉取今日 15 条简报，请稍候…'));
        dailyTip.hidden = true;
        dailyExpandBtn.hidden = true;
        return;
      }
      const dateStr = item.date ? when(item.date) : eolCalendar.format(new Date());
      dailyMeta.textContent = [dateStr, item.week, item.lunar ? '农历 ' + item.lunar : ''].filter(Boolean).join(' · ');
      const list = el('ol', null, 'radar-60s-list' + (dailyExpanded ? ' is-expanded' : ''));
      for (const [idx, line] of item.news.slice(0, 15).entries()) {
        const li = el('li');
        li.append(el('span', String(idx + 1).padStart(2, '0'), 'radar-60s-num'), el('span', line, 'radar-60s-text'));
        list.append(li);
      }
      dailyBody.replaceChildren(list);
      dailyExpandBtn.hidden = item.news.length <= 6;
      dailyExpandBtn.textContent = dailyExpanded ? '收起列表' : '展开全部 ' + Math.min(15, item.news.length) + ' 条';
      if (item.tip) {
        dailyTip.textContent = '微语：' + item.tip;
        dailyTip.hidden = false;
      } else dailyTip.hidden = true;
    }
    dailyExpandBtn.addEventListener('click', () => {
      dailyExpanded = !dailyExpanded;
      renderDaily60s(currentDaily60s);
    });
    dailyCopyBtn.addEventListener('click', async () => {
      if (!currentDaily60s?.news?.length) return;
      const lines = [
        '每日 60 秒看世界 · ' + [currentDaily60s.date, currentDaily60s.week, currentDaily60s.lunar].filter(Boolean).join(' '),
        '',
        ...currentDaily60s.news.map((t, i) => (i + 1) + '、' + t)
      ];
      if (currentDaily60s.tip) lines.push('', '微语：' + currentDaily60s.tip);
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        dailyCopyBtn.textContent = '已复制 ✓';
        setTimeout(() => { dailyCopyBtn.textContent = '复制简报'; }, 1600);
      } catch {
        dailyCopyBtn.textContent = '无法复制';
      }
    });
    renderDaily60s(currentDaily60s);
    const todayStr = eolCalendar.format(new Date());
    if (!currentDaily60s || currentDaily60s.date !== todayStr || feeds.daily60s?.stale) {
      (async () => {
        for (const url of ['https://60s.viki.moe/v2/60s', 'https://60s.b23.run/v2/60s']) {
          try {
            const res = await json(url);
            const d = res?.data;
            if (Array.isArray(d?.news) && d.news.length) {
              renderDaily60s({
                date: d.date || todayStr,
                week: d.day_of_week || '',
                lunar: d.lunar_date || '',
                news: d.news.slice(0, 15).map(s => String(s).trim()).filter(Boolean),
                tip: d.tip || '',
                updated: d.updated || '',
                source: url
              });
              return;
            }
          } catch {}
        }
        if (!currentDaily60s) {
          dailyMeta.textContent = '今日简报暂不可用';
          dailyBody.replaceChildren(note('公共 API 暂时不可达，请稍后点击刷新重试。'));
        }
      })();
    }

    const pair=el('div',null,'radar-brief-pair');
    pair.append(updates,dailyBox);
    $('#radar-brief-ops-summary').replaceChildren(pair);
    feedGrid.append(official);
    target.replaceChildren(toolbar,wrapper,feedGrid);
  }
  const releasePolicies = {
    ubuntu:'https://ubuntu.com/about/release-cycle', debian:'https://www.debian.org/releases/',
    'rocky-linux':'https://docs.rockylinux.org/releases/',
    'windows-server':'https://learn.microsoft.com/en-us/windows/release-health/windows-server-release-info',
    mysql:'https://www.mysql.com/support/', nginx:'https://nginx.org/en/download.html',
    python:'https://devguide.python.org/versions/', nodejs:'https://nodejs.org/en/about/previous-releases'
  };
  const eolCalendar = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
  const dayMs = 86400000;
  function supportDates(product,row) {
    if (product.id!=='windows-server' || !row.activeUntil || !row.eol || row.activeUntil>=row.eol) return row;
    return {...row,eol:row.activeUntil,extendedUntil:row.eol,securityUntil:row.securityUntil||row.extendedUntil};
  }
  function eolSupport(row,today) {
    const regularEnd=Date.parse(row.eol);
    if (!Number.isFinite(regularEnd) && !row.ended) return {phase:'unknown',days:null,total:null,until:null};
    let start=Date.parse(row.released);
    let last=null;
    for (const [phase,value] of [['regular',row.eol],['extended',row.extendedUntil],['security',row.securityUntil]]) {
      const until=Date.parse(value);
      if (!Number.isFinite(until) || (last && until<=last.until)) continue;
      const support={phase,days:(until-today)/dayMs,total:(until-start)/dayMs,until};
      if (support.days>=0) return support;
      start=until;
      last=support;
    }
    return {...(last||{days:null,total:null,until:null}),phase:'ended'};
  }
  function eolMeter({phase,days,total}) {
    const meter=el('span',null,'radar-meter'+(phase==='ended'?' expired':days!==null&&days<=90?' urgent':''));
    let label;
    if (phase==='unknown') label='常规维护截止日期未公布';
    else if (phase==='ended') label=days===null?'全部支持已结束 · 日期未公布':'全部支持已结束 '+Math.abs(days)+' 天';
    else {
      const stage=phase==='extended'?'常规维护已结束 · 延长支持':eolPhases[phase];
      label=stage+(days===0?'今天截止':'剩余 '+days+' 天');
    }
    meter.append(el('span',label));
    if (Number.isFinite(total) && total>0 && days!==null) {
      const progress=el('progress');
      progress.max=total;
      progress.value=Math.max(0,Math.min(total,total-days));
      progress.setAttribute('aria-label',phase==='ended'?'已用最后支持阶段周期':'已用'+(phase==='security'?'扩展安全更新':eolPhases[phase])+'周期');
      meter.append(progress);
    }
    return meter;
  }
  const eolPhases = {regular:'常规维护',extended:'延长支持',security:'扩展安全更新（ESU）',ended:'生命周期结束',unknown:'日期未公布'};
  const eolCategories = {
    mysql:'数据库',redis:'数据库',mongodb:'数据库',postgresql:'数据库',mariadb:'数据库',valkey:'数据库',
    nginx:'中间件',rabbitmq:'中间件',python:'运行时',nodejs:'运行时',elasticsearch:'搜索引擎'
  };
  const eolFilters = new WeakMap();
  function eolEntries(payload,today) {
    return payload.items.filter(product=>!product.rolling).flatMap(product=>{
      const category=product.family?'操作系统':eolCategories[product.id]||'其他';
      return product.releases.filter(row=>!row.released||Date.parse(row.released)<=today).map(raw=>{
        const row=supportDates(product,raw);
        const support=eolSupport(row,today);
        const deadlines=[Date.parse(row.eol),Date.parse(row.extendedUntil),Date.parse(row.securityUntil)].filter(Number.isFinite);
        const end=support.phase!=='unknown'&&deadlines.length?Math.max(...deadlines)+dayMs:null;
        const keywords=[product.name,product.id,row.version,row.label].filter(Boolean).join(' ').toLowerCase();
        return {product,row,category,support,end,keywords};
      });
    });
  }
  function eolDate(value) {
    return value===null?'未公布':new Date(value).toISOString().slice(0,10);
  }
  function eolButton(label,cls='radar-action') {
    const button=el('button',label,cls);
    button.type='button';
    return button;
  }
  function eolRow(entry,showDetails) {
    const {product,row,category,support,end}=entry;
    const identity=el('span',null,'radar-eol-identity');
    const mark=el('span',null,'radar-eol-mark');
    const brand=product.brand||eolBrands[product.id];
    mark.setAttribute('aria-hidden','true');
    mark.append(brand?brandIcon(brand,true):product.name.slice(0,2));
    const name=el('span',null,'radar-eol-name');
    name.append(anchor(product.url,product.name),el('small',row.label||row.version,'radar-date'));
    identity.append(mark,name);
    const status=el('span',eolPhases[support.phase],'radar-eol-pill');
    status.dataset.phase=support.phase;
    const next=el('span',null,'radar-eol-end');
    const finish=el('span',null,'radar-eol-end');
    finish.append(el('strong',eolDate(end)));
    if (support.days!==null&&support.days>=0) {
      next.append(el('strong',eolDate(support.until)),el('small',support.days===0?'今天截止':'剩余 '+support.days+' 天'));
    } else next.textContent=support.phase==='ended'?'已结束':'未公布';
    const details=eolButton('详情','radar-eol-details-button');
    details.setAttribute('aria-label','查看 '+product.name+' '+(row.label||row.version)+' 的详情');
    details.addEventListener('click',()=>showDetails(entry));
    return [identity,category,status,next,row.eol||'未公布',row.extendedUntil||'暂无记录',row.securityUntil||'暂无记录',finish,details];
  }
  function eolDetails(dialog,{product,row,category,support,end},payload) {
    const heading=el('h3',product.name+' '+(row.label||row.version));
    heading.id='radar-eol-detail-title';
    const close=eolButton('关闭');
    close.addEventListener('click',()=>dialog.close());
    const header=el('div',null,'radar-eol-dialog-header');
    header.append(heading,close);
    const metadata=el('dl',null,'radar-eol-detail-list');
    for (const [label,value] of [
      ['分类',category],['发布日期',row.released||'未公布'],['积极支持截止',row.activeUntil||'未公布'],
      [product.id==='windows-server'?'主流支持截止':'常规维护截止',row.eol||'未公布'],
      ['延长支持截止',row.extendedUntil||'暂无记录'],['扩展安全更新（ESU）截止',row.securityUntil||'暂无记录'],
      ['生命周期结束',eolDate(end)]
    ]) metadata.append(el('dt',label),el('dd',value));
    const sources=el('div',null,'radar-context-links');
    sources.append(anchor(product.url,'生命周期数据'));
    const policy=row.policy||product.official||releasePolicies[product.id];
    if (policy) sources.append(anchor(policy,'厂商资料'));
    dialog.replaceChildren(header,eolMeter(support),metadata,sources);
    if(product.checkedAt&&product.checkedAt!==payload.at) {
      dialog.append(note('上次有效快照 '+when(product.checkedAt)));
    }
    dialog.showModal();
  }
  function eol(target,payload) {
    const state=eolFilters.get(target)||{query:'',category:'',phase:'',order:''};
    eolFilters.set(target,state);
    const today=Date.parse(eolCalendar.format(new Date())+'T00:00:00Z');
    const entries=eolEntries(payload,today);
    const stats=el('div',null,'radar-eol-stats');
    stats.setAttribute('role','group');
    stats.setAttribute('aria-label','按支持状态筛选');
    const cards=new Map();
    const tally={regular:0,extended:0,security:0,ended:0,unknown:0};
    entries.forEach(({support})=>tally[support.phase]++);
    for (const [phase,title,value,hint,icon] of [
      ['','全部版本',entries.length,tally.unknown?'含 '+tally.unknown+' 个日期未公布的版本':'收录的软件版本','◫'],
      ['regular',eolPhases.regular,tally.regular,'仍在常规维护期','✓'],
      ['extended',eolPhases.extended,tally.extended,'已进入延长支持期','◷'],
      ['ended',eolPhases.ended,tally.ended,'已记录的支持均已结束','!']
    ]) {
      const card=eolButton(null,'radar-eol-stat');
      card.dataset.phase=phase||'all';
      const mark=el('span',icon,'radar-eol-stat-mark');
      mark.setAttribute('aria-hidden','true');
      card.append(el('span',title,'radar-eol-stat-title'),mark,el('strong',count(value)),el('small',hint));
      card.addEventListener('click',()=>{
        phaseFilter.value=phase;
        renderTable();
      });
      cards.set(phase,card);
      stats.append(card);
    }
    const panel=el('section',null,'radar-eol-panel');
    const heading=el('h2','软件台账');
    const resultCount=el('p',null,'radar-eol-count');
    resultCount.setAttribute('role','status');
    const search=el('input');
    search.type='search';
    search.placeholder='搜索软件名称或版本';
    search.setAttribute('aria-label',search.placeholder);
    search.value=state.query;
    const category=el('select');
    category.setAttribute('aria-label','按分类筛选');
    options(category,[...new Set(entries.map(entry=>entry.category))],'全部分类');
    category.value=state.category;
    const phaseFilter=el('select');
    phaseFilter.setAttribute('aria-label','按支持状态筛选');
    options(phaseFilter,Object.keys(eolPhases),'全部状态',phase=>eolPhases[phase]);
    phaseFilter.value=state.phase;
    const filters=el('div',null,'radar-eol-filters');
    filters.append(search,category,phaseFilter);
    const extra=el('div',null,'radar-eol-extra-filters');
    for (const phase of ['unknown','security']) {
      const button=eolButton(eolPhases[phase]+' · '+count(tally[phase]));
      button.dataset.phase=phase;
      button.addEventListener('click',()=>{
        phaseFilter.value=phaseFilter.value===phase?'':phase;
        renderTable();
      });
      cards.set(phase,button);
      extra.append(button);
    }
    const header=el('div',null,'radar-eol-panel-header');
    header.append(heading,resultCount,filters,extra);
    const result=el('div');
    const dialog=el('dialog',null,'radar-eol-dialog');
    dialog.setAttribute('aria-labelledby','radar-eol-detail-title');
    const sort=eolButton('生命周期结束','radar-eol-sort');
    sort.addEventListener('click',()=>{
      state.order=state.order==='ascending'?'descending':'ascending';
      renderTable();
      sort.focus();
    });
    panel.append(header,result,dialog);
    target.replaceChildren(stats,panel,note('倒计时按北京时间计算，截止日当天仍计入支持期。Windows Server 的常规阶段对应微软主流支持。生命周期结束日为最后已记录阶段截止日的次日。延长支持和 ESU 的范围、资格与费用以厂商政策为准。'),links());
    const renderTable=()=>{
      Object.assign(state,{query:search.value,category:category.value,phase:phaseFilter.value});
      const terms=state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const rows=entries.filter(({category,support,keywords})=>
        (!state.category||category===state.category)&&(!state.phase||support.phase===state.phase)&&
        terms.every(term=>keywords.includes(term)));
      if (state.order) {
        const direction=state.order==='ascending'?1:-1;
        rows.sort((a,b)=>{
          if (a.end===b.end) return 0;
          if (a.end===null) return 1;
          if (b.end===null) return -1;
          return direction*(a.end-b.end);
        });
      } else {
        const order=({support})=>support.days===null?2:support.days<0?1:0;
        rows.sort((a,b)=>order(a)-order(b)||
          (a.support.days<0?b.support.days-a.support.days:a.support.days-b.support.days));
      }
      for (const [phase,card] of cards) card.setAttribute('aria-pressed',String(state.phase===phase));
      resultCount.textContent='匹配 '+count(rows.length)+' 个版本，共 '+count(entries.length)+' 个';
      sort.dataset.sort=state.order||'none';
      sort.textContent='生命周期结束'+(state.order==='ascending'?' ↑':state.order==='descending'?' ↓':' ↕');
      result.replaceChildren(rows.length?pagedTable(
        ['软件 / 版本','分类','当前阶段','下一支持节点','常规／主流截止','延长支持截止','ESU 截止',sort,'操作'],
        rows,entry=>eolRow(entry,selected=>eolDetails(dialog,selected,payload)),'软件生命周期台账'
      ):el('p',entries.length?'没有符合筛选条件的版本。':'暂时没有生命周期记录。','radar-eol-empty'));
    };
    search.addEventListener('input',renderTable);
    category.addEventListener('change',renderTable);
    phaseFilter.addEventListener('change',renderTable);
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
          return [name,label,row.released,row.activeUntil||'未公布',eol,
            row.securityUntil || row.extendedUntil || '暂无记录',systemDownload(product,row)];
        });
      });
      result.replaceChildren(rows.length ? table(['系统／官网','版本','发布日期','结束积极支持','标准支持／更新截止','后续支持／ESU 截止','下载'],rows,'系统版本与生命周期') : note('暂无匹配的版本。'));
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
    const intro=note('热度来自 Ollama。Q4/Q8 显示权重文件大小。显存参考按全量 GPU 加载、短上下文、单会话估算；长上下文与并发会增加占用。','https://ollama.com/search','浏览 Ollama 模型');
    intro.append(' · ',internal('tools/deals/?view=hardware','查看硬件推理估算'));
    target.replaceChildren(intro);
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

  const extraMirrorCatalog = [
    { name: '毫秒镜像 (docker.1ms.run)', url: 'https://docker.1ms.run', category: 'Docker', scope: 'cn', brand: 'docker',
      tip: '国内常用 Docker Hub 镜像加速，写入 /etc/docker/daemon.json 后重载服务生效。',
      docs: 'https://1ms.run/',
      snippet: '{\n  "registry-mirrors": [\n    "https://docker.1ms.run",\n    "https://docker.xuanyuan.me"\n  ]\n}' },
    { name: '轩辕镜像 (docker.xuanyuan.me)', url: 'https://docker.xuanyuan.me', category: 'Docker', scope: 'cn', brand: 'docker',
      tip: '支持配置 daemon.json 或通过前缀直接拉取公共镜像。',
      docs: 'https://xuanyuan.cloud/',
      snippet: 'docker pull docker.xuanyuan.me/library/nginx:alpine' },
    { name: 'DaoCloud 公开镜像', url: 'https://docker.m.daocloud.io/v2/', category: 'Docker', scope: 'cn', brand: 'daocloud',
      tip: '用镜像前缀临时拉取，无需修改 Docker 全局配置。',
      docs: 'https://github.com/DaoCloud/public-image-mirror',
      snippet: 'docker pull m.daocloud.io/docker.io/library/nginx:alpine' },
    { name: 'Docker Hub 官方', url: 'https://registry-1.docker.io/v2/', category: 'Docker', scope: 'global', brand: 'docker',
      tip: 'Docker 官方仓库。探测返回 HTTP 401 表示服务可达并发出认证挑战。',
      docs: 'https://docs.docker.com/reference/cli/docker/image/pull/',
      snippet: 'docker pull docker.io/library/hello-world:latest' },
    { name: 'GitHub Container Registry (GHCR)', url: 'https://ghcr.io', category: 'Docker', scope: 'global', brand: 'github',
      tip: '拉取 GitHub 托管的公开容器镜像。',
      docs: 'https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry',
      snippet: 'docker pull ghcr.io/OWNER/IMAGE:latest' },
    { name: 'Kubernetes 官方镜像仓库', url: 'https://registry.k8s.io', category: 'Docker', scope: 'global', brand: null,
      tip: 'Kubernetes 官方镜像仓库，国内集群可使用阿里云镜像前缀同步。',
      docs: 'https://kubernetes.io/docs/reference/setup-tools/kubeadm/kubeadm-init/',
      snippet: 'kubeadm config images list --image-repository registry.aliyuncs.com/google_containers' },
    { name: '清华 TUNA Ubuntu', url: 'https://mirrors.tuna.tsinghua.edu.cn/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: 'tuna',
      tip: 'Ubuntu 24.04 使用 DEB822 格式（/etc/apt/sources.list.d/ubuntu.sources）。',
      docs: 'https://mirrors.tuna.tsinghua.edu.cn/help/ubuntu/',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.tuna.tsinghua.edu.cn@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '阿里云 Ubuntu', url: 'https://mirrors.aliyun.com/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: 'alibabacloud',
      tip: '阿里云公网及内网 ECS 均可高速访问 Ubuntu 软件仓库。',
      docs: 'https://developer.aliyun.com/mirror/ubuntu',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.aliyun.com@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '中科大 USTC Ubuntu', url: 'https://mirrors.ustc.edu.cn/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: 'ustc',
      tip: '教育网与公网双线稳定，按系统发行版代号配置。',
      docs: 'https://mirrors.ustc.edu.cn/help/ubuntu.html',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.ustc.edu.cn@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '腾讯云 Ubuntu', url: 'https://mirrors.cloud.tencent.com/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: 'tencentcloud',
      tip: '腾讯云公网镜像源，CVM 内网可替换为 mirrors.tencentyun.com。',
      docs: 'https://mirrors.cloud.tencent.com/',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.cloud.tencent.com@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '华为云 Ubuntu', url: 'https://mirrors.huaweicloud.com/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: 'huaweicloud',
      tip: 'ARM64 架构请核对是否需要切换为 ubuntu-ports。',
      docs: 'https://mirrors.huaweicloud.com/',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.huaweicloud.com@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '北外 BFSU Ubuntu', url: 'https://mirrors.bfsu.edu.cn/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: null,
      tip: '北京外国语大学开源软件镜像站，同步频率高。',
      docs: 'https://mirrors.bfsu.edu.cn/help/ubuntu/',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.bfsu.edu.cn@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '南京大学 Ubuntu', url: 'https://mirrors.nju.edu.cn/ubuntu/', category: 'Ubuntu APT', scope: 'cn', brand: null,
      tip: '南京大学开源镜像站，支持 IPv4 / IPv6。',
      docs: 'https://mirrors.nju.edu.cn/',
      snippet: 'sudo sed -i "s@archive.ubuntu.com@mirrors.nju.edu.cn@g" /etc/apt/sources.list.d/ubuntu.sources\nsudo apt update' },
    { name: '清华 TUNA Debian', url: 'https://mirrors.tuna.tsinghua.edu.cn/debian/', category: 'Debian', scope: 'cn', brand: 'tuna',
      tip: 'Debian 12 (bookworm) 常用镜像配置，安全更新建议保留官方或同步镜像。',
      docs: 'https://mirrors.tuna.tsinghua.edu.cn/help/debian/',
      snippet: 'deb https://mirrors.tuna.tsinghua.edu.cn/debian/ bookworm main contrib non-free non-free-firmware\ndeb https://mirrors.tuna.tsinghua.edu.cn/debian-security bookworm-security main contrib non-free non-free-firmware' },
    { name: 'Debian 官方 CDN', url: 'https://deb.debian.org/debian/', category: 'Debian', scope: 'global', brand: 'debian',
      tip: 'Debian 官方 Fastly/Cloudflare CDN 自动就近路由。',
      docs: 'https://www.debian.org/mirror/list.html',
      snippet: 'deb https://deb.debian.org/debian bookworm main contrib non-free-firmware' },
    { name: '阿里云 Alpine APK', url: 'https://mirrors.aliyun.com/alpine/', category: 'Alpine', scope: 'cn', brand: 'alibabacloud',
      tip: '容器构建 Dockerfile 中最常用的 Alpine 国内加速换源命令。',
      docs: 'https://developer.aliyun.com/mirror/alpine',
      snippet: 'sed -i "s/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g" /etc/apk/repositories\napk update' },
    { name: '中科大 USTC Alpine', url: 'https://mirrors.ustc.edu.cn/alpine/', category: 'Alpine', scope: 'cn', brand: 'ustc',
      tip: '轻量容器及嵌入式设备常用的 Alpine 镜像源。',
      docs: 'https://mirrors.ustc.edu.cn/help/alpine.html',
      snippet: 'sed -i "s/dl-cdn.alpinelinux.org/mirrors.ustc.edu.cn/g" /etc/apk/repositories\napk update' },
    { name: '清华 TUNA PyPI', url: 'https://pypi.tuna.tsinghua.edu.cn/simple/', category: 'PyPI', scope: 'cn', brand: 'tuna',
      tip: 'Python pip 国内最常用镜像源，支持永久写入 pip 配置。',
      docs: 'https://mirrors.tuna.tsinghua.edu.cn/help/pypi/',
      snippet: 'pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple\n# uv 用户：export UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple' },
    { name: '阿里云 PyPI', url: 'https://mirrors.aliyun.com/pypi/simple/', category: 'PyPI', scope: 'cn', brand: 'alibabacloud',
      tip: '阿里云 PyPI 镜像，CDN 覆盖广、带宽充足。',
      docs: 'https://developer.aliyun.com/mirror/pypi',
      snippet: 'pip config set global.index-url https://mirrors.aliyun.com/pypi/simple/' },
    { name: '腾讯云 PyPI', url: 'https://mirrors.cloud.tencent.com/pypi/simple/', category: 'PyPI', scope: 'cn', brand: 'tencentcloud',
      tip: '腾讯云开源软件镜像站 PyPI 源。',
      docs: 'https://mirrors.cloud.tencent.com/',
      snippet: 'pip config set global.index-url https://mirrors.cloud.tencent.com/pypi/simple/' },
    { name: '华为云 PyPI', url: 'https://repo.huaweicloud.com/repository/pypi/simple/', category: 'PyPI', scope: 'cn', brand: 'huaweicloud',
      tip: '华为云开源镜像站 PyPI 源。',
      docs: 'https://www.huaweicloud.com/special/pypi-jingxiang.html',
      snippet: 'pip config set global.index-url https://repo.huaweicloud.com/repository/pypi/simple' },
    { name: 'PyPI 官方源', url: 'https://pypi.org/simple/', category: 'PyPI', scope: 'global', brand: 'pypi',
      tip: 'Python 官方包索引，发布新包零延迟。',
      docs: 'https://pip.pypa.io/en/stable/cli/pip_install/',
      snippet: 'python -m pip install --index-url https://pypi.org/simple requests' },
    { name: 'npmmirror 淘宝源', url: 'https://registry.npmmirror.com/', category: 'npm', scope: 'cn', brand: 'npmmirror',
      tip: '原淘宝 npm 镜像新域名，同步延迟通常在分钟级。',
      docs: 'https://npmmirror.com/',
      snippet: 'npm config set registry https://registry.npmmirror.com\n# pnpm：pnpm config set registry https://registry.npmmirror.com' },
    { name: '腾讯云 npm', url: 'https://mirrors.cloud.tencent.com/npm/', category: 'npm', scope: 'cn', brand: 'tencentcloud',
      tip: '腾讯云提供的国内 npm 镜像源。',
      docs: 'https://mirrors.cloud.tencent.com/',
      snippet: 'npm config set registry https://mirrors.cloud.tencent.com/npm/' },
    { name: 'npm 官方源', url: 'https://registry.npmjs.org/', category: 'npm', scope: 'global', brand: 'npm',
      tip: 'npm 官方仓库，发布包时请切回官方源。',
      docs: 'https://docs.npmjs.com/cli/npm-view/',
      snippet: 'npm config set registry https://registry.npmjs.org' },
    { name: '七牛云 GoProxy (goproxy.cn)', url: 'https://goproxy.cn', category: 'Go Proxy', scope: 'cn', brand: null,
      tip: '国内最稳定的 Go 模块代理，支持 Go 1.13+。',
      docs: 'https://goproxy.cn/',
      snippet: 'go env -w GO111MODULE=on\ngo env -w GOPROXY=https://goproxy.cn,direct' },
    { name: '阿里云 GoProxy', url: 'https://mirrors.aliyun.com/goproxy/', category: 'Go Proxy', scope: 'cn', brand: 'alibabacloud',
      tip: '阿里云提供的 Go 模块代理服务。',
      docs: 'https://developer.aliyun.com/mirror/goproxy',
      snippet: 'go env -w GOPROXY=https://mirrors.aliyun.com/goproxy/,direct' },
    { name: 'Go 官方 Proxy', url: 'https://proxy.golang.org', category: 'Go Proxy', scope: 'global', brand: null,
      tip: 'Go 官方模块代理，海外构建环境默认可用。',
      docs: 'https://proxy.golang.org/',
      snippet: 'go env -w GOPROXY=https://proxy.golang.org,direct' },
    { name: '阿里云 Maven', url: 'https://maven.aliyun.com/repository/public', category: 'Maven', scope: 'cn', brand: 'alibabacloud',
      tip: 'Java / Spring 项目国内最常用 Maven Central 聚合镜像。',
      docs: 'https://developer.aliyun.com/mvn/guide',
      snippet: '<mirror>\n  <id>aliyunmaven</id>\n  <mirrorOf>*</mirrorOf>\n  <name>阿里云公共仓库</name>\n  <url>https://maven.aliyun.com/repository/public</url>\n</mirror>' },
    { name: '华为云 Maven', url: 'https://repo.huaweicloud.com/repository/maven/', category: 'Maven', scope: 'cn', brand: 'huaweicloud',
      tip: '华为云公共 Maven 仓库镜像。',
      docs: 'https://mirrors.huaweicloud.com/',
      snippet: '<mirror>\n  <id>huaweicloud</id>\n  <mirrorOf>*</mirrorOf>\n  <url>https://repo.huaweicloud.com/repository/maven/</url>\n</mirror>' },
    { name: '字节跳动 Rust / Cargo (rsproxy.cn)', url: 'https://rsproxy.cn', category: 'Rust / Cargo', scope: 'cn', brand: null,
      tip: '支持 crates.io 稀疏索引与 rustup 工具链国内加速。',
      docs: 'https://rsproxy.cn/',
      snippet: '# ~/.cargo/config.toml\n[source.crates-io]\nreplace-with = "rsproxy-sparse"\n[source.rsproxy-sparse]\nregistry = "sparse+https://rsproxy.cn/index/"' },
    { name: 'GitHub Raw 官方', url: 'https://raw.githubusercontent.com', category: 'GitHub', scope: 'global', brand: 'github',
      tip: 'GitHub 原始文件直链地址。',
      docs: 'https://docs.github.com/en/repositories/working-with-files/using-files/viewing-a-file',
      snippet: 'curl -fLsS https://raw.githubusercontent.com/OWNER/REPO/main/README.md' },
    { name: 'ghfast.top 公开文件代理', url: 'https://ghfast.top/', category: 'GitHub', scope: 'third-party', brand: null,
      tip: '第三方代理仅用于下载公开仓库 Releases 或脚本，切勿传输私有 Token。',
      docs: 'https://ghfast.top/',
      snippet: 'git clone https://ghfast.top/https://github.com/OWNER/REPO.git' }
  ];

  function mirrorConfigSnippet(item, host, guide) {
    if (item.snippet) return item.snippet;
    const cat = String(item.category || '').toLowerCase();
    if (host === 'docker.m.daocloud.io') {
      return '{\n  "registry-mirrors": [\n    "https://docker.m.daocloud.io"\n  ]\n}\n# 临时拉取示例：docker pull m.daocloud.io/docker.io/library/nginx:alpine';
    }
    if (host === 'registry-1.docker.io') {
      return 'docker pull docker.io/library/hello-world:latest';
    }
    if (cat.includes('pypi') || host.includes('pypi')) {
      const idx = host === 'repo.huaweicloud.com'
        ? 'https://repo.huaweicloud.com/repository/pypi/simple'
        : 'https://' + host + '/simple';
      return 'pip config set global.index-url ' + idx + '\n# 临时使用：pip install -i ' + idx + ' requests';
    }
    if (cat.includes('npm') || host.includes('npm')) {
      return 'npm config set registry https://' + host + '\n# 验证配置：npm config get registry';
    }
    if (cat.includes('ubuntu') || /ubuntu/.test(guide?.[2] || '')) {
      return '# /etc/apt/sources.list.d/ubuntu.sources (Ubuntu 24.04)\nURIs: https://' + host + '/ubuntu/';
    }
    if (host === 'deb.debian.org') {
      return '# /etc/apt/sources.list\ndeb https://deb.debian.org/debian bookworm main contrib non-free-firmware';
    }
    if (cat.includes('maven') || host.includes('maven')) {
      const repoUrl = guide?.[2] || ('https://' + host + '/');
      return '<mirror>\n  <id>' + host.split('.')[0] + '</id>\n  <mirrorOf>central</mirrorOf>\n  <url>' + repoUrl + '</url>\n</mirror>';
    }
    return guide?.[2] || item.url;
  }

  function mirrors(target,payload) {
    const label={ok:'可达',redirect:'重定向',limited:'HTTP 异常',timeout:'超时',unreachable:'不可达',pending:'配置模板'};
    const seenKeys = new Set();
    const mergedItems = [];
    const normCat = raw => {
      const s = String(raw || '').toLowerCase();
      if (s.includes('ubuntu')) return 'ubuntu';
      if (s.includes('debian')) return 'debian';
      if (s.includes('alpine')) return 'alpine';
      if (s.includes('docker') || s.includes('容器')) return 'docker';
      if (s.includes('pypi') || s.includes('python')) return 'pypi';
      if (s.includes('npm') || s.includes('node')) return 'npm';
      if (s.includes('maven') || s.includes('java')) return 'maven';
      if (s.includes('go')) return 'go';
      if (s.includes('rust') || s.includes('cargo')) return 'rust';
      if (s.includes('github')) return 'github';
      return s;
    };
    const normKey = item => {
      try {
        const u = new URL(item.url);
        return u.hostname.toLowerCase() + '|' + normCat(item.category);
      } catch { return item.url; }
    };
    for (const item of (payload.items || [])) {
      const k = normKey(item);
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      mergedItems.push(item);
    }
    for (const extra of extraMirrorCatalog) {
      const k = normKey(extra);
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      mergedItems.push({ ...extra, state: 'pending', status: null, ms: null });
    }
    const categories=[...new Set(mergedItems.map(item=>item.category))];
    let selectedCat = target.dataset.selectedCat || '';
    if (selectedCat && !categories.includes(selectedCat)) selectedCat = '';
    let sortMode = target.dataset.sortMode || 'default';

    const header = el('div', null, 'radar-mirror-head');
    const titleBox = el('div');
    titleBox.append(
      el('h2', '镜像源连通性探测与换源配置'),
      el('p', [
        payload.region ? 'Vercel ' + payload.region + ' 节点实时 HTTP HEAD 探测' : '实时 HTTP HEAD 探测与常用国内换源配置',
        Number.isFinite(Date.parse(payload.at)) ? '采集于 ' + when(payload.at) + ' ' + hour.format(new Date(payload.at)) : '',
        '共收录 ' + mergedItems.length + ' 个镜像源'
      ].filter(Boolean).join(' · '), 'radar-note')
    );
    const actions = el('div', null, 'radar-mirror-actions');
    const sort = el('select', null, 'radar-mirror-sort');
    sort.setAttribute('aria-label', '排序方式');
    sort.append(new Option('默认分组顺序', 'default'), new Option('延迟从低到高', 'latency'));
    sort.value = sortMode;
    const runBtn = el('button', '▶ 重新探测', 'radar-mirror-run');
    runBtn.type = 'button';
    runBtn.addEventListener('click', () => render(true));
    actions.append(sort, runBtn);
    header.append(titleBox, actions);

    const pills = el('div', null, 'radar-mirror-pills');
    pills.setAttribute('role', 'group');
    pills.setAttribute('aria-label', '按镜像类型筛选');
    const pillButtons = [];
    for (const cat of ['', ...categories]) {
      const btn = el('button', cat || '全部 (' + mergedItems.length + ')', 'radar-mirror-pill');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(cat === selectedCat));
      btn.addEventListener('click', () => {
        selectedCat = cat;
        target.dataset.selectedCat = cat;
        pillButtons.forEach(([b, v]) => b.setAttribute('aria-pressed', String(v === selectedCat)));
        show();
      });
      pillButtons.push([btn, cat]);
      pills.append(btn);
    }

    const result = el('div');
    const local = el('details', null, 'radar-extra-entry');
    local.append(el('summary', '在本机测试下载速度'),
      note('在 Linux 或 macOS 终端运行命令。比较不同镜像时，请替换为各镜像上同一个文件的 HTTPS 地址。'),
      el('code', "curl -fLsS -o /dev/null -w '平均下载速度 %{speed_download} B/s\\n' https://mirrors.tuna.tsinghua.edu.cn/ubuntu/dists/noble/main/binary-amd64/Packages.xz", 'radar-mirror-example'));

    target.replaceChildren(header, pills, result, local);
    const legacyDomestic = new Set(['docker.m.daocloud.io','mirrors.tuna.tsinghua.edu.cn','mirrors.aliyun.com',
      'mirrors.ustc.edu.cn','pypi.tuna.tsinghua.edu.cn','registry.npmmirror.com','docker.1ms.run','docker.xuanyuan.me',
      'goproxy.cn','rsproxy.cn','mirrors.cloud.tencent.com','mirrors.huaweicloud.com','mirrors.bfsu.edu.cn','mirrors.nju.edu.cn','maven.aliyun.com','repo.huaweicloud.com']);

    const show = () => {
      const groups = new Map([
        ['cn', { title: '国内镜像', scopeLabel: '中国大陆', items: [] }],
        ['global', { title: '海外与官方源', scopeLabel: '官方 / 海外', items: [] }],
        ['third-party', { title: '第三方代理', scopeLabel: '第三方代理', items: [] }]
      ]);
      const items = mergedItems.filter(item => !selectedCat || item.category === selectedCat);
      if (sortMode === 'latency') items.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
      for (const item of items) {
        const host = new URL(item.url).hostname;
        const scope = item.scope || (host === 'ghfast.top' ? 'third-party' : legacyDomestic.has(host) ? 'cn' : 'global');
        (groups.get(scope) || groups.get('global')).items.push({ item, host, guide: mirrorGuides[host] });
      }
      result.replaceChildren();
      for (const { title, scopeLabel, items: groupItems } of groups.values()) {
        if (!groupItems.length) continue;
        result.append(el('h3', title + ' (' + groupItems.length + ')', 'radar-mirror-group-title'));
        const list = el('div', null, 'radar-mirror-cards');
        for (const { item, host, guide } of groupItems) {
          const card = el('article', null, 'radar-mirror-card');
          const top = el('div', null, 'radar-mirror-card-top');
          const left = el('div', null, 'radar-mirror-card-id');
          left.append(
            el('span', item.category, 'radar-mirror-cat'),
            brandLabel(item.name, item.brand ?? guide?.[0], '源'),
            el('span', '(' + scopeLabel + ')', 'radar-mirror-scope')
          );
          const right = el('div', null, 'radar-mirror-card-meta');
          const msTone = item.state === 'pending'
            ? 'neutral'
            : item.state === 'timeout' || item.state === 'unreachable' || item.ms == null
              ? 'bad' : item.ms <= 260 ? 'fast' : 'mid';
          const latencyText = item.ms == null ? (label[item.state] || '配置模板') : item.ms + ' ms';
          right.append(el('span', latencyText, 'radar-mirror-latency is-' + msTone));
          if (item.status != null) right.append(el('span', 'HTTP ' + item.status, 'radar-mirror-http'));
          const snippet = mirrorConfigSnippet(item, host, guide);
          const copyBtn = el('button', '复制换源配置', 'radar-action radar-mirror-copy');
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(snippet);
              copyBtn.textContent = '已复制 ✓';
              setTimeout(() => { copyBtn.textContent = '复制换源配置'; }, 1400);
            } catch { copyBtn.textContent = '请手动复制'; }
          });
          right.append(copyBtn);
          top.append(left, right);
          const pre = el('pre', null, 'radar-mirror-code');
          pre.append(el('code', snippet));
          card.append(top, pre);
          const tip = item.tip || guide?.[1];
          const docUrl = item.docs || guide?.[3];
          if (tip || docUrl) {
            const foot = el('div', null, 'radar-mirror-card-foot');
            if (tip) foot.append(el('span', tip));
            if (docUrl) foot.append(anchor(docUrl, '官方配置说明 →', 'radar-mirror-doc-link'));
            card.append(foot);
          }
          list.append(card);
        }
        result.append(list);
      }
      if (!items.length) result.append(note('暂无匹配的镜像源。'));
    };
    sort.addEventListener('change', () => {
      sortMode = sort.value;
      target.dataset.sortMode = sortMode;
      show();
    });
    show();
  }
  function modelLogo(name, org = '') {
    const key = (org + ' ' + name).toLowerCase();
    return [
      [/claude|anthropic/,'claude'], [/gemini|gemma|google/,'google'], [/gpt|openai/,'openai'],
      [/deepseek/,'deepseek'], [/qwen|alibaba/,'qwen'], [/minimax/,'minimax'],
      [/glm|zhipu|z\.ai|zai/,'zai'], [/kimi|moonshot/,'moonshot'], [/llama|muse|meta/,'meta'], [/grok|xai/,'xai']
    ].find(([pattern]) => pattern.test(key))?.[1];
  }

  function benchmarks(target, payload) {
    const kind = $('#radar-benchmark').value;
    const meta = {
      swe: {
        label: 'SWE-bench Verified',
        fallbackUrl: 'https://www.vals.ai/benchmarks/swebench',
        intro: '按解决率排序，统一在隔离容器与标准代理环境下评测真实 GitHub Issue 修复能力。',
        mode: 'agent'
      },
      terminal: {
        label: 'Terminal-Bench 4.0',
        fallbackUrl: 'https://www.vals.ai/benchmarks/terminal-bench-4',
        intro: '评测模型在真实命令行与运维环境中的端到端任务解决能力，反映前沿 Agent 编程水平。',
        mode: 'agent'
      },
      vals: {
        label: 'Vals Index',
        fallbackUrl: 'https://www.vals.ai/benchmarks/vals_index',
        intro: '综合多项行业与工程评测的跨领域总分榜单，同时附单题参考调用成本。',
        mode: 'vals'
      },
      swelive: {
        label: 'SWE-bench-Live',
        fallbackUrl: 'https://swe-bench-live.github.io/',
        intro: '持续纳入最新开源仓库真实 Issue 的防污染动态编程榜（Lite 集合）。',
        mode: 'agent'
      },
      live: {
        label: 'LiveBench 2.0',
        fallbackUrl: 'https://livebench.ai/',
        intro: '按官方权重计算各任务套件的综合分，表中另列编程单项。',
        mode: 'live'
      }
    }[kind] || { label: '模型能力榜', fallbackUrl: 'https://www.vals.ai/benchmarks/swebench', intro: '', mode: 'agent' };
    const board = payload[kind];
    target.replaceChildren();
    if (!board || !Array.isArray(board.items) || !board.items.length) {
      target.append(note('该榜单暂无快照。', meta.fallbackUrl, '查看官方榜单'));
      return;
    }
    const release = board.release?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    target.append(note(meta.intro + (release ? ' 榜单截至 ' + release + '。' : '') + ' 本站同步于 ' + when(board.at) + '。',
      board.url || meta.fallbackUrl, '查看官方榜单'));
    const score = (value,suffix='') => Number.isFinite(value) ? value.toFixed(1)+suffix : '未公布';
    const columns = meta.mode === 'agent'
      ? ['排名','模型','解决率与评测环境']
      : meta.mode === 'vals'
        ? ['排名','模型','综合得分','单题参考成本']
        : ['排名','模型','综合分','编程分'];
    const rows = board.items.map((item,index) => {
      if (meta.mode === 'agent') {
        const marks = el('span',null,'radar-score-context');
        const parts = [meta.label, item.agent || '标准代理', item.detail, item.cost ? '成本 ' + item.cost : '', item.date || release].filter(Boolean);
        marks.append(el('strong',score(item.score,'%')), el('small',parts.join(' · ')));
        return [index+1,brandLabel(item.name,modelLogo(item.name,item.org),'AI'),marks];
      }
      if (meta.mode === 'vals') {
        return [index+1,brandLabel(item.name,modelLogo(item.name,item.org),'AI'),score(item.score,'%'),item.cost || '—'];
      }
      return [index+1,brandLabel(item.name,modelLogo(item.name,item.org),'AI'),score(item.score),score(item.coding)];
    });
    target.append(table(columns,rows,meta.label,meta.mode==='agent'?[0]:[0,2,3]));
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
      internal('tools/ai/?view=local-models','查看 Ollama 模型与显存估算'),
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
    const rows = matches.map(item => {
      const service=el('span',null,'radar-port-service');
      service.append(item.url ? anchor(item.url,item.name) : item.name,el('small',item.protocol,'radar-port-mobile-protocol'));
      const actions=el('div',null,'radar-port-actions');
      const ssCmd='ss -tulnp | grep :' + item.port;
      const ssBtn=el('button','复制 ss','radar-action radar-ss-btn');
      ssBtn.type='button';
      ssBtn.title=ssCmd;
      ssBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(ssCmd);
          ssBtn.textContent='已复制';
          setTimeout(() => { ssBtn.textContent='复制 ss'; }, 1400);
        } catch { ssBtn.textContent='复制失败'; }
      });
      actions.append(ssBtn, rowDetails('加固建议',el('span',item.hardening||'暂无加固建议记录')));
      return [
      el('code',item.port,'radar-port-number'),
      service,
      el('span',item.protocol,'radar-port-chip'),
      el('span',item.exposure,'radar-port-chip'+(isRestricted(item)?' radar-port-restricted':'')),
      actions
      ];
    });
    const portTable=table(['端口','服务','协议','暴露建议','操作'],rows,'端口速查',[0]);
    portTable.classList.add('radar-port-table');
    target.append(portTable);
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
      const promotions = offers.length ? el('div',null,'radar-domain-promotions') : '暂无促销记录';
      for (const offer of offers) {
        const line = el('div');
        if (offer.label) line.append(el('strong',offer.label + ' '));
        line.append(termPrice(offer.amount,offer.years),el('small',offer.terms));
        promotions.append(line);
      }
      const paymentLabel = '支付宝 ' + item.alipay + ' · 微信 ' + item.wechat;
      const payment = item.paymentUrl ? anchor(item.paymentUrl,paymentLabel) : paymentLabel;
      return [source,termPrice(quote?.register,quote?.registerYears),termPrice(quote?.renew,quote?.renewYears),
        promotions, quote?.minYears ? quote.minYears + ' 年' : '待核实', payment, quote ? when(quote.at) : '待核价'];
    });
    target.replaceChildren(note((hasRate ? '换算为估算值，保留注册商原币报价。汇率日期 ' + when(payload.fx.fxAt) + '。' : '汇率暂不可用，以下显示注册商原币报价。') + ' 多年总价对应标注的完整期限，结算金额以注册商为准。'),
      table(['注册商','普通首注价','标准续费价','促销与条件','最低购买年限','支付方式','核价日期'],rows,'.'+suffix+' 域名比价',[1,2]));
    target.lastElementChild.classList.add('radar-domain-table');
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
    const track = $('input[name=radar-rank-track]:checked')?.value;
    if (track && track!=='all') query.set('track',track);
    if ($('#radar-rank-docker')?.checked) query.set('docker','1');
    if ($('#radar-rank-license')?.checked) query.set('license','permissive');
    return 'rank:'+query;
  }
  const endpoint = name => name.startsWith('rank:') ? api + 'ai-rank?' + name.slice(5)
    : name==='mirrors' ? api + name
    : new URL((name === 'systems' ? 'eol' : ['cli','alternatives'].includes(name) ? 'toolbox' : name) + '.json',data);
  const updated = $('#radar-updated');
  const refresher = $('#radar-refresh');
  const hour = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
  refresher?.addEventListener('click',() => render(true));
  function render(force = false) {
    if (['cron','raid','cidr','chmod','transfer'].includes(active)) {
      updated.removeAttribute('title');
      updated.removeAttribute('datetime');
      updated.textContent='浏览器本地计算';
      if (refresher) refresher.hidden=true;
      return;
    }
    if (section === 'probe' || section === 'dev' || section === 'electric' || section === 'util' || section === 'finance') {
      updated.removeAttribute('title');
      updated.removeAttribute('datetime');
      updated.textContent = section === 'dev' ? '浏览器本地运算' : section === 'electric' ? '电工核算 & 公共 API' : section === 'util' ? '公共 API 实时查询' : section === 'finance' ? '纯前端财税运算' : '纯前端实时探测';
      if (refresher) refresher.hidden=true;
      return;
    }
    const name = key();
    refresher.hidden=false;
    const target = $('[data-output=' + active + ']');
    if (force) state.delete(name);
    const current = state.get(name);
    if (current) {
      target.removeAttribute('aria-busy');
      refresher.disabled=false;
      const at=current.payload?.at;
      updated.removeAttribute('datetime');
      if (typeof at==='string'&&at.includes('T')&&!Number.isNaN(Date.parse(at))) {
        updated.dateTime=at; updated.textContent='采集于 '+when(at)+' '+hour.format(new Date(at)); updated.title='北京时间';
      } else { updated.textContent=at?'资料核对于 '+when(at):'暂无快照时间'; updated.removeAttribute('title'); }
      try {
        if (current.error) {
          if (active === 'mirrors') {
            mirrors(target, { items: [], region: '离线配置模式（等待实时探测接口）', at: '' });
            return;
          }
          throw current.error;
        }
        renderers[active](target,current.payload);
      } catch { message(target,'这个板块暂不可用。',() => render(true)); }
      return;
    }
    if (!pending.has(name)) {
      const feed = name.startsWith('rank:')
        ? Promise.all([
            json(endpoint(name)).catch(() =>
              json(new URL('briefing.json',data)).then(brief => {
                const raw = brief?.feeds?.briefing?.data?.github;
                if (!Array.isArray(raw) || !raw.length) throw Error('Missing GitHub snapshot');
                const period = new URLSearchParams(name.slice(5)).get('period') || 'daily';
                const items = period === 'total'
                  ? [...raw].sort((a,b) => (b.stars || 0) - (a.stars || 0))
                  : raw;
                return { at: brief.feeds.briefing.at || brief.at || '', period, source: 'snapshot', items };
              })
            ),
            rankTranslationSnapshot ||= json(new URL('rank-zh.json',data)).catch(()=>({}))
          ]).then(([result,translations])=>({...result,translations}))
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
  const viewToolbar = $('[data-view-toolbar]');
  function readRadarView() {
    const requested = new URLSearchParams(location.search).get('view');
    const selected = viewButtons.some(button=>button.dataset.view===requested) ? requested : null;
    active=selected || firstView;
    if (!['resources','toolbox'].includes(section)) {
      if (typeof CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
        root.dispatchEvent(new CustomEvent('dosbat:tool-view',{detail:active}));
      }
      try {
        const key='dosbat-tools-recent-v1';
        const saved=JSON.parse(localStorage.getItem(key)||'[]');
        const id=section+':'+active;
        const rest=Array.isArray(saved)?saved.filter(value=>value!==id):[];
        localStorage.setItem(key,JSON.stringify([id,...rest].slice(0,6)));
      } catch { /* Local history is optional. */ }
    }
    viewButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.view===active)));
    panes.forEach(pane=>{pane.hidden=pane.dataset.viewPane!==active;});
    if (viewToolbar) viewToolbar.hidden=viewToolbar.dataset.viewToolbar!==active;
    const currencySlot = viewToolbar && !viewToolbar.hidden
      ? viewToolbar : $('[data-view-pane=' + active + '] [data-currency-slot]');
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
  root.querySelectorAll('[data-port-example]').forEach(button=>button.addEventListener('click',()=>{
    $('#radar-port-query').value=button.dataset.portExample;
    render();
  }));
  $('#radar-port-clear')?.addEventListener('click',()=>{
    for (const id of ['query','protocol','exposure']) $('#radar-port-'+id).value='';
    render();
    $('#radar-port-query').focus();
  });
  ['protocol','exposure'].forEach(filter=>$('#radar-port-'+filter)?.addEventListener('change',()=>render()));
  root.querySelectorAll('input[name=radar-rank-track], #radar-rank-docker, #radar-rank-license')
    .forEach(input=>input.addEventListener('change',()=>render()));
  ['rank-query','model-query'].forEach(id => $('#radar-' + id)?.addEventListener('input',() => render()));
  window.addEventListener('popstate',readRadarView);
  readRadarView();
})();

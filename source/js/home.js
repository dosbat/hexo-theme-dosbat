(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const phone = matchMedia('(max-width: 760px)');
  const uptime = $('#motd-uptime');
  function updateUptime() {
    if (!uptime) return;
    const since = new Date(uptime.dataset.since).getTime();
    if (!Number.isFinite(since)) return;
    const minutes = Math.floor(Math.max(0, Date.now() - since) / 60000);
    uptime.textContent = Math.floor(minutes / 1440) + ' days, ' + String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  }
  updateUptime();
  if (uptime) setInterval(updateUptime, 60000);
  const login = $('#motd-login');
  if (login) { login.replaceChildren(); login.append('Last login: ' + new Date().toLocaleString(), document.createElement('br'), 'from ' + location.host); }
  const motdShell = $('[data-motd-shell]');
  if (motdShell) {
    const toggle = motdShell.querySelector('.terminal-toggle');
    const key = 'dosbat:mobile-terminal';
    let expanded = false;
    try { expanded = localStorage.getItem(key) === 'open'; } catch {}
    function renderTerminal() {
      toggle.hidden = !phone.matches;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.querySelector('span').textContent = expanded ? '收起' : '展开';
      motdShell.toggleAttribute('data-collapsed', phone.matches && !expanded);
    }
    toggle.addEventListener('click', () => {
      expanded = !expanded;
      try { localStorage.setItem(key, expanded ? 'open' : 'closed'); } catch {}
      renderTerminal();
    });
    phone.addEventListener('change', renderTerminal);
    renderTerminal();
    const tabs = [...motdShell.querySelectorAll('[data-motd-tab]')];
    const panes = [...motdShell.querySelectorAll('[data-motd-pane]')];
    tabs.forEach(tab => tab.addEventListener('click', () => {
      const target = tab.dataset.motdTab;
      tabs.forEach(item => item.setAttribute('aria-selected', String(item === tab)));
      panes.forEach(pane => { pane.hidden = pane.dataset.motdPane !== target; });
    }));
    const cliForm = $('#motd-cli-form');
    const cliInput = $('#motd-cli-input');
    const cliOutput = $('#motd-cli-output');
    const cliWrap = motdShell.querySelector('[data-motd-meta]');
    if (cliForm && cliInput && cliOutput && cliWrap) {
      let meta = {};
      try { meta = JSON.parse(cliWrap.dataset.motdMeta || '{}'); } catch { meta = {}; }
      const printLines = lines => {
        cliOutput.replaceChildren();
        for (const entry of lines) {
          const line = document.createElement('div');
          if (typeof entry === 'string') line.textContent = entry;
          else if (entry.href) {
            const link = document.createElement('a');
            link.href = entry.href;
            link.textContent = entry.text;
            line.append(link);
          }
          cliOutput.append(line);
        }
        cliOutput.hidden = !lines.length;
      };
      const commands = [];
      let position = 0;
      let draft = '';
      cliInput.addEventListener('keydown', event => {
        if (event.isComposing || !commands.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        if (position === commands.length) draft = cliInput.value;
        const step = event.key === 'ArrowUp' ? -1 : 1;
        position = Math.max(0, Math.min(position + step, commands.length));
        cliInput.value = commands[position] ?? draft;
        const end = cliInput.value.length;
        cliInput.setSelectionRange(end, end);
      });
      cliForm.addEventListener('submit', event => {
        event.preventDefault();
        const raw = cliInput.value.trim();
        cliInput.value = '';
        if (!raw) return;
        if (commands.at(-1) !== raw) commands.push(raw);
        if (commands.length > 30) commands.shift();
        position = commands.length;
        draft = '';
        const [cmd, ...rest] = raw.split(/\s+/);
        const arg = rest.join(' ').trim();
        const low = cmd.toLowerCase();
        if (low === 'clear') { printLines([]); return; }
        if (low === 'help') {
          printLines([
            '可用命令: help | status | ls | tags | about | search <关键词> | clear'
          ]);
          return;
        }
        if (low === 'status') {
          printLines([
            'POSTS: ' + (meta.posts ?? 0) + '  |  TAGS: ' + (meta.tags ?? 0) + '  |  UPTIME: ' + ($('#motd-uptime')?.textContent || '—'),
            meta.latest ? 'LATEST: [' + meta.latest.date + '] ' + meta.latest.title : 'LATEST: 暂无文章'
          ]);
          return;
        }
        if (low === 'ls') {
          const items = (meta.recent || []).slice(0, 5).map(item => ({ text: item.date + '  ' + item.title, href: item.url }));
          printLines(items.length ? items : ['(empty)']);
          return;
        }
        if (low === 'tags') {
          const items = (meta.topTags || []).map(item => '#' + item.name + '(' + item.count + ')').join('  ');
          printLines([items || '(none)', { text: '→ 查看全部标签', href: meta.tagsUrl || '/tags/' }]);
          return;
        }
        if (low === 'about') {
          printLines([{ text: '→ 打开「关于本站」', href: meta.aboutUrl || '/about/' }]);
          return;
        }
        if (low === 'search') {
          if (document.body.dataset.searchEnabled !== 'false') {
            document.dispatchEvent(new CustomEvent('dosbat:open-search', {detail:arg}));
          }
          else printLines(['当前站点未启用搜索。']);
          return;
        }
        printLines(['bash: ' + cmd + ': command not found (输入 help 查看可用命令)']);
      });
    }
  }

  /* Expandable home tag cloud */
  const cloudExpand = $('#cloud-expand');
  if (cloudExpand) {
    const extraTags = all('#home-cloud-tags [data-extra-tag]');
    cloudExpand.addEventListener('click', () => {
      const expanded = cloudExpand.getAttribute('aria-expanded') === 'true';
      extraTags.forEach(tag => { tag.hidden = expanded; });
      cloudExpand.setAttribute('aria-expanded', String(!expanded));
      cloudExpand.textContent = expanded ? '展开更多标签 (+' + extraTags.length + ')' : '收起标签';
    });
  }
})();

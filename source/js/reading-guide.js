(() => {
  const actions = document.getElementById('guide-actions');
  if (!actions) return;
  const sidebar = document.querySelector('.reading .related');
  const mobile = document.getElementById('guide-mobile');
  function positionActions() {
    const parent = sidebar && getComputedStyle(sidebar).display !== 'none' ? sidebar : mobile;
    if (actions.parentNode !== parent) parent.prepend(actions);
  }
  positionActions();
  window.addEventListener('resize', positionActions);
  const save = document.getElementById('guide-save');
  const message = actions.querySelector('small');
  const key = 'dosbat:article:' + location.pathname;
  function saved(active) {
    save.setAttribute('aria-pressed', String(active));
    save.querySelector('span').textContent = active ? '已收藏' : '收藏文章';
  }
  function syncSave() {
    try { saved(!!localStorage.getItem(key)); } catch {}
  }
  syncSave();
  window.addEventListener('dosbat:saved',syncSave);
  window.addEventListener('storage',syncSave);
  save.onclick = () => {
    const active = save.getAttribute('aria-pressed') !== 'true';
    try {
      if (active) localStorage.setItem(key, document.title);
      else localStorage.removeItem(key);
      saved(active);
      message.textContent = active ? '已保存在本机浏览器' : '已取消收藏';
    } catch { message.textContent = '浏览器未允许本地存储'; }
  };
  document.getElementById('guide-copy').onclick = () => document.querySelector('[data-copy-article]').click();
  document.getElementById('guide-print').onclick = () => window.print();

  const resume = document.getElementById('guide-resume');
  const headings = [...document.querySelectorAll('#guide-body :is(h1,h2,h3,h4,h5,h6)[id]')];
  if (headings.length < 2) {
    document.querySelectorAll('#guide-body > p, #guide-body > .code-window').forEach((node,i) => {
      if (!node.id) node.id = 'guide-part-' + i;
      headings.push(node);
    });
    headings.sort((a,b) => a===b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  const progressKey = key + ':heading';
  try {
    const id = localStorage.getItem(progressKey);
    const last = headings.find(h => h.id === id);
    if (last && !location.hash) {
      resume.href = '#' + id;
      resume.textContent = last.matches('p,.code-window') ? '继续上次阅读' : '继续阅读 · ' + last.textContent.slice(0,60);
      resume.hidden = false;
    }
  } catch {}
  window.addEventListener('pagehide', () => {
    if (resume.dataset.forgotten) return;
    const last = headings.filter(h => h.getBoundingClientRect().top < innerHeight * .4).pop();
    try {
      if (scrollY + innerHeight >= document.documentElement.scrollHeight - 50) localStorage.removeItem(progressKey);
      else if (last) localStorage.setItem(progressKey, last.id);
    } catch {}
  });

  const dialog = document.createElement('dialog');
  dialog.className = 'guide-full paper';
  dialog.setAttribute('aria-label', '全屏代码');
  document.body.append(dialog);
  function iconButton(button, label, path) {
    button.classList.add('code-icon');
    button.title = label;
    button.setAttribute('aria-label',label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const line = document.createElementNS(svg.namespaceURI,'path');
    line.setAttribute('d',path);
    svg.append(line);
    button.replaceChildren(svg);
  }
  const maximize = 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4';
  const minimize = 'M4 8h4V4m12 4h-4V4M4 16h4v4m12-4h-4v4';
  for (const box of document.querySelectorAll('.paper .prose .code-window')) {
    const copy = box.querySelector('.code-copy');
    if (!copy) continue;
    const makeButton = label => {
      const button = document.createElement('button');
      button.className = 'code-control';
      button.type = 'button';
      button.textContent = label;
      copy.before(button);
      return button;
    };
    if (!box.querySelector('[aria-pressed]')) {
      const wrap = makeButton('自动换行');
      wrap.setAttribute('aria-pressed','false');
      wrap.onclick = () => wrap.setAttribute('aria-pressed', String(box.classList.toggle('code-wrap')));

    }
    if (/^(TEXT|PLAINTEXT)$/i.test(box.querySelector('.code-language')?.textContent.trim()))
      box.querySelector('[aria-pressed="false"]')?.click();
    iconButton(box.querySelector('[aria-pressed]'),'自动换行','M3 5h18M3 10h14a4 4 0 0 1 0 8h-5m3-3-3 3 3 3M3 16h4');
    const expand = makeButton('全屏');
    iconButton(expand,'全屏',maximize);
    expand.onclick = () => {
      if (dialog.open) return dialog.close();
      const slot = document.createElement('div');
      slot.style.height = box.offsetHeight + 'px';
      box.replaceWith(slot);
      const content = document.createElement('div'); content.className = 'prose'; content.append(box); dialog.replaceChildren(content);
      iconButton(expand,'退出全屏',minimize);
      dialog.onclose = () => {
        slot.replaceWith(box);
        iconButton(expand,'全屏',maximize);
        expand.focus({preventScroll:true});
      };
      dialog.showModal();
      expand.focus();
    };
  }
})();


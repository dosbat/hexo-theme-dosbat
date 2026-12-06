(() => {
  'use strict';
  const { toolsTarget, toolsBase, toolsGroup } = document.currentScript.dataset;
  const current = new URL(location.href);
  const view = current.searchParams.get('view');
  const tab = current.searchParams.get('tab');
  const group = toolsGroup === 'root' && ['ops','price','ai'].includes(tab) ? tab : toolsGroup;
  const byView = {
    ops: { cron:'tools/calc/', raid:'tools/calc/', cidr:'tools/calc/', ports:'tools/ports/',
      dns:'tools/net/', mirrors:'tools/net/', cli:'favorites/software/', alternatives:'favorites/software/' },
    price: { models:'tools/ai/', 'free-api':'tools/ai/' },
    ai: { hardware:'tools/deals/' }
  };
  const defaults = { ops:'tools/lifecycle/', price:'tools/deals/', ai:'tools/ai/' };
  const routes = byView[group];
  const relative = routes && Object.hasOwn(routes,view) ? routes[view] : toolsTarget ? defaults[group] : null;
  if (!relative && !toolsTarget) return;
  const target = relative ? new URL(relative,new URL(toolsBase,current)) : new URL(toolsTarget,current);
  current.searchParams.delete('tab');
  if (group === 'mirrors' || relative === 'tools/net/') current.searchParams.delete('view');
  if (group === 'price' && view === 'free-api') {
    current.searchParams.set('view','models');
    if (!current.hash) current.hash = 'radar-free-api';
  }
  if (group === 'ops' && !view) current.searchParams.set('view','eol');
  target.search = current.search;
  target.hash = current.hash;
  if (target.href !== location.href) location.replace(target.href);
})();

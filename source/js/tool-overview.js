(() => {
  const input = document.querySelector('#tool-overview-query');
  const groups = [...document.querySelectorAll('.tool-overview .tool-menu-group')];
  input.addEventListener('input', () => {
    const words = input.value.trim().toLowerCase().split(/\s+/);
    let count = 0;
    for (const group of groups) {
      const links = [...group.querySelectorAll('a[data-tool-terms]')];
      for (const link of links) {
        const terms = (link.textContent+' '+link.dataset.toolTerms).toLowerCase();
        link.hidden = !words.every(word=>terms.includes(word));
        if (!link.hidden) count++;
      }
      group.hidden = links.every(link=>link.hidden);
    }
    document.querySelector('#tool-overview-result').textContent = count ? '找到 '+count+' 项工具' : '暂无匹配工具';
  });
})();

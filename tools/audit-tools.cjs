'use strict';
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.DOSBAT_PLAYWRIGHT_MODULE || 'playwright-core');
const start=new URL(process.argv[2] || 'http://127.0.0.1:4001/tools/');
const out=path.resolve(process.argv[3] || 'dosbat-tools-audit');
async function main() {
  fs.mkdirSync(out,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.DOSBAT_BROWSER_PATH || undefined});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    if(process.env.DOSBAT_AUDIT_PUBLIC_API==='1') {
      await page.route('http://127.0.0.1:8787/api/**',async route=>{
        const request=new URL(route.request().url());
        if(!['/api/ai-rank','/api/mirrors'].includes(request.pathname)) return route.abort();
        const upstream=new URL(request.pathname+request.search,'https://api.dosbat.com');
        try {
          const response=await route.fetch({url:upstream.href,headers:{Origin:'https://dosbat.com'},timeout:15000});
          await route.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':start.origin}});
        } catch { await route.abort(); }
      });
    }
    await page.goto(start.href,{waitUntil:'domcontentloaded'});
    await page.locator('#tools-menu summary').click();
    await page.screenshot({path:path.join(out,'desktop-menu.png')});
    const routes=await page.locator('#tools-menu .tool-mega-col a').evaluateAll(links=>{
      const seen=new Set();
      return links.map(a=>{const u=new URL(a.href);return [u.origin+u.pathname,a.textContent.trim()];})
        .filter(([href])=>!seen.has(href)&&(seen.add(href),true));
    });
    const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await mobile.goto(start.href,{waitUntil:'domcontentloaded'});
    await mobile.waitForLoadState('load');
    await mobile.locator('#menu-toggle').click();
    await mobile.locator('.mobile-tools summary').click();
    await mobile.screenshot({path:path.join(out,'mobile-menu.png')});
    await mobile.close();
    const rows=[];
    async function capture(url,label,view,variant) {
      const response=await page.goto(url.href,{waitUntil:'domcontentloaded'});
      if(!response?.ok()) throw Error(url.href+' HTTP '+response?.status());
      const content=page.locator('.radar,.tool-overview');
      await content.waitFor();
      await page.waitForFunction(()=>!document.querySelector('[data-view-pane]:not([hidden]) [aria-busy=true]'),{},{timeout:18000});
      if(variant) {
        const [selector,value,type]=variant;
        if(type==='radio') await page.locator('label:has('+selector+'[value="'+value+'"])').click();
        else await page.locator(selector).selectOption(value);
        await page.waitForFunction(()=>!document.querySelector('[data-view-pane]:not([hidden]) [aria-busy=true]'),{},{timeout:18000});
      }
      const body=await content.innerText();
      const collapsed=await content.locator('details:not([open])').evaluateAll(nodes=>nodes.map(node=>
        node.textContent.replace(/\s+/g,' ').trim()).filter(Boolean));
      const fullText=[body,...collapsed].join('\n');
      const key=url.pathname.split('/').filter(Boolean).join('-')+(view?'-'+view:'')+(variant?'-'+variant[1]:'');
      const png=await page.screenshot({path:path.join(out,key+'.png'),fullPage:true,animations:'disabled'});
      const bytes=Buffer.byteLength(fullText);
      fs.writeFileSync(path.join(out,key+'.txt'),url.href+'\n'+body+
        (collapsed.length?'\n\n折叠区域\n'+collapsed.join('\n'):'')+'\n');
      rows.push({label,url:url.href,file:key+'.png',text:key+'.txt',bytes,imageBytes:png.length,thin:bytes<1500,heavy:png.length>1000000,internal:Boolean(view)});
    }
    for (const [route,label] of routes) {
      const url=new URL(route);
      await capture(url,label);
      const views=await page.locator('.radar [data-view]').evaluateAll(links=>links.map(a=>[a.dataset.view,a.textContent.trim()]));
      for(const [view,title] of views) { url.searchParams.set('view',view); await capture(url,title,view); }
      const secondary=[
        ['domains','#radar-domain-suffix'],['prices','input[name=radar-app]','radio'],
        ['rank','#radar-period'],['benchmarks','#radar-benchmark']
      ];
      for(const [view,selector,type] of secondary) {
        if(!views.some(([key])=>key===view)) continue;
        url.searchParams.set('view',view);
        await page.goto(url.href,{waitUntil:'domcontentloaded'});
        const choices=await page.locator(type==='radio'?selector:selector+' option').evaluateAll(nodes=>nodes
          .filter(node=>!node.checked&&!node.selected).map(node=>[node.value,node.tagName==='OPTION'?node.text:node.parentElement.textContent.trim()]));
        for(const [value,title] of choices) await capture(url,title,view,[selector,value,type]);
      }
    }
    const totals=new Map();
    for(const row of rows) {
      const route=new URL(row.url).pathname;
      if(!totals.has(route)) totals.set(route,new Set());
      const content=fs.readFileSync(path.join(out,row.text),'utf8').split('\n').slice(1);
      for(const line of content) if(line.trim()) totals.get(route).add(line.trim());
    }
    for(const row of rows) {
      if(row.internal)continue;
      row.routeBytes=Buffer.byteLength([...totals.get(new URL(row.url).pathname)].join('\n'));
      row.thin=row.routeBytes<1500;
    }
    const flags=rows.filter(row=>row.heavy || (row.thin&&!row.internal));
    for (const row of flags) row.reviewOnly=row.thin && !row.heavy && new URL(row.url).pathname.endsWith('/tools/');
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({at:new Date().toISOString(),pages:rows,flags},null,2));
    console.log(rows.length+' snapshots, '+flags.length+' items for review.');
    for(const row of flags) console.log(row.file,row.thin?'thin':'',row.heavy?'heavy':'',row.reviewOnly?'directory':'');
    if(process.argv.includes('--strict') && flags.some(row=>!row.reviewOnly)) process.exitCode=1;
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});

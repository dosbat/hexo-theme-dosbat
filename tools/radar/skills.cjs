'use strict';
const { getJson, previous, save, run }=require('./shared.cjs');
const chinese=require('./skills-zh.json');
const sorts=['trending','downloads','stars'];
const identifier=/^[a-z0-9][a-z0-9_-]*$/i;

async function collect(sort,at) {
  const query=new URLSearchParams({sort,limit:'20'});
  const data=await getJson('https://clawhub.ai/api/v1/skills?'+query);
  if(!Array.isArray(data.items)) throw Error('Invalid ClawHub response');
  const unique=new Map();
  for(const row of data.items) {
    if(!identifier.test(row.ownerHandle || '') || !identifier.test(row.slug || '')) continue;
    const id=row.ownerHandle+'/'+row.slug;
    if(unique.has(id)) continue;
    const value=key=>Number.isSafeInteger(row.stats?.[key]) && row.stats[key]>=0 ? row.stats[key] : null;
    const summary=typeof row.summary==='string' ? row.summary.trim().slice(0,550) : '';
    const summaryZh=chinese[id] || (/\p{Script=Han}/u.test(summary) && !/\b[a-z]{5,}\b/i.test(summary) ? summary : null);
    unique.set(id,{id,name:row.displayName || row.slug,url:'https://clawhub.ai/'+id,summaryZh,
      downloads:value('downloads'),stars:value('stars')});
  }
  if(!unique.size) throw Error('Empty ClawHub '+sort+' leaderboard');
  return {at,items:[...unique.values()]};
}

run(async()=>{
  const prior=await previous('skills.json'), at=new Date().toISOString();
  const results=await Promise.allSettled(sorts.map(sort=>collect(sort,at)));
  if(!results.some(result=>result.status==='fulfilled')) throw Error('ClawHub unavailable, keeping previous snapshot');
  const boards=Object.fromEntries(sorts.map((sort,index)=>[sort,results[index].value || prior.boards?.[sort] || null]));
  await save('skills.json',{at,boards});
});

const { request, previous, save, run } = require('./shared.cjs');

const models = [
  ['qwen4','Qwen 4',['35b']],
  ['qwen3.8','Qwen 3.8',['27b']],
  ['gemma4','Gemma 4',['e2b','e4b','12b','26b','31b']],
  ['qwen3-coder','Qwen 3 Coder',['30b']],
  ['deepseek-r1','DeepSeek R1',['7b','8b','14b','32b','70b']],
  ['qwen3','Qwen 3',['4b','8b','14b','32b']],
  ['llama3.1','Llama 3.1',['8b','70b']]
];
function parseTags(html, id, variants) {
  const tags=new Map();
  for(const match of html.matchAll(/href="\/library\/([^":]+):([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    if(match[1]!==id) continue;
    const tag=match[2];
    const found=tag.match(/(?:^|-)(e?\d+(?:\.\d+)?b)(?:-|$)/i);
    const size=match[3].replace(/<[^>]+>/g,' ').match(/(\d+(?:\.\d+)?)\s*(GB|MB)\b/i);
    const quant=tag.match(/(?:^|-)q([48])(?:_|-|$)/i);
    if(!found||!variants.includes(found[1].toLowerCase())||!size||!quant) continue;
    const parameter=found[1].toLowerCase();
    const precision=Number(quant[1]);
    if(precision===4&&!/q4_k_m\b/i.test(tag)||precision===8&&!/q8_0\b/i.test(tag)) continue;
    if(!tags.has(parameter+':'+precision)) tags.set(parameter+':'+precision,{
      tag, gb:Number(size[1])*(size[2].toUpperCase()==='MB'?0.001:1)
    });
  }
  return variants.flatMap(parameters=>{
    const q4=tags.get(parameters+':4')||null, q8=tags.get(parameters+':8')||null;
    return q4||q8?[{parameters,q4,q8}]:[];
  });
}
async function main() {
  const prior=await previous('local-models.json');
  const at=new Date().toISOString();
  const results=await Promise.allSettled(models.map(async ([id,name,variants])=>{
    const url='https://ollama.com/library/'+id+'/tags';
    const html=await (await request(url)).text();
    const rows=parseTags(html,id,variants);
    if(!rows.length) throw Error('No documented tags for '+id);
    const pulls=html.match(/<span[^>]*>\s*([\d.,]+[KMB]?)\s*<\/span>\s*<span[^>]*>\s*(?:&nbsp;|\s)*Downloads\s*<\/span>/i)?.[1] || html.match(/x-test-pull-count[^>]*>\s*([\d.,]+[KMB]?)/i)?.[1] ||
      html.match(/([\d.,]+[KMB]?)\s*<span[^>]*>\s*Pulls?\s*<\/span>/i)?.[1] || null;
    return {id,name,url,pulls,rows,checkedAt:at};
  }));
  if(!results.some(row=>row.status==='fulfilled')) throw Error('No Ollama tags verified');
  const items=results.flatMap((row,i)=>row.status==='fulfilled'?[row.value]:prior.items?.filter(item=>item.id===models[i][0])||[]);
  await save('local-models.json',{at,items});
}
if(require.main===module)run(main);
module.exports={parseTags};

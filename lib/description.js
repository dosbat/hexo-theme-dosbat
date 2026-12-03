'use strict';
const escape=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
function parts(value){
 const input=String(value||''),result=[];let end=0;
 for(const match of input.matchAll(/(`+)([^`]+?)\1/g)){
  if(match.index>end)result.push({text:input.slice(end,match.index),code:false});
  result.push({text:match[2].replace(/\s+/g,' '),code:true});end=match.index+match[0].length;
 }
 if(end<input.length)result.push({text:input.slice(end),code:false});return result;
}
const text=value=>parts(value).map(part=>part.text).join('');
const html=value=>parts(value).map(part=>part.code?'<code>'+escape(part.text)+'</code>':escape(part.text)).join('');
module.exports={text,html};

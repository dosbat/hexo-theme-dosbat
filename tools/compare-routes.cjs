'use strict';
const fs=require('node:fs'),path=require('node:path');
function routes(root){const all=[];function walk(dir){for(const item of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,item.name);if(item.isDirectory())walk(p);else if(/\.html$/i.test(p))all.push(path.relative(root,p).split(path.sep).join('/'));}}walk(root);return all.sort();}
if(require.main===module){const [oldPath,newPath]=process.argv.slice(2);if(!oldPath||!newPath){console.error('Usage: node tools/compare-routes.cjs <old-public> <new-public>');process.exit(1)}const before=routes(path.resolve(oldPath)),after=routes(path.resolve(newPath)),old=new Set(before),next=new Set(after);const missing=before.filter(p=>!next.has(p));console.log(JSON.stringify({before:before.length,after:after.length,missing,added:after.filter(p=>!old.has(p))},null,2));if(missing.length)process.exitCode=2;}
module.exports={routes};

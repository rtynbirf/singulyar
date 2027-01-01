import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('wallet inline scripts parse without syntax errors',()=>{
 const html=readFileSync(new URL('../СИНГУЛЯР_25_КОШЕЛЁК.html',import.meta.url),'utf8');
 const scripts=[...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)]
   .map(match=>match[1]).filter(source=>source.trim().length>0);
 assert.ok(scripts.length>0,'inline scripts must be present');
 scripts.forEach((source,index)=>{
   assert.doesNotThrow(()=>new Function(source),'inline script '+index+' must parse');
 });
});

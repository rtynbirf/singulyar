import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('wallet inline JavaScript parses without syntax errors',()=>{
 const html=readFileSync(new URL('../СИНГУЛЯР_25_КОШЕЛЁК.html',import.meta.url),'utf8');
 const scripts=[...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)]
   .filter(match=>!/\bsrc\s*=/.test(match[1]) && !/type\s*=\s*["']application\/(?:ld\+)?json["']/i.test(match[1]))
   .map(match=>match[2]).filter(source=>source.trim().length>0);
 assert.ok(scripts.length>0,'inline JavaScript must be present');
 scripts.forEach((source,index)=>{
   assert.doesNotThrow(()=>new Function(source),'inline JavaScript '+index+' must parse');
 });
});

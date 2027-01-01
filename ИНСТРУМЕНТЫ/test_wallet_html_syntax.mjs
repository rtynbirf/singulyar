import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('wallet inline JavaScript parses without syntax errors',()=>{
 const html=readFileSync(new URL('../СИНГУЛЯР_25_КОШЕЛЁК.html',import.meta.url),'utf8');
 const scripts=[...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
   .filter(match=>{
     if (/\bsrc\s*=/.test(match[1])) return false;
     const typeMatch=match[1].match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
     if (!typeMatch) return true;
     const type=typeMatch[1].toLowerCase();
     return type==='module' || type==='text/javascript' || type==='application/javascript';
   })
   .map(match=>match[2]).filter(source=>source.trim().length>0);
 assert.ok(scripts.length>0,'inline JavaScript must be present');
 assert.match(html,/src=["']\.\/js\/wallet-spend-guard\.js["']/,"wallet page must load Spend Guard");
 assert.match(html,/spendGuard:\s*window\.SingulyarWalletSpendGuard\.exportSnapshot\(spendRegistryRead\(\)\)/,'CRDT export must include spend registry snapshot');
 assert.match(html,/window\.SingulyarWalletSpendGuard\.importSnapshot\(spendRegistryRead\(\),\s*пакет\.spendGuard\)/,'CRDT import must merge spend registry snapshot');
 assert.ok(html.indexOf('spendRegistryWrite(spendMerge.registry)') < html.indexOf('var н=набор(); н.изДиффа(пакет.дифф);'),'spend registry must be persisted before journal merge');
 assert.match(html,/SPEND_QUARANTINE:/,'conflicting spend snapshots must stop journal import');
 scripts.forEach((source,index)=>{
   assert.doesNotThrow(()=>new Function(source),'inline JavaScript '+index+' must parse');
 });
});

/* SNG-COMM-RECEIPT/0.1 — delivery, perception and understanding are distinct evidence. */
export const ВЕРСИЯ_СВИДЕТЕЛЬСТВА = 'SNG-COMM-RECEIPT/0.1';
const NEXT = Object.freeze({
  created:new Set(['transport_accepted','rejected','expired']),
  transport_accepted:new Set(['delivered','rejected','expired']),
  delivered:new Set(['perceived','rejected','expired']),
  perceived:new Set(['understood','rejected']),
  understood:new Set(), rejected:new Set(), expired:new Set()
});
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
// Receipts are runtime capabilities, not trusted merely because JSON claims a state.
const TRUSTED_RECEIPTS = new WeakSet();
const iso = x => typeof x === 'string' && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const freeze = x => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.keys(x).forEach(k => freeze(x[k])); } return x; };

export function создатьСвидетельствоКоммуникации({messageId,recipientId}={}) {
  if(typeof messageId!=='string'||!messageId||typeof recipientId!=='string'||!recipientId) throw new TypeError('messageId и recipientId обязательны');
  const receipt=freeze({protocol:ВЕРСИЯ_СВИДЕТЕЛЬСТВА,messageId,recipientId,state:'created',events:[]});
  TRUSTED_RECEIPTS.add(receipt);
  return receipt;
}

export async function добавитьСобытиеСвидетельства(receipt,event,{verifyEvidence,verifyHumanEvidence}={}) {
  if(!isObj(receipt)||!TRUSTED_RECEIPTS.has(receipt)||receipt.protocol!==ВЕРСИЯ_СВИДЕТЕЛЬСТВА||!Array.isArray(receipt.events)) throw new TypeError('свидетельство не создано доверенным runtime или некорректно');
  if(!isObj(event)||typeof event.type!=='string'||!iso(event.at)) throw new TypeError('событие требует type и ISO-8601 at');
  if(!NEXT[receipt.state]?.has(event.type)) throw new Error(`недопустимый переход ${receipt.state} → ${event.type}`);
  if(receipt.events.length&&Date.parse(event.at)<Date.parse(receipt.events.at(-1).at)) throw new Error('время события не может идти назад');
  if(!isObj(event.evidence)||typeof event.evidence.kind!=='string'||!event.evidence.kind||typeof event.evidence.ref!=='string'||!event.evidence.ref) throw new Error('событие требует тип и ссылку на evidence');
  const kinds={transport_accepted:'transport-receipt',delivered:'device-receipt',perceived:'human-perception',understood:'human-understanding'};
  if(kinds[event.type]&&event.evidence.kind!==kinds[event.type]) throw new Error(`${event.type} требует ${kinds[event.type]}`);
  if(event.type==='perceived'||event.type==='understood') {
    if(event.actorId!==receipt.recipientId) throw new Error('восприятие/понимание может подтвердить только получатель');
    if(typeof verifyHumanEvidence!=='function'||await verifyHumanEvidence(event,{messageId:receipt.messageId,recipientId:receipt.recipientId})!==true) throw new Error('человеческое свидетельство не подтверждено');
  } else {
    if(typeof verifyEvidence!=='function'||await verifyEvidence(event,{messageId:receipt.messageId,recipientId:receipt.recipientId})!==true) throw new Error('транспортное/системное свидетельство не подтверждено');
  }
  const clean=Object.freeze({type:event.type,at:event.at,actorId:event.actorId||null,evidence:Object.freeze({kind:event.evidence.kind,ref:event.evidence.ref})});
  const next=freeze({...receipt,state:event.type,events:[...receipt.events,clean]});
  TRUSTED_RECEIPTS.add(next);
  return next;
}

import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createApp } from "../server/index.mjs";
import WebSocket from "ws";
import { once } from "node:events";

const b64url = bytes => Buffer.from(bytes).toString("base64url");
const unsignedPayload = value => JSON.stringify({
  protocol:value.protocol, logicalMessageId:value.logicalMessageId,
  deviceId:value.deviceId, publicKey:value.publicKey, text:value.text, kind:value.kind
});
async function makeDeviceMessage(text, logicalMessageId) {
  const pair=await webcrypto.subtle.generateKey({name:"Ed25519"},true,["sign","verify"]);
  const raw=await webcrypto.subtle.exportKey("raw",pair.publicKey);
  const privatePkcs8=await webcrypto.subtle.exportKey("pkcs8",pair.privateKey);
  const privateKey=await webcrypto.subtle.importKey("pkcs8",privatePkcs8,{name:"Ed25519"},false,["sign"]);
  const deviceId="dev_"+b64url(await webcrypto.subtle.digest("SHA-256",raw));
  const unsigned={protocol:"SINGULYAR-DEVICE-MESSAGE-1",logicalMessageId,deviceId,publicKey:b64url(raw),text,kind:"text"};
  const signature=b64url(await webcrypto.subtle.sign("Ed25519",privateKey,new TextEncoder().encode(unsignedPayload(unsigned))));
  return {...unsigned,signature,queuedAt:Date.now()};
}
function nextMessage(ws,predicate,timeout=5000){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.off("message",handler);reject(new Error("message timeout"))},timeout);
    function handler(raw){let value;try{value=JSON.parse(raw.toString())}catch{return}if(!predicate(value))return;clearTimeout(timer);ws.off("message",handler);resolve(value)}
    ws.on("message",handler);
  });
}
async function join(url,name){
  const ws=new WebSocket(url);await once(ws,"open");
  const joined=nextMessage(ws,x=>x.type==="joined");
  ws.send(JSON.stringify({type:"join",room:"DEVICE1",name}));
  await joined;return ws;
}

test("device-signed message is verified and same device can retry same logical ID after reconnect",async t=>{
  const app=createApp({env:{...process.env,NODE_ENV:"test"}});
  const port=await app.listen(0,"127.0.0.1"),url=`ws://127.0.0.1:${port}/ws`;
  const sockets=[];
  t.after(async()=>{for(const ws of sockets)if(ws.readyState===WebSocket.OPEN)ws.close();await app.close()});
  const signed=await makeDeviceMessage("Сообщение из устойчивой очереди","device-outbox-message-001");
  let sender=await join(url,"Alice");sockets.push(sender);
  let recipient=await join(url,"Bob");sockets.push(recipient);
  const delivered=nextMessage(recipient,x=>x.type==="chat"&&x.msg.id===signed.logicalMessageId);
  const stored=nextMessage(sender,x=>x.type==="message:relay-stored"&&x.logicalMessageId===signed.logicalMessageId);
  sender.send(JSON.stringify({type:"chat",logicalMessageId:signed.logicalMessageId,text:signed.text,kind:signed.kind,deviceMessage:signed}));
  const [chat,receipt]=await Promise.all([delivered,stored]);
  assert.equal(receipt.durable,true);
  assert.equal(chat.msg.senderDevice,signed.deviceId);
  assert.equal(chat.msg.senderSignature,signed.signature);

  const senderClosed=once(sender,"close");sender.close();await senderClosed;
  sender=await join(url,"Alice снова");sockets.push(sender);
  const retry=nextMessage(sender,x=>x.type==="message:relay-stored"&&x.logicalMessageId===signed.logicalMessageId);
  sender.send(JSON.stringify({type:"chat",logicalMessageId:signed.logicalMessageId,text:signed.text,kind:signed.kind,deviceMessage:signed}));
  assert.equal((await retry).duplicate,true);

  const invalid={...signed,logicalMessageId:"device-forged-message-002",text:"подделка",signature:signed.signature};
  const rejected=nextMessage(sender,x=>x.type==="message:rejected"&&x.logicalMessageId===invalid.logicalMessageId);
  sender.send(JSON.stringify({type:"chat",logicalMessageId:invalid.logicalMessageId,text:invalid.text,kind:invalid.kind,deviceMessage:invalid}));
  assert.equal((await rejected).reason,"invalid-device-signature");
});


test("Relay can fail closed when production requires signed device messages",async t=>{
  const app=createApp({env:{...process.env,NODE_ENV:"test",REQUIRE_DEVICE_SIGNATURES:"true"}});
  const port=await app.listen(0,"127.0.0.1"),url=`ws://127.0.0.1:${port}/ws`;
  const sockets=[];
  t.after(async()=>{for(const ws of sockets)if(ws.readyState===WebSocket.OPEN)ws.close();await app.close()});
  const sender=await join(url,"Unsigned client");sockets.push(sender);
  const rejected=nextMessage(sender,x=>x.type==="message:rejected");
  sender.send(JSON.stringify({type:"chat",logicalMessageId:"unsigned-device-message-001",text:"must be rejected"}));
  assert.equal((await rejected).reason,"device-signature-required");
});

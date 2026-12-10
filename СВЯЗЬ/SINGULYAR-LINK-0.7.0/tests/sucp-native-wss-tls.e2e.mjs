// Native Rust peer ↔ WSS: authenticated TLS transport acceptance test.
//
// Proves, against a REAL TLS WebSocket endpoint:
//   1. NEGATIVE: a self-signed certificate WITHOUT the operator extra CA is
//      rejected during the TLS handshake — the peer exits non-zero and never
//      sends a SUCP join. WebPKI trust is never bypassed.
//   2. NEGATIVE: a certificate signed by a DIFFERENT CA that IS configured as
//      the extra CA is still rejected (the extra CA extends trust, it does not
//      disable verification).
//   3. POSITIVE: with SUCP_TLS_EXTRA_CA pointing at the endpoint's own CA the
//      TLS handshake completes, the WebSocket upgrade succeeds and the peer
//      performs its authenticated SUCP join over WSS.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
const binary=process.env.SUCP_RUST_BIN || join(process.cwd(),"..","..","rust","target","debug","sucp-link-peer");

const stateDir=mkdtempSync(join(tmpdir(),"sucp-wss-"));
let server=null, sockets=[];
const caA=join(stateDir,"ca-a.pem"), caB=join(stateDir,"ca-b.pem");
const keyA=join(stateDir,"key-a.pem"), crtA=join(stateDir,"crt-a.pem");
const keyB=join(stateDir,"key-b.pem"), crtB=join(stateDir,"crt-b.pem");
try{
  // Правильная иерархия: корневой CA A подписывает листовой серт endpoint'а
  // (SAN IP:127.0.0.1). CA B — независимый корень для негативного сценария
  // «wrong extra CA». caA.pem — то, что оператор передаёт как SUCP_TLS_EXTRA_CA.
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",join(stateDir,"ca-a-key.pem"),"-out",caA,
    "-subj","/CN=sucp-test-root-a","-days","1"],{stdio:["ignore","ignore","inherit"]});
  execFileSync("openssl",["req","-newkey","rsa:2048","-nodes","-keyout",keyA,"-out",join(stateDir,"srv.csr"),
    "-subj","/CN=sucp-wss-endpoint","-addext","subjectAltName=IP:127.0.0.1"],{stdio:["ignore","ignore","inherit"]});
  execFileSync("openssl",["x509","-req","-in",join(stateDir,"srv.csr"),"-CA",caA,"-CAkey",join(stateDir,"ca-a-key.pem"),
    "-out",crtA,"-days","1","-copy_extensions","copy"],{stdio:["ignore","ignore","inherit"]});
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",join(stateDir,"ca-b-key.pem"),"-out",caB,
    "-subj","/CN=sucp-test-root-b","-days","1"],{stdio:["ignore","ignore","inherit"]});

  const {WebSocketServer}=require("ws");
  const https=require("https");
  const {readFileSync}=await import("node:fs");
  const joins=[];
  const server=https.createServer({key:readFileSync(keyA),cert:readFileSync(crtA)});
  const wss=new WebSocketServer({noServer:true});
  server.on("upgrade",(req,socket,head)=>{
    if(req.url!=="/ws"){socket.destroy();return;}
    wss.handleUpgrade(req,socket,head,ws=>{
      sockets.push(ws);
      ws.on("message",m=>{ try{const v=JSON.parse(String(m)); if(v.type==="join")joins.push(v);}catch{} });
      ws.send(JSON.stringify({type:"welcome",room:"tls"}));
    });
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const port=server.address().port;
  const url=`wss://127.0.0.1:${port}/ws`;
  console.log(`SUCP native WSS endpoint: ${url}`);

  const spawnPeer=(env)=>spawn(binary,[url,"tls-room","tls-conv","peer-device",
    "02cb 2ba7 4a3b 300f c3d1 b715 c93c 66b0 c4ea ecf1 538e 57e8 f536 5b4c 32d6 b483",
    "native-tls-peer","Нативный TLS-пир"],{
    env:{...process.env,...env,SUCP_TEST_AUTOSEND:"0"}});
  // collect возвращает мутируемый буфер: строки в JS иммутабельны, поэтому
  // снимок строки на момент возврата всегда оставался бы пустым.
  const collect=(child)=>{const buf={v:""};child.stdout.on("data",c=>buf.v+=String(c));child.stderr.on("data",c=>buf.v+=String(c));return buf;};

  // 1) Self-signed endpoint, no extra CA: refusal during TLS handshake.
  {
    const child=spawnPeer({});
    const out=collect(child);
    const code=await new Promise(r=>child.on("exit",(c,s)=>r(c===null?-1:c)));
    check(code!==0,`untrusted self-signed certificate is REJECTED (exit ${code})`);
    check(joins.length===0,"no SUCP join reached the endpoint before rejection");
    check(/TLS handshake failed|certificate/i.test(out.v),"refusal names the TLS certificate failure — peer said: "+JSON.stringify(out.v.slice(-300)));
  }
  // 2) Wrong extra CA (endpoint signed by CA A, peer trusts only CA B): refusal.
  {
    const before=joins.length;
    const child=spawnPeer({SUCP_TLS_EXTRA_CA:caB});
    const out=collect(child);
    const code=await new Promise(r=>child.on("exit",(c,s)=>r(c===null?-1:c)));
    check(code!==0,`certificate from a DIFFERENT CA is still REJECTED (exit ${code})`);
    check(joins.length===before,"wrong extra CA never lets a join through");
    check(/TLS handshake failed|certificate/i.test(out.v),"wrong-CA refusal names the TLS failure — peer said: "+JSON.stringify(out.v.slice(-300)));
  }
  // 3) Correct extra CA: TLS handshake + WS upgrade + authenticated SUCP join.
  {
    const child=spawnPeer({SUCP_TLS_EXTRA_CA:caA});
    const out=collect(child);
    let exited=false;
    const exitPromise=new Promise(r=>child.on("exit",()=>{exited=true;r();}));
    let sawJoin=false;
    for(let i=0;i<60&&!exited;i++){
      if(joins.length>0){sawJoin=true;break;}
      await new Promise(r=>setTimeout(r,100));
    }
    if(!sawJoin)sawJoin=joins.length>0;
    check(sawJoin,"SUCP join crosses the WSS endpoint after certificate validation — peer said: "+JSON.stringify(out.v.slice(0,200)));
    await new Promise(r=>setTimeout(r,1500));
    check(!exited&&child.exitCode===null,"peer stays connected over the authenticated WSS channel");
    child.kill("SIGKILL");
    await exitPromise;
    console.log(out.v.split("\n").filter(l=>l.includes("hello_sent")||l.includes("joined")).slice(0,2).join("\n")||"peer output captured");
  }
  console.log("SUCP NATIVE WSS TLS E2E: PASS");
}catch(error){
  console.error("NATIVE WSS TLS E2E FAILED:",error.message);
  process.exitCode=1;
}finally{
  rmSync(stateDir,{recursive:true,force:true});
  for(const ws of sockets)try{ws.close();}catch{}
  try{server?.close();}catch{}
}

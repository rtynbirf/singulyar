/* СИНГУЛЯР ·32 / Авторский мир 01: СВОЯ ОРБИТА */
(() => {
'use strict';
const SONG='Я сам себе судья', root=document.getElementById('canvas'),
screen=document.querySelector('.screen'), title=document.getElementById('nowTitle'),
clock=document.getElementById('tcur');
if(!root||!screen||!title)return;
const css=[
'#s32-world01{position:absolute;inset:0;z-index:4;pointer-events:none;overflow:hidden}',
'#s32-world01 svg{width:100%;height:100%;display:block}',
'#s32-world01 .w1-light{transform-origin:800px 400px;animation:w1-breathe 7s ease-in-out infinite}',
'#s32-world01 .w1-route{stroke-dasharray:12 20;animation:w1-flow 18s linear infinite}',
'@keyframes w1-flow{to{stroke-dashoffset:-320}}',
'@keyframes w1-breathe{0%,100%{opacity:.42;transform:scale(.97)}50%{opacity:.9;transform:scale(1.04)}}',
'.screen .w1-screen-art{position:absolute;inset:0;z-index:0;overflow:hidden;background:#101d2a}',
'.screen .w1-screen-art svg{width:100%;height:100%;display:block}',
'.screen .screen-img{opacity:0!important}',
'.screen .screen-scrim{z-index:2;background:linear-gradient(180deg,rgba(5,12,22,.34),rgba(5,12,22,.04) 38%,rgba(5,12,22,.73))}',
'.screen .progress,.screen .nowchip,.screen .lyrics{z-index:5}',
'.canvas.w1-active .bg,.canvas.w1-active .bgfx,.canvas.w1-active .stars{opacity:0!important}',
'.canvas.w1-active .vig{opacity:.3}',
'.canvas.w1-active .screen{border-color:rgba(207,187,145,.72);box-shadow:0 0 42px rgba(170,194,177,.2),0 22px 60px rgba(0,0,12,.55)}',
'.canvas.w1-active .lyr-line{font-family:Georgia,serif;letter-spacing:.1px;text-shadow:0 2px 18px #000,0 0 22px rgba(8,18,28,.8)}',
'.canvas.w1-active .lyr-line .w.sung{color:#f3d9a7}.canvas.w1-active .lyr-line .w.now{color:#fff0c8;text-shadow:0 0 24px rgba(255,224,164,.8)}',
'.canvas.w1-active .platform .ring{border-color:rgba(191,205,185,.5);box-shadow:0 0 22px rgba(156,197,186,.18),inset 0 0 22px rgba(156,197,186,.12)}',
'.canvas.w1-active .mic-btn{background:radial-gradient(circle at 50% 30%,#e8d8b8,#8da9a0 62%,#435e60);border-color:#f2e2c2;box-shadow:0 0 35px rgba(180,204,182,.42),inset 0 0 20px rgba(255,255,255,.35)}',
'.canvas.w1-active .eq-bar{background:linear-gradient(to top,#456e70,#8cae9e 68%,#e4d1a7);box-shadow:0 0 8px rgba(155,190,174,.22)}',
'.canvas.w1-active .panel{background:linear-gradient(155deg,rgba(24,39,48,.84),rgba(8,19,29,.82));border-color:rgba(192,205,184,.24);box-shadow:0 14px 34px rgba(0,0,0,.38)}',
'.canvas.w1-active .ctl,.canvas.w1-active .tile{background:rgba(129,158,148,.1);border-color:rgba(196,212,190,.18)}',
'.canvas.w1-active .ctl.primary,.canvas.w1-active .tile.active{background:linear-gradient(100deg,rgba(154,183,161,.3),rgba(204,177,128,.18));border-color:rgba(224,207,167,.62)}',
'.canvas.w1-active .song-row.active{background:linear-gradient(90deg,#9b9d82,#6d8d85);border-color:#d8d0ad}',
'#s32-world01 .w1-journey{transition:opacity 1.8s ease}',
'#s32-world01[data-phase="0"] .w1-journey{opacity:.16}#s32-world01[data-phase="1"] .w1-journey{opacity:.42}#s32-world01[data-phase="2"] .w1-journey{opacity:.9}#s32-world01[data-phase="3"] .w1-journey{opacity:.64}#s32-world01[data-phase="4"] .w1-journey{opacity:.28}',
'#s32-world01[data-phase="0"] .w1-horizon{filter:brightness(.72)}#s32-world01[data-phase="2"] .w1-horizon{filter:brightness(1.28) saturate(1.12)}#s32-world01[data-phase="4"] .w1-horizon{filter:brightness(.88) saturate(.8)}',
'.w1-world-control{position:absolute;right:325px;bottom:32px;z-index:45;padding:8px 13px;border:1px solid rgba(220,207,173,.45);border-radius:999px;background:rgba(29,48,53,.82);color:#f0dfbd;font:600 12px/1.2 Segoe UI,sans-serif;letter-spacing:.5px;pointer-events:auto;backdrop-filter:blur(8px);cursor:pointer}',
'.w1-world-control[aria-pressed="false"]{opacity:.65}',
'@media(prefers-reduced-motion:reduce){#s32-world01 *{animation:none!important}}'
].join('\n');
const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
const world=document.createElement('div');world.id='s32-world01';world.dataset.phase='0';world.setAttribute('aria-hidden','true');
world.innerHTML='<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice"><defs>'+
'<linearGradient id="w1sky" x2="0" y2="1"><stop stop-color="#081521"/><stop offset=".48" stop-color="#294552"/><stop offset="1" stop-color="#d0a978"/></linearGradient>'+
'<linearGradient id="w1ground" x2="0" y2="1"><stop stop-color="#243d43"/><stop offset="1" stop-color="#080f18"/></linearGradient>'+
'<linearGradient id="w1stone" x2="1" y2="1"><stop stop-color="#9cae9f"/><stop offset=".42" stop-color="#435d60"/><stop offset="1" stop-color="#172a35"/></linearGradient>'+
'<radialGradient id="w1sun"><stop stop-color="#fff1c8"/><stop offset=".35" stop-color="#f1d4a0" stop-opacity=".8"/><stop offset="1" stop-color="#e4b987" stop-opacity="0"/></radialGradient><filter id="w1blur"><feGaussianBlur stdDeviation="30"/></filter></defs>'+
'<rect width="1600" height="900" fill="url(#w1sky)"/><g class="w1-light"><ellipse cx="800" cy="405" rx="400" ry="250" fill="url(#w1sun)" filter="url(#w1blur)"/></g>'+
'<g fill="#172b36" opacity=".8"><path d="M0 520V390h48v-80h36v110h54V350h34v-62h32v220h50V390h42v-90h44v220h54V370h54v-85h32v235h58V390h46v-65h42v195h60V355h54v-90h40v255h66V370h54v-70h48v220h60V380h48v-92h36v232h68V360h48v-72h42v232h55V390h50v-78h44v208h70V370h55v-90h40v240h75v-90h60v-70h50v160H0z"/></g>'+
'<g fill="#203d46" opacity=".85"><path d="M0 580V470h92v110h50V420h72v160h68V450h70v130h55V400h78v180h68V438h62v142h82V420h68v160h58V450h76v130h60V410h74v170h70V440h70v140h70V400h82v180h78v-95h80v95z"/></g>'+
'<path d="M0 610Q300 560 520 610T980 600T1600 615V900H0Z" fill="url(#w1ground)"/>'+
'<g fill="#0c1a24" stroke="#8fa99b" stroke-opacity=".28" stroke-width="2"><path d="M0 900V650l90-55 90 55v250zM0 650l90-55 90 55"/><path d="M1510 900V630l-95-60-95 60v270zM1320 630l95-60 95 60"/><path d="M180 900V720l80-45 80 45v180zM1260 900V700l-80-48-80 48v200z"/></g>'+
'<g class="w1-journey" fill="none" stroke="#e9d1a6" stroke-width="2"><path d="M800 900L800 500" opacity=".7"/><path d="M540 900L770 505M1060 900L830 505" opacity=".42"/><path class="w1-route" d="M800 890C770 770 840 690 800 590S800 520 800 480" stroke-width="3" opacity=".9"/></g>'+
'<g fill="url(#w1stone)" stroke="#d9c8a4" stroke-opacity=".5" stroke-width="2"><path d="M690 590V330l110-94 110 94v260z"/><path d="M690 330l110-94 110 94-110 64z" fill="#b3b8a0" opacity=".55"/><path d="M800 394v196" stroke="#e9d7b4" stroke-width="3"/><path d="M755 590V410h90v180" fill="#10232d"/><path d="M770 590V432h60v158" fill="#d9c49b" opacity=".16"/></g>'+
'<g class="w1-journey" fill="none" stroke="#e9d1a6" stroke-width="3"><path d="M0 690Q420 630 690 675T1600 680"/><path d="M0 730Q420 665 690 710T1600 720" opacity=".55"/></g>'+
'<g fill="#e9d6ae" opacity=".6"><circle cx="800" cy="236" r="3"/><circle cx="755" cy="280" r="2"/><circle cx="850" cy="292" r="2"/></g></svg>';
root.insertBefore(world,root.querySelector('.topbar')||root.firstChild);
const art=document.createElement('div');art.className='w1-screen-art';
art.innerHTML='<svg viewBox="0 0 880 442" preserveAspectRatio="xMidYMid slice"><defs>'+
'<linearGradient id="w1psky" x2="0" y2="1"><stop stop-color="#101e2b"/><stop offset=".58" stop-color="#536c6b"/><stop offset="1" stop-color="#c5a27a"/></linearGradient>'+
'<radialGradient id="w1psun"><stop stop-color="#fff0c8"/><stop offset="1" stop-color="#f2c88e" stop-opacity="0"/></radialGradient>'+
'<linearGradient id="w1proad" x2="0" y2="1"><stop stop-color="#9ba998"/><stop offset="1" stop-color="#1b3039"/></linearGradient></defs>'+
'<rect width="880" height="442" fill="url(#w1psky)"/><circle cx="440" cy="170" r="150" fill="url(#w1psun)"/>'+
'<g fill="#182d37"><path d="M0 285V170h40v-44h22v159h44V155h38v130h40V185h32v100h50V145h36v140h44V190h38v95h50V160h38v125h44V180h35v105h47V145h38v140h55V175h40v110h44V165h40v120h40v-90h34v90z"/></g>'+
'<path d="M0 300Q180 268 340 300T880 295V442H0Z" fill="#1a3039"/><path d="M440 442L398 290h84z" fill="url(#w1proad)" opacity=".8"/>'+
'<path d="M440 442L435 290M440 442L445 290" stroke="#ead4ad" stroke-opacity=".8" stroke-width="2"/>'+
'<path d="M400 300V125l40-42 40 42v175z" fill="#8da093" stroke="#e5d1a9" stroke-opacity=".8"/><path d="M400 125l40-42 40 42-40 28z" fill="#c6b999"/><path d="M424 300V170h32v130" fill="#172a34"/>'+
'<path d="M0 365Q220 315 440 355T880 355" fill="none" stroke="#e6cda3" stroke-opacity=".45" stroke-width="2"/></svg>';
screen.insertBefore(art,screen.firstChild);
const btn=document.createElement('button');btn.type='button';btn.className='w1-world-control';btn.textContent='МИР 01 · СВОЯ ОРБИТА';btn.setAttribute('aria-pressed','true');btn.title='Включить или выключить авторский мир первой композиции';root.appendChild(btn);
let manual=false;
function setActive(on){root.classList.toggle('w1-active',on);world.style.display=on?'block':'none';art.style.display=on?'block':'none';btn.setAttribute('aria-pressed',String(on))}
function sync(){if(!manual)setActive(title.textContent.trim()===SONG)}
btn.addEventListener('click',()=>{manual=!manual;if(manual)setActive(true);else sync()});
new MutationObserver(sync).observe(title,{childList:true,subtree:true,characterData:true});sync();
function phase(){if(title.textContent.trim()!==SONG)return;const m=(clock?.textContent||'0:00').match(/(\d+):(\d+)/);const t=m?+m[1]*60 + +m[2]:0;world.dataset.phase=String(t<44?0:t<70?1:t<90?2:t<130?3:4)}
if(clock)new MutationObserver(phase).observe(clock,{childList:true,characterData:true,subtree:true});phase();
})();
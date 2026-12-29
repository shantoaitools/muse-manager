(function(){const t=document.createElement("link").relList;if(t&&t.supports&&t.supports("modulepreload"))return;for(const s of document.querySelectorAll('link[rel="modulepreload"]'))a(s);new MutationObserver(s=>{for(const o of s)if(o.type==="childList")for(const i of o.addedNodes)i.tagName==="LINK"&&i.rel==="modulepreload"&&a(i)}).observe(document,{childList:!0,subtree:!0});function n(s){const o={};return s.integrity&&(o.integrity=s.integrity),s.referrerPolicy&&(o.referrerPolicy=s.referrerPolicy),s.crossOrigin==="use-credentials"?o.credentials="include":s.crossOrigin==="anonymous"?o.credentials="omit":o.credentials="same-origin",o}function a(s){if(s.ep)return;s.ep=!0;const o=n(s);fetch(s.href,o)}})();const Yt="muse_mobile_relay_conn_v1";function Qn(e){const t=e.length%4===0?"":"=".repeat(4-e.length%4),n=(e+t).replace(/-/g,"+").replace(/_/g,"/"),a=atob(n),s=new Uint8Array(a.length);for(let o=0;o<a.length;o++)s[o]=a.charCodeAt(o);return s}function an(e){let t="";for(let n=0;n<e.length;n++)t+=String.fromCharCode(e[n]);return btoa(t)}function rn(e){const t=atob(e),n=new Uint8Array(t.length);for(let a=0;a<t.length;a++)n[a]=t.charCodeAt(a);return n}function vn(e,t){const n=(e||"").trim();if(!n)return null;let a="",s=t||"";if(n.includes("#")){const p=n.indexOf("#"),b=n.slice(0,p);if(a=n.slice(p+1),/^https?:\/\//i.test(b))try{s=new URL(b).origin}catch{}}else if(n.includes("?")){const p=n.indexOf("?"),b=n.slice(0,p);if(a=n.slice(p+1),/^https?:\/\//i.test(b))try{s=new URL(b).origin}catch{}}else if(n.includes("="))a=n;else return null;const o=new URLSearchParams(a),i=(o.get("relay")||"").trim(),c=(o.get("room")||"").trim(),h=(o.get("key")||"").trim();if(i&&c&&h&&/^(?:https?|wss?):\/\//i.test(i))return{mode:"relay",relayUrl:i.replace(/\/+$/,""),roomId:c,e2eeKey:h};const l=(o.get("pair")||o.get("token")||"").trim(),u=(o.get("host")||s||"").trim().replace(/\/+$/,"");return l&&u&&/^https?:\/\//i.test(u)?{mode:"lan",hostUrl:u,token:l}:null}function Xn(){try{const e=localStorage.getItem(Yt);if(!e)return null;const t=JSON.parse(e);if(t&&t.mode==="lan"&&t.hostUrl&&t.token||t&&t.mode==="relay"&&t.relayUrl&&t.roomId&&t.e2eeKey)return t}catch{}return null}function Zn(e){return e.mode==="relay"?`#relay=${encodeURIComponent(e.relayUrl)}&room=${encodeURIComponent(e.roomId)}&key=${encodeURIComponent(e.e2eeKey)}`:typeof window<"u"&&window.location.origin===e.hostUrl?`#pair=${encodeURIComponent(e.token)}`:`#host=${encodeURIComponent(e.hostUrl)}&pair=${encodeURIComponent(e.token)}`}function es(e){return`${typeof window<"u"?`${window.location.origin}${window.location.pathname}`:"https://museswitcher.org/mobile/"}${Zn(e)}`}function bn(e){try{window.location.hash&&window.history.replaceState(null,"",`${window.location.pathname}${window.location.search}`)}catch{}}function kn(e){try{localStorage.setItem(Yt,JSON.stringify(e))}catch{}bn()}function ts(){try{localStorage.removeItem(Yt)}catch{}try{window.history.replaceState(null,"",window.location.pathname+window.location.search)}catch{}}function ns(){const e=window.location.hash||"";if(!e||e.length<4)return null;const t=vn(window.location.href,window.location.origin);return t&&kn(t),t}class ss{constructor(t,n){this.ws=null,this.cryptoKey=null,this.pending=new Map,this.reconnectTimer=null,this.pingTimer=null,this.lastRxAt=0,this.onWakeBound=null,this.destroyed=!1,this.status={connected:!1,hostOnline:!1,latencyMs:null,error:null},this.cfg=t,this.onStatusChange=n}get config(){return this.cfg}emitStatus(t){this.status={...this.status,...t},this.onStatusChange(this.status)}async connect(){if(this.cfg.mode==="lan"){this.emitStatus({connected:!0,hostOnline:!0,error:null});return}if(!this.cryptoKey){let t;try{t=Qn(this.cfg.e2eeKey)}catch{this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format; please scan the QR code again"});return}if(t.length!==32){this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format (32 bytes required)"});return}const n=t.buffer.slice(t.byteOffset,t.byteOffset+t.byteLength);this.cryptoKey=await crypto.subtle.importKey("raw",n,"AES-GCM",!1,["encrypt","decrypt"])}this.attachWakeListeners(),this.openWebSocket()}attachWakeListeners(){this.onWakeBound||typeof window>"u"||(this.onWakeBound=()=>{if(this.destroyed||this.cfg.mode!=="relay"||typeof document<"u"&&document.visibilityState==="hidden")return;const t=this.lastRxAt>0&&Date.now()-this.lastRxAt>2e4;if(!this.ws||this.ws.readyState!==WebSocket.OPEN||t)this.forceReconnect();else try{this.ws.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}},window.addEventListener("online",this.onWakeBound),window.addEventListener("focus",this.onWakeBound),typeof document<"u"&&document.addEventListener("visibilitychange",this.onWakeBound))}forceReconnect(){if(this.destroyed||this.cfg.mode!=="relay")return;this.reconnectTimer&&(window.clearTimeout(this.reconnectTimer),this.reconnectTimer=null),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null);const t=this.ws;if(this.ws=null,t){t.onclose=null,t.onerror=null,t.onmessage=null;try{t.close()}catch{}}this.openWebSocket()}openWebSocket(){if(this.destroyed||this.cfg.mode!=="relay"||this.ws&&(this.ws.readyState===WebSocket.OPEN||this.ws.readyState===WebSocket.CONNECTING))return;const n=`${this.cfg.relayUrl.replace(/^http:\/\//i,"ws://").replace(/^https:\/\//i,"wss://")}/ws?room=${encodeURIComponent(this.cfg.roomId)}&role=client`;try{const a=new WebSocket(n);this.ws=a,this.lastRxAt=Date.now(),a.onopen=()=>{this.ws===a&&(this.lastRxAt=Date.now(),this.emitStatus({connected:!0,error:null}),this.pingTimer&&window.clearInterval(this.pingTimer),this.pingTimer=window.setInterval(()=>{if(!(this.ws!==a||a.readyState!==WebSocket.OPEN)){if(Date.now()-this.lastRxAt>34e3){this.forceReconnect();return}try{a.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}}},15e3))},a.onmessage=s=>{this.ws===a&&(this.lastRxAt=Date.now(),this.handleWsMessage(String(s.data||"")))},a.onerror=()=>{this.ws===a&&this.emitStatus({error:"Relay connection error; retrying…"})},a.onclose=()=>{this.ws===a&&(this.ws=null,this.emitStatus({connected:!1,hostOnline:!1}),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null),this.destroyed||(this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.reconnectTimer=window.setTimeout(()=>this.openWebSocket(),2200)))}}catch(a){this.emitStatus({connected:!1,hostOnline:!1,error:a instanceof Error?a.message:"Could not establish a WebSocket connection"})}}async handleWsMessage(t){let n;try{n=JSON.parse(t)}catch{return}if(n.type==="presence"||n.type==="pong"){this.emitStatus({connected:!0,hostOnline:!!n.hostOnline,error:n.hostOnline?null:"Muse Manager on your computer is not online yet"});return}if(n.type==="error"){const a=typeof n.id=="string"?n.id:"",s=n.message==="host_offline"?"Muse Manager on your computer is offline; make sure the app is open and Mobile Relay is enabled":String(n.message||"Relay returned an error");if(a&&this.pending.has(a)){const o=this.pending.get(a);window.clearTimeout(o.timer),this.pending.delete(a),o.reject(new Error(s))}else this.emitStatus({hostOnline:n.message!=="host_offline",error:s});return}if(n.type==="e2ee"&&typeof n.iv=="string"&&typeof n.ct=="string"&&this.cryptoKey)try{const a=rn(n.iv),s=rn(n.ct),o=a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength),i=s.buffer.slice(s.byteOffset,s.byteOffset+s.byteLength),c=await crypto.subtle.decrypt({name:"AES-GCM",iv:o},this.cryptoKey,i),h=new TextDecoder().decode(c),l=JSON.parse(h);if(l.dir&&l.dir!=="h2c"||l.roomId&&this.cfg.mode==="relay"&&l.roomId!==this.cfg.roomId)return;if(l.id&&this.pending.has(l.id)){const u=this.pending.get(l.id);window.clearTimeout(u.timer),this.pending.delete(l.id),l.ok?u.resolve(l.data):u.reject(new Error(l.error||"Desktop execution failed"))}}catch{}}async rpc(t,n={},a=25e3){const s=performance.now();if(this.cfg.mode==="lan"){const u=new AbortController,p=window.setTimeout(()=>u.abort(),a);try{const b=await fetch(`${this.cfg.hostUrl}/api/rpc`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${this.cfg.token}`},body:JSON.stringify({method:t,params:n}),signal:u.signal});if(window.clearTimeout(p),b.status===401)throw new Error("Pairing token has expired; scan the QR code again on your computer");const $=await b.json(),j=Math.round(performance.now()-s);if(!$.ok)throw new Error($.error||`Request failed (${b.status})`);return this.emitStatus({connected:!0,hostOnline:!0,latencyMs:j,error:null}),$.data}catch(b){window.clearTimeout(p);const $=b instanceof Error&&b.name==="AbortError"?"Request timed out; check that your phone and computer are on the same network":b instanceof Error?b.message:"Failed to connect to your computer";throw this.emitStatus({connected:!1,hostOnline:!1,error:$}),new Error($)}}if(this.cryptoKey||await this.connect(),!this.ws||this.ws.readyState!==WebSocket.OPEN)throw this.openWebSocket(),new Error("Connecting to the public encrypted relay; please retry shortly…");const o=`m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`,i=new TextEncoder().encode(JSON.stringify({id:o,method:t,params:n,ts:Date.now(),dir:"c2h",roomId:this.cfg.roomId})),c=crypto.getRandomValues(new Uint8Array(12)),h=await crypto.subtle.encrypt({name:"AES-GCM",iv:c},this.cryptoKey,i),l={v:1,type:"e2ee",id:o,iv:an(c),ct:an(new Uint8Array(h))};return new Promise((u,p)=>{const b=window.setTimeout(()=>{this.pending.delete(o),p(new Error("Remote response timed out; make sure your computer is online"))},a);this.pending.set(o,{resolve:$=>{this.emitStatus({connected:!0,hostOnline:!0,latencyMs:Math.round(performance.now()-s),error:null}),u($)},reject:p,timer:b}),this.ws.send(JSON.stringify(l))})}destroy(){this.destroyed=!0,this.onWakeBound&&typeof window<"u"&&(window.removeEventListener("online",this.onWakeBound),window.removeEventListener("focus",this.onWakeBound),typeof document<"u"&&document.removeEventListener("visibilitychange",this.onWakeBound),this.onWakeBound=null),this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.pingTimer&&window.clearInterval(this.pingTimer);for(const t of this.pending.values())window.clearTimeout(t.timer),t.reject(new Error("Connection closed"));this.pending.clear();try{this.ws?.close()}catch{}this.ws=null}}function as(e,t){return!e||!e.id||t&&e.id===t?!1:e.authState!=="logged_out"}function wn(e,t){return e?e.filter(n=>as(n,t)):[]}const Me=8;function At(e){return!!(e&&e.id&&e.enabled)}function yn(e,t){if(!e)return[];const n=(t??"").trim().toLowerCase();return n?e.filter(a=>[a.name,a.description,a.category,a.slug].some(s=>(s??"").toLowerCase().includes(n))):[...e]}function $e(e,t){if(!e||!t)return[];const n=new Set(e.filter(At).map(s=>s.id)),a=[];for(const s of t)if(!(!n.has(s)||a.includes(s))&&(a.push(s),a.length>=Me))break;return a}function is(e,t){return!t||!t.id?[...e]:e.includes(t.id)?e.filter(n=>n!==t.id):At(t)?e.length>=Me?[...e]:[...e,t.id]:[...e]}const rs=2500,os=1200*1e3;function ls(e){return e==="succeeded"||e==="failed"}function Jt(e){const t=e&&typeof e=="object"?e:{},n=c=>typeof c=="string"&&c.trim()?c.trim():null,a=c=>typeof c=="number"&&Number.isFinite(c)&&c>0?c:null,s=typeof t.status=="string"?t.status:"",o=s==="running"||s==="succeeded"||s==="failed"?s:"idle",i=n(t.message)??n(t.stage)??n(t.error)??"";return{transferId:n(t.transferId)??n(t.id)??"",status:o,message:i,sourceAccountId:n(t.sourceAccountId),targetAccountId:n(t.targetAccountId),targetAlias:n(t.targetAlias),exportPath:n(t.exportPath)??cs(i),exportFilename:n(t.exportFilename),startedAtMs:a(t.startedAtMs),updatedAtMs:a(t.updatedAtMs),finishedAtMs:a(t.finishedAtMs)}}function cs(e){const n=String(e??"").match(/saved at\s+((?:[A-Za-z]:[\\/]|\/)[^\s;]+?\.(?:zip|md))(?:\s|;|\.|$)/i);return n?n[1]:null}function ds(e,t){return t.message?e?e.transferId!==t.transferId||e.status!==t.status||e.message!==t.message:!0:!1}function us(e,t){return t-e>=os}const ps=256*1024;function hs(e){const n=(String(e??"").split(/[\\/]/).pop()?.trim()??"").replace(/\.(?:md|markdown|txt)$/i,"").trim();return!n||/^skill$/i.test(n)?"Imported skill":n.slice(0,48)}function ms(e,t){const n=hs(e),a=String(e??"").trim();if(!/\.(?:md|markdown|txt)$/i.test(a))return{ok:!1,error:"Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.",fallbackName:n};const s=String(t??"");return s.trim()?s.length>ps?{ok:!1,error:"That skill file is larger than 256 KB; trim it before importing.",fallbackName:n}:{ok:!0,error:"",fallbackName:n}:{ok:!1,error:"That skill file is empty.",fallbackName:n}}const $n="muse_mobile_last_account_v1",En="https://github.com/shantoaitools/muse-manager",fs='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13v3.16c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>';let m=null,U={connected:!1,hostOnline:!1,latencyMs:null,error:null},x=null,v="account_chat",d=null,W=null,N=!1,P=!1,Wt=!1,ne=!1,Be=!1,Q=new Map,qe=new Map,Mt=new Map,pt=new Map,Ue=null,ze=!1,We=!1,je=0,He=null,C=null,Ke="native",ce=!1,Ge=0,Pe=0,wt="";function yt(){Ge+=1,Pe+=1,C=null,ne=!1,ce=!1}let Qt=new Map,Ye=new Map,tt=new Map,ve=!1,$t=null,Ot=null,qt=null,Y="",nt="",Ie="",re=[],ke=null,H=!1,O=null,we=null,ht=!1,Sn=0,mt=0,Tt="",F=!1,st=!1,de=!1,ye=!1,L=[],Ct="",q=[],J=[],Et=!1,Gt=!1,Je="",E=null,Qe=!1,w="",T=!1,on=0,St=0,Xe=null,ft=!1,gt=0,A=null,I=null,te="",X=null,ue=[],Nt="",_e=!1;function r(e){return String(e??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;")}function xt(e){const t=String(e||"").trim();return/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(t)?t:""}function Vt(e){const t=String(e||"").trim();return/^https?:\/\/[^\s"'<>]+$/i.test(t)?t:xt(t)}function ln(e){const t=String(e||"").trim();return!t||/[<>;{}()\\]|url\s*\(|expression\s*\(/i.test(t)?"":t.slice(0,64)}function cn(e,t){const n=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"");try{const s=new DOMParser().parseFromString(n,"text/html");return s.querySelectorAll("script, iframe, object, embed, applet, frame, frameset, meta[http-equiv], base").forEach(o=>o.remove()),s.querySelectorAll("*").forEach(o=>{for(const i of Array.from(o.attributes)){const c=i.name.toLowerCase(),h=i.value.trim();(c.startsWith("on")||c==="srcdoc"||(c==="href"||c==="src"||c==="action"||c==="formaction"||c==="xlink:href")&&/^(?:javascript|vbscript|data:text\/html):/i.test(h.replace(/[\s\u0000-\u001f]+/g,"")))&&o.removeAttribute(i.name)}}),t?`<!doctype html>
${s.documentElement.outerHTML}`:s.body.innerHTML}catch{return r(n)}}function gs(){const e=new Uint8Array(12);return typeof crypto<"u"&&crypto.getRandomValues&&crypto.getRandomValues(e),Array.from(e,t=>t.toString(16).padStart(2,"0")).join("")||String(Date.now())}function Te(e){const t=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"").trim(),n=[],a=o=>{const i=n.length;return n.push(o),`\0HOLD${i}\0`};let s=r(t);return s=s.replace(/```([\s\S]*?)```/g,(o,i)=>a(`<pre><code>${i.trim()}</code></pre>`)),s=s.replace(/`([^`\n]+)`/g,(o,i)=>a(`<code>${i}</code>`)),s=s.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s<>"')]+)\)/g,(o,i,c)=>a(`<a href="${c}" target="_blank" rel="noopener noreferrer">${i}</a>`)),s=s.replace(/\*\*([^*\n]+)\*\*/g,"<strong>$1</strong>"),s=s.replace(/(https?:\/\/[^\s<>"')]+)/g,'<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'),s.replace(/\u0000HOLD(\d+)\u0000/g,(o,i)=>n[Number(i)]??"")}function xn(e,t){if(!e)return"";const n=String(t||"").trim().slice(0,220);return`<div class="approval-banner">
    <div class="approval-info">
      <div class="approval-title">⚠️ This account has a tool approval awaiting confirmation</div>
      ${n?`<div class="approval-detail">${r(n)}</div>`:""}
    </div>
    <div class="approval-actions">
      <button class="btn sm" id="btn-deny-pending">Deny</button>
      <button class="btn sm primary" id="btn-approve-pending">Allow</button>
    </div>
  </div>`}async function vs(e){return new Promise(t=>{const n=new FileReader;n.onerror=()=>t(null),n.onload=()=>{const a=new Image;a.onerror=()=>t(null),a.onload=()=>{try{const o=Math.min(1,1200/Math.max(a.width||1,a.height||1)),i=Math.max(1,Math.round((a.width||1)*o)),c=Math.max(1,Math.round((a.height||1)*o)),h=document.createElement("canvas");h.width=i,h.height=c;const l=h.getContext("2d");if(!l){t(null);return}l.drawImage(a,0,0,i,c);const u=h.toDataURL("image/jpeg",.8);if(!u||!u.startsWith("data:image/")){t(null);return}t({id:`mob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`,name:(e.name||"photo.jpg").replace(/\.[^.]+$/,"")+".jpg",mimeType:"image/jpeg",dataUrl:u})}catch{t(null)}},a.src=String(n.result||"")},n.readAsDataURL(e)})}function f(e,t=2200){$t=e,dn(),Ot&&window.clearTimeout(Ot),Ot=window.setTimeout(()=>{$t=null,dn()},t)}function dn(){let e=document.getElementById("muse-mobile-toast");if(!$t){e?.remove();return}e||(e=document.createElement("div"),e.id="muse-mobile-toast",e.className="toast",document.body.appendChild(e)),e.textContent=$t}function se(e){return(e||"M").trim().slice(0,1).toUpperCase()}function bs(e){try{localStorage.setItem($n,e)}catch{}}function ks(){try{return localStorage.getItem($n)}catch{return null}}function jt(){return[...x?.accounts??[]].sort((t,n)=>+!!n.pinned-+!!t.pinned)}function Ae(){const e=jt();if(e.length===0){d=null;return}if(d&&e.some(n=>n.id===d))return;const t=ks();if(t&&e.some(n=>n.id===t)){d=t;return}if(x?.activeAccountId&&e.some(n=>n.id===x.activeAccountId)){d=x.activeAccountId;return}d=e[0].id}function De(){return m?U.connected&&U.hostOnline?"ok":U.connected?"warn":"err":""}function Ee(e){return e.botState==="needs_auth"?"warn":e.botState==="working"?"working":e.authState==="authenticated"?"ok":e.authState==="logged_out"?"err":""}function lt(e){const t=e.quotaDetail;if(t){const a=t.planUsedPercent??e.quotaPercent??0;return a>=99&&t.extraLabel?{pct:t.extraUsedPercent??0,label:`Base full · Extra ${t.extraUsedPercent??0}%`,isExtra:!0}:{pct:a,label:`${t.planLabel||"Base"} ${a}%`,isExtra:!1}}const n=e.quotaPercent??0;return{pct:n,label:e.quotaText||(e.quotaPercent!=null?`Used ${n}%`:"Online"),isExtra:!1}}function ge(e){e.style.height="auto",e.style.height=`${Math.min(118,Math.max(32,e.scrollHeight))}px`}function In(e){const t=Q.get(e.id),n=Ye.get(e.id),a=[...t?.messages??[]];n&&Date.now()-n.atMs<45e3&&(a.some(b=>b.role==="user"&&b.content.trim()===n.text.trim())||a.push({role:"user",content:n.text}));const s=!!(t?.isGenerating||e.botState==="working"),o=!!(t?.hasPendingApproval||e.botState==="needs_auth"),i=String(t?.approvalDetail||"").trim(),c=a.map(p=>`${p.images?.length||0}:${p.videos?.length||0}:${p.audios?.length||0}/${p.audios?.filter(b=>!!b.url).length||0}:${p.cards?.length||0}:${p.options?.length||0}:${p.links?.length||0}`).join(","),h=`${e.id}|${s?1:0}|${o?1:0}|${i.slice(0,40)}|${a.length}|${c}|${a[a.length-1]?.content.slice(-80)||""}|${t?1:0}`;if(!t&&a.length===0)return{fp:h,isWorking:s,needsApproval:o,approvalDetail:i,html:`
        <div class="skeleton-wrap">
          <div class="skel-bubble" style="width:68%;align-self:flex-start"></div>
          <div class="skel-bubble" style="width:52%;align-self:flex-end"></div>
          <div class="skel-bubble" style="width:76%;align-self:flex-start;height:66px"></div>
        </div>
      `};const l=a.length===0?`<div class="empty-state">
          <div>No messages in this conversation yet; send one to get started</div>
          <button class="btn sm" id="btn-sync-history-empty" style="margin-top:12px">↻ Resync History</button>
        </div>`:`<div class="history-top-bar">
            <button class="history-pill-btn" id="btn-load-earlier">↑ Load Earlier History</button>
          </div>`+a.map((p,b)=>{const j=(b>0?a[b-1].role:null)!==p.role,D=Array.isArray(p.images)&&p.images.length>0?`<div class="msg-imgs">${p.images.map(y=>Vt(y)).filter(Boolean).map(y=>`<img class="msg-img" src="${r(y)}" alt="" loading="lazy" />`).join("")}</div>`:"",B=Array.isArray(p.videos)&&p.videos.length>0?`<div class="msg-videos">${p.videos.map(y=>{const ae=Vt(y.poster),fe=y.url&&/^https?:\/\/[^\s"'<>]+$/i.test(y.url)?y.url:"";return fe?`<div class="msg-video-card"><video class="msg-video" controls playsinline preload="metadata"${ae?` poster="${r(ae)}"`:""} src="${r(fe)}"></video></div>`:`<div class="msg-video-card">${ae?`<img class="msg-img" src="${r(ae)}" alt="" loading="lazy" />`:""}<div class="msg-video-badge">🎬 Video generated · view or download the original on your computer</div></div>`}).join("")}</div>`:"",S=Array.isArray(p.audios)&&p.audios.length>0?`<div class="msg-audios">${p.audios.map(y=>{const ae=y.url&&(/^https?:\/\/[^\s"'<>]+$/i.test(y.url)||/^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.=_-]+)*;base64,[A-Za-z0-9+/=]+$/i.test(y.url))?y.url:"",fe=y.durationSec&&y.durationSec>0?`${y.durationSec}"`:"";return ae?`<div class="msg-audio-card"><audio class="msg-audio" controls preload="metadata" src="${r(ae)}"></audio></div>`:`<div class="msg-audio-card fallback"><span class="msg-audio-wave">${en}</span><span>Voice message${fe?` · ${fe}`:""} · Listen on desktop</span></div>`}).join("")}</div>`:"",k=Array.isArray(p.links)&&p.links.length>0?`<div class="msg-links">${p.links.filter(y=>y&&typeof y.url=="string"&&/^https?:\/\/[^\s"'<>]+$/i.test(y.url)).map(y=>`<a class="msg-link-chip" href="${r(y.url)}" target="_blank" rel="noopener noreferrer">🔗 ${r(y.label||y.url)}</a>`).join("")}</div>`:"",R=Array.isArray(p.cards)&&p.cards.length>0?`<div class="msg-cards">${p.cards.map(y=>{const ae=y.kind==="space",fe=r(y.badge||(ae?"Space":"FILE")),Jn=y.href&&/^https?:\/\/[^\s"'<>]+$/i.test(y.href)?y.href:"",sn=y.subtitle?`<div class="msg-card-sub">${r(y.subtitle)}</div>`:"";return ae?`<button type="button" class="msg-rich-card is-space" data-relay-open-space-href="${r(Jn)}" data-relay-open-space-title="${r(y.title)}"><span class="msg-card-badge space">${fe}</span><span class="msg-card-body"><span class="msg-card-title">${r(y.title)}</span>${sn}</span><span class="msg-card-arrow">›</span></button>`:`<div class="msg-rich-card is-file"><span class="msg-card-badge file">${fe}</span><span class="msg-card-body"><span class="msg-card-title">${r(y.title)}</span>${sn}</span></div>`}).join("")}</div>`:"",M=p.role==="assistant"&&Array.isArray(p.options)&&p.options.length>0?`<div class="msg-options">${p.options.map(y=>`<button type="button" class="msg-option-pill" data-relay-option="${r(y)}">${r(y)}</button>`).join("")}</div>`:"",he=p.content?Te(p.content):"",me=p.role==="user"?"user":"assistant",Dt=j?me==="assistant"?`<div class="msg-sender">
                    <span class="msg-mini-av">${e.avatarUrl?`<img src="${r(e.avatarUrl)}" alt="" />`:r(se(e.alias))}</span>
                    <span>${r(e.alias)}</span>
                  </div>`:'<div class="msg-sender user-side"><span>Me</span></div>':"";return`
            <div class="msg-row ${me}">
              ${Dt}
              <div class="bubble">${he}${D}${B}${S}${R}${k}${M}</div>
            </div>
          `}).join("");return{fp:h,isWorking:s,needsApproval:o,approvalDetail:i,html:l+(s?`<div class="msg-row assistant">
        <div class="bubble" style="display:inline-flex;align-items:center;gap:9px;color:var(--text-muted)">
          <span class="typing-dots"><i></i><i></i><i></i></span>
          <span style="font-size:13.5px">Muse is thinking…</span>
          <button class="btn-stop-gen" id="btn-stop-generation" type="button">■ Stop</button>
        </div>
      </div>`:"")}}function Ln(e){const t=e?.messages??[],n=t[t.length-1],a=`${e?.id||""}|${t.length}|${n?.status||""}|${n?.content.slice(-80)||""}`;if(t.length===0)return{fp:a,html:'<div class="empty-state">No group messages yet; @mention a member below or just send</div>'};const s=t.map(o=>{const i=o.role==="user",c=o.status==="streaming"||o.status==="pending"?'<span class="badge working"><span class="pulse-dot"></span>Replying</span>':o.status==="error"||o.status==="needs_auth"?`<span class="badge err">${o.status==="needs_auth"?"Needs Approval":"Failed"}</span>`:"";return`
        <div class="msg-row ${i?"user":"assistant"}">
          ${i?"":`<div class="msg-sender">${r(o.senderName)} ${c}</div>`}
          <div class="bubble">${Te(o.content||o.error||(o.status==="pending"?"Waiting for response…":""))}</div>
        </div>
      `}).join("");return{fp:a,html:s}}function z(){const e=m?U.hostOnline?`${m.config.mode==="relay"?"E2EE":"LAN"}${U.latencyMs!=null?` · ${U.latencyMs}ms`:""}`:U.error?"Reconnecting":"Connecting":"Mobile Relay";return`
    <div class="brand-bar">
      <div class="brand-bar-left">
        <img class="brand-mini-ico" src="./icon-192.png" alt="" />
        <span class="brand-title">Muse Manager</span>
      </div>
      <div class="brand-bar-right">
        ${m?`<button class="brand-status-pill ${v==="relay_settings"?"active":""}" id="btn-open-relay-settings" title="Mobile Relay connection settings" aria-label="Relay connection settings">
                <span class="conn-dot ${De()}"></span>
                <span id="brand-status-text">${r(e)}</span>
              </button>`:`<span class="brand-status-pill">
                <span class="conn-dot ${De()}"></span>
                <span>${r(e)}</span>
              </span>`}
        <a class="brand-gh-link" href="${En}" target="_blank" rel="noopener noreferrer" title="Muse Manager GitHub" aria-label="GitHub open-source repo">
          ${fs}
        </a>
      </div>
    </div>
  `}function Z(){if(!m)return"";const e=x?.groups.length??0,t=v==="account_chat",n=v==="spaces",a=v==="groups"||v==="group_chat",s=v==="network"||v==="network_project",o=J.some(c=>c.status==="running"),i=v==="account_settings";return`
    <nav class="bottom-tabbar" aria-label="Muse navigation">
      <button class="tabbar-btn ${t?"active":""}" data-nav-tab="account_chat">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>Chat</span>
      </button>
      <button class="tabbar-btn ${n?"active":""}" data-nav-tab="spaces">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
        <span>Spaces</span>
      </button>
      <button class="tabbar-btn ${a?"active":""}" data-nav-tab="groups">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        ${e>0?`<span class="tabbar-badge">${e}</span>`:""}
        <span>Group Chat</span>
      </button>
      <button class="tabbar-btn ${s?"active":""}" data-nav-tab="network">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2 6.4 16.8M13.2 7.2l4.4 9.6M7.5 19h9"/></svg>
        ${o?'<span class="tabbar-badge">●</span>':""}
        <span>Muse Network</span>
      </button>
      <button class="tabbar-btn ${i?"active":""}" data-nav-tab="account_settings">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Account Settings</span>
      </button>
    </nav>
  `}function ws(){if(!P)return"";const e=d?x?.accounts.find(s=>s.id===d):null,t=d?qe.get(d):null,n=t?.threads??[],a=t?.newSideChatLabel?`+ ${t.newSideChatLabel.replace(/^\+\s*/,"")}`:"+ New Chat";return`
    <div class="switcher-backdrop" id="threads-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Side chat list">
      <div class="sheet-grabber-wrap" id="btn-close-threads">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span>Side Chats · ${r(e?.alias||"Muse")}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button class="btn sm" id="btn-drawer-new-chat" data-new-side-label="${r(t?.newSideChatLabel||"")}">${r(a)}</button>
          <button class="icon-btn" id="btn-drawer-refresh-threads" style="width:30px;height:30px" title="Refresh side chat list" aria-label="Refresh side chats">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
      <div class="switcher-list">
        ${Wt&&n.length===0?'<div class="empty-state" style="padding:24px 12px">Syncing side chat list from your computer…</div>':n.length===0?`<div class="empty-state" style="padding:20px 12px">
                  <div>No side chats for this account yet; use the top-right to create or refresh</div>
                </div>`:n.map((s,o)=>`
                  <button class="thread-item ${s.active?"active":""}" data-select-thread-idx="${o}" data-thread-href="${r(s.href||"")}" data-thread-label="${r(s.title)}">
                    <div class="thread-ico">
                      ${s.isSideChat?'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>':'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'}
                      ${s.unread?'<span class="unread-dot" style="top:-2px;right:-2px"></span>':""}
                    </div>
                    <div class="thread-meta">
                      <div class="thread-title">${r(s.title)}</div>
                      ${s.preview?`<div class="thread-sub">${r(s.preview)}</div>`:""}
                    </div>
                    ${s.active?'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>':""}
                  </button>
                `).join("")}
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-drawer-go-main">💬 Main Chat</button>
        <button class="sw-foot-btn" id="btn-drawer-go-spaces">🗂️ Spaces</button>
        <button class="sw-foot-btn" id="btn-drawer-go-acc-settings">⚙️ Account Settings</button>
      </div>
    </div>
  `}function ys(){return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <div class="avatar sm" style="background:transparent"><img src="./icon-192.png" alt="Muse Manager" /></div>
          <div>
            <div class="header-title">Mobile Relay · Pair Computer</div>
            <div class="header-sub">Manage all Muse accounts on your computer from one mobile app</div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      <div class="card">
        <h2>Scan QR Code or Paste Pairing Link</h2>
        <p>In Muse Manager on your computer, open Mobile Relay in the top bar and enable the service, then scan the QR code with your phone camera to connect automatically; or copy the pairing link and paste it below:</p>
        <div class="field">
          <label for="pair-url-input">Full pairing link (click Copy Pairing Link on your computer)</label>
          <textarea id="pair-url-input" rows="3" autocapitalize="none" autocorrect="off" placeholder="Paste the full link copied from your computer (must contain #pair=... or #relay=...&room=...&key=...)"></textarea>
        </div>
        <button id="btn-pair-submit" class="btn primary" style="width:100%">Connect to Computer</button>
      </div>
      <div class="card">
        <h2>Tips</h2>
        <p>• <strong>LAN / Tailscale Direct</strong>: Zero-config direct connection when phone and computer share Wi-Fi (or Tailscale).</p>
        <p>• <strong>Remote 4G/5G Connection</strong>: Configure a free Cloudflare Worker relay URL on your computer; all conversations are transmitted with AES-256-GCM end-to-end encryption.</p>
        <p style="margin-bottom:0">• <strong>Credential Safety</strong>: For home-screen PWA compatibility, the pairing key is stored in this browser's local storage (<code>localStorage</code>); after sharing your device or screen recording, click Reset Pairing Secret on your computer to revoke the old token immediately.</p>
      </div>
    </main>
  `}function ee(){if(!N)return"";const e=jt();return`
    <div class="switcher-backdrop" id="switcher-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Switch Muse Account">
      <div class="sheet-grabber-wrap" id="btn-close-sheet">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span class="conn-dot ${De()}"></span>
          <span>Switch Muse Account (${e.length})</span>
        </div>
        <button class="icon-btn" id="btn-sw-refresh" style="width:30px;height:30px" title="Sync status and quota" aria-label="Sync status">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
      </div>
      ${e.length>0?`<div class="avatar-rail">
              ${e.map(t=>`
                    <button class="avatar-rail-btn ${v==="account_chat"&&d===t.id?"active":""}" data-switch-account="${r(t.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar lg">${t.avatarUrl?`<img src="${r(t.avatarUrl)}" alt="" />`:r(se(t.alias))}</div>
                        <span class="sw-status-dot ${Ee(t)}"></span>
                      </div>
                      <span class="avatar-rail-name">${r(t.alias)}</span>
                    </button>
                  `).join("")}
            </div>`:""}
      <div class="switcher-list">
        ${e.length===0?'<div class="empty-state" style="padding:20px 10px">No accounts yet; add one on your computer first</div>':e.map(t=>{const n=v==="account_chat"&&d===t.id,a=lt(t),s=t.botState==="needs_auth"?'<span class="badge warn">Needs Approval</span>':t.botState==="working"?'<span class="badge working"><span class="pulse-dot"></span>Working</span>':"";return`
                    <button class="switcher-item ${n?"active":""}" data-switch-account="${r(t.id)}">
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${t.pinned?"📌 ":""}${r(t.alias)}</span>
                          ${s}
                        </div>
                        <div class="sw-quota-mini">
                          <div class="quota-bar"><div class="quota-fill ${a.isExtra?"extra":a.pct>=98?"full":""}" style="width:${Math.min(100,Math.max(0,a.pct))}%"></div></div>
                          <span>${r(a.label)}</span>
                        </div>
                      </div>
                      ${n?'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>':""}
                    </button>
                  `}).join("")}
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-sw-best">⚡ Best Quota</button>
        <button class="sw-foot-btn ${v==="account_settings"?"active":""}" id="btn-sw-acc-settings">⚙️ Account Settings</button>
        <button class="sw-foot-btn ${v==="relay_settings"?"active":""}" id="btn-sw-relay-conn">🔗 Relay Connection</button>
      </div>
    </div>
  `}function Bn(){const e=jt(),t=e.find(s=>s.id===d)||e[0]||null,n=e.some(s=>s.botState==="needs_auth"),a=e.length;return`
    <button class="composer-av-btn" data-open-switcher="1" aria-expanded="${N?"true":"false"}" aria-label="Switch Muse Account">
      <div class="composer-av-circle">
        ${t?.avatarUrl?`<img src="${r(t.avatarUrl)}" alt="" />`:r(se(t?.alias||"M"))}
      </div>
      ${n?'<span class="composer-av-badge warn">!</span>':a>1?`<span class="composer-av-badge">${a}</span>`:""}
    </button>
  `}function An(){const e=O;if(!e||e.status==="idle"||e.status==="succeeded"||e.status==="failed"&&Tt===e.transferId)return"";const t=e.status==="failed",n=e.message||(t?"Transfer failed on your computer. Nothing was switched.":"Transfer is running on your computer…"),a=e.exportPath&&!n.includes(e.exportPath)?`<div class="transfer-banner-sub">Saved export file: ${r(e.exportPath)}</div>`:"";return`
    <div class="transfer-banner ${t?"error":""}" role="status">
      <div class="transfer-banner-main">
        ${t?"":'<span class="pulse-dot"></span>'}
        <div class="transfer-banner-text">
          <div>${r(n)}</div>
          ${t?a:'<div class="transfer-banner-sub">Keep Muse Manager open on your computer. You can leave this screen; Transfer keeps running there.</div>'}
        </div>
      </div>
      ${t?'<button class="btn sm" id="btn-dismiss-transfer-banner">Dismiss</button>':""}
    </div>
  `}function $s(){if(!H)return"";const e=d?x?.accounts.find(n=>n.id===d):null,t=wn(x?.accounts??[],d);return`
    <div class="switcher-backdrop" id="transfer-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Transfer chat to another account">
      <div class="sheet-grabber-wrap" id="btn-close-transfer-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>⇄ Transfer Chat to Another Account</span></div>
      </div>
      <div class="picker-hint">
        Choose the target account. Your computer will ask Muse in “${r(e?.alias||"this account")}”
        to create one complete export file of only this chat, download it, switch to the target
        account, and import the file into a new chat there so work continues from exactly where
        this chat left off. This can take a while; keep Muse Manager open on your computer.
      </div>
      <div class="switcher-list">
        ${t.length===0?'<div class="empty-state" style="padding:20px 12px">No other signed-in account is available for Transfer. Sign in to another account on your computer first.</div>':t.map(n=>{const s=[lt(n).label,n.authState==="unknown"?"Sign-in status unknown":""].filter(Boolean).join(" · ");return`
                    <button class="switcher-item" data-transfer-target="${r(n.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${n.avatarUrl?`<img src="${r(n.avatarUrl)}" alt="" />`:r(se(n.alias))}</div>
                        <span class="sw-status-dot ${Ee(n)}"></span>
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${r(n.alias)}</span></div>
                        <div class="sw-quota-mini"><span>${r(s)}</span></div>
                      </div>
                    </button>
                  `}).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-transfer-picker">Cancel</button>
      </div>
    </div>
  `}function Mn(){if(st&&L.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=yn(L,Ct),t=$e(L,q);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${L.length===0?"No skills in your library yet. Import a SKILL.md file to get started.":"No skills match your search."}</div>`:e.map(n=>{const a=At(n),s=t.includes(n.id),o=!s&&t.length>=Me,i=[`/${n.slug}`,n.description].filter(Boolean).join(" · ");return`
        <label class="switcher-item skill-item ${a?"":"disabled"}">
          <input type="checkbox" class="skill-check" data-skill-attach-id="${r(n.id)}"
            ${s?"checked":""} ${a&&!o?"":"disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${r(n.name)}</span>
              ${n.category?`<span class="badge">${r(n.category)}</span>`:""}
              ${a?"":'<span class="badge warn">Disabled</span>'}
            </span>
            ${i?`<span class="skill-sub">${r(i)}</span>`:""}
          </span>
        </label>
      `}).join("")}function Es(){if(!F)return"";const e=$e(L,q).length;return`
    <div class="switcher-backdrop" id="skill-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Attach skills to chat">
      <div class="sheet-grabber-wrap" id="btn-close-skill-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Attach Skills to Chat</span></div>
      </div>
      <div class="picker-hint">
        Pick up to ${Me} skills from your library on your computer. Each selected
        skill is attached to this chat as a SKILL.md file with a training prompt, so Muse learns
        it and keeps applying it. Disabled skills are shown but cannot be selected; enable them
        in Skills &amp; Plugins on your computer first.
      </div>
      <div class="picker-search-wrap">
        <input id="skill-picker-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${r(Ct)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="skill-picker-list">${Mn()}</div>
      <div class="picker-foot">
        <input type="file" id="skill-import-input" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden />
        <button class="btn sm" id="btn-import-skill" ${de?"disabled":""}>
          ${de?"Importing…":"Import skill file"}
        </button>
        <span class="picker-count" id="skill-picker-count">${e} selected (max ${Me})</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-skill-picker">Cancel</button>
        <button class="btn sm primary" id="btn-attach-skills"
          ${e===0||de||st||ye?"disabled":""}>
          Attach to Chat
        </button>
      </div>
    </div>
  `}function Ss(e){const t=e?x?.accounts.find(h=>h.id===e):null;if(!t)return`
      <header class="app-header">
        ${z()}
        <div class="header-main-row">
          <div class="header-left">
            <span class="conn-dot ${De()}"></span>
            <div>
              <div class="header-title">Syncing Accounts</div>
              <div class="header-sub">${r(U.error||"Connecting to your computer…")}</div>
            </div>
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="btn-refresh-snapshot" aria-label="Refresh">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${x?"No Muse accounts added on your computer yet":"Connecting to Muse Manager on your computer…"}</div>
      </main>
      ${Z()}
      ${ee()}
    `;const n=In(t);Y=n.fp;const a=x?.quickPrompts??[],s=lt(t),i=!!qe.get(t.id)?.threads?.some(h=>h.unread),c=n.isWorking?"Muse is replying…":U.error?U.error:s.label;return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <button class="icon-btn hamburger-btn" id="btn-open-threads" title="Side chats and conversations" aria-label="Side chat list">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="16" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          ${i?'<span class="unread-dot"></span>':""}
        </button>
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${t.avatarUrl?`<img src="${r(t.avatarUrl)}" alt="" />`:r(se(t.alias))}</div>
            <span class="sw-status-dot ${Ee(t)}"></span>
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${r(t.alias)}</span>
              <svg class="header-chevron ${N?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub" id="chat-header-sub">${r(c)}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="btn sm" id="btn-handoff-chat" title="Continue on best-quota account with context">↪ Handoff</button>
          <button class="btn sm" id="btn-transfer-chat" ${O?.status==="running"&&we!==null?"disabled":""}
            title="${O?.status==="running"?"Chat transfer in progress on your computer…":"Transfer this chat to another account: exports this chat in full, then imports it into a new chat in the account you choose"}">⇄ ${O?.status==="running"&&we!==null?"Transferring…":"Transfer"}</button>
          <button class="icon-btn" id="btn-new-chat" title="New Chat" aria-label="New Chat">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <button class="icon-btn" id="btn-refresh-chat" title="Refresh messages" aria-label="Refresh messages">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <div id="approval-banner-slot">
      ${xn(n.needsApproval,n.approvalDetail)}
    </div>
    <div id="transfer-banner-slot">${An()}</div>
    <div class="chat-messages" id="chat-messages-scroll">${n.html}</div>
    ${Be&&a.length?`<div class="quick-chips">
            ${a.map(h=>`<button class="chip" data-quick-prompt="${r(h.content)}">${r(h.label)}</button>`).join("")}
          </div>`:""}
    ${re.length>0?`<div class="pending-photos-bar">
            ${re.map((h,l)=>`<div class="pending-photo-item">
                  <img src="${r(h.dataUrl)}" alt="" />
                  <button type="button" class="pending-photo-del" data-remove-photo="${l}" aria-label="Remove image">✕</button>
                </div>`).join("")}
          </div>`:""}
    <div class="composer-bar">
      ${Bn()}
      <div class="composer-pill">
        <input type="file" id="chat-photo-input" accept="image/*" multiple hidden />
        <button class="composer-inline-btn voice-wave-btn ${rt==="chat-input"?"listening":""}" id="btn-voice-chat" type="button" title="Voice to text" aria-label="Voice input">
          ${en}
        </button>
        <button class="composer-inline-btn" id="btn-pick-photo" type="button" title="Send image" aria-label="Send image">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
        </button>
        <button class="composer-inline-btn composer-skills-btn" id="btn-open-skill-picker" type="button"
          ${ye?"disabled":""}
          title="Attach skill file(s) from your Skill Library to this chat with a training prompt"
          aria-label="Attach skills to this chat">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>${ye?"Attaching…":"Skills"}</span>
        </button>
        ${a.length?`<button class="composer-inline-btn ${Be?"active":""}" id="btn-toggle-prompts" title="Quick prompts" aria-label="Quick prompts">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              </button>`:""}
        <textarea id="chat-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message ${r(t.alias)} …"></textarea>
        <button id="btn-send-chat" class="send-btn" ${ve?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${ke?`<div class="img-lightbox" id="img-lightbox">
            <button type="button" class="img-lightbox-close" id="btn-close-lightbox" aria-label="Close preview">✕</button>
            <img src="${r(ke)}" alt="" />
          </div>`:""}
    ${Z()}
    ${ws()}
    ${ee()}
    ${$s()}
    ${Es()}
  `}function xs(e){wt=gs();const n=`<script>
(function(){
var __nonce = ${JSON.stringify(wt)};
document.addEventListener("click", function(ev) {
  var t = ev.target && ev.target.closest ? ev.target.closest('[data-muse-act-id], a, button, [role="button"], [role="tab"], [role="switch"], input[type="checkbox"]') : null;
  if (!t) return;
  var actId = t.getAttribute("data-muse-act-id") || "";
  var label = ((t.innerText || t.getAttribute("aria-label") || t.getAttribute("title") || "") + "").replace(/\\s+/g, " ").trim().slice(0, 80);
  if (actId || label) {
    ev.preventDefault();
    ev.stopPropagation();
    window.parent.postMessage({ type: "__muse_phone_space_act__", nonce: __nonce, actId: actId, label: label }, "*");
  }
}, true);
})();
<\/script>`,a=`<style>
  *, *::before, *::after { box-sizing: border-box !important; }
  html, body {
    margin: 0 !important;
    padding: 12px 14px 36px !important;
    width: 100% !important;
    max-width: 100vw !important;
    height: auto !important;
    min-height: 100% !important;
    overflow-x: hidden !important;
    overflow-y: auto !important;
    -webkit-overflow-scrolling: touch !important;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  }
  .sr-only, .visually-hidden, [hidden] { display: none !important; }
  img, video, svg, canvas, table, pre { max-width: 100% !important; height: auto; }
  table { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  pre { overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
  @media (max-width: 600px) {
    [style*="min-width"] { min-width: 0 !important; }
    [style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }
  }
  a, button, [role="button"], [role="tab"], [data-muse-act-id] {
    cursor: pointer !important;
    -webkit-tap-highlight-color: rgba(0, 100, 224, 0.14);
  }
</style>`;if(e.spaceIsFullDoc&&e.spaceHtml){let B=cn(e.spaceHtml,!0);const S='<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />';return/<head[^>]*>/i.test(B)?B=B.replace(/<head([^>]*)>/i,`<head$1>${S}${a}`):B=`${S}${a}${B}`,/<\/body>/i.test(B)?B=B.replace(/<\/body>/i,`${n}</body>`):B+=n,B}const s=(e.spaceCss||"").replace(/<\/style/gi,"<\\/style"),o=cn(e.spaceHtml||"",!1),i=(e.spaceLinks??[]).filter(B=>/^https?:\/\//i.test(B)).slice(0,16).map(B=>`<link rel="stylesheet" href="${r(B)}" />`).join(`
`),c=/^https?:\/\//i.test(e.spaceBaseUrl||"")?e.spaceBaseUrl:/^https?:\/\//i.test(e.url||"")?e.url:"https://muse.ai/",h=e.spaceHtmlClass?` class="${r(e.spaceHtmlClass)}"`:"",l=e.spaceHtmlTheme?` data-theme="${r(e.spaceHtmlTheme)}"`:"",u=e.spaceHtmlStyle?` style="${r(e.spaceHtmlStyle)}"`:"",p=ln(e.spaceBg),b=ln(e.spaceColor),j=!p||p==="rgba(0, 0, 0, 0)"||p==="transparent"?"":`background:${p};`,D=b?`color:${b};`:"";return`<!doctype html>
<html${h}${l}${u}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />
<base href="${r(c)}" target="_blank" />
${i}
<style>${s}</style>
${a}
<style>
  html, body { ${j} ${D} }
  body > div, body > main, body > section {
    max-width: 100% !important;
    height: auto !important;
    min-height: 0 !important;
    position: static !important;
    transform: none !important;
  }
</style>
</head>
<body>
${o}
${n}
</body>
</html>`}function Is(){const e=d?x?.accounts.find(i=>i.id===d):null;if(Ue!==!1&&d){const i=pt.get(d),c=xt(i?.snapshotDataUrl),h=!!c;return`
      <header class="app-header">
        ${z()}
        <div class="header-main-row">
          <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
            <div class="sw-av-wrap">
              <div class="avatar sm">${e?.avatarUrl?`<img src="${r(e.avatarUrl)}" alt="" />`:r(se(e?.alias||"M"))}</div>
              ${e?`<span class="sw-status-dot ${Ee(e)}"></span>`:""}
            </div>
            <div style="min-width:0;text-align:left">
              <div class="header-title-row">
                <span class="header-title">Spaces · ${r(e?.alias||"Muse")}</span>
                <svg class="header-chevron ${N?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
              </div>
              <div class="header-sub">Muse mobile web sync · tap and swipe to control</div>
            </div>
          </button>
          <div class="header-actions">
            <button class="icon-btn" id="btn-mirror-back" title="Back to previous page" aria-label="Back">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button class="icon-btn" id="btn-mirror-refresh" title="Refresh view" aria-label="Refresh view">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      <div class="space-full-wrap" style="background:#f5f7fa;touch-action:none">
        ${h?`<div id="mobile-mirror-stage" style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none">
                <img id="mobile-mirror-img" src="${r(c)}" alt="Muse Spaces" draggable="false" style="max-width:100%;max-height:100%;width:auto;height:auto;display:block;pointer-events:none;background:#fff" />
              </div>`:`<div class="empty-state" style="padding:36px 20px">
                <div style="font-size:14px;font-weight:600;margin-bottom:6px">Loading ${r(e?.alias||"Muse")} mobile Space…</div>
                <div style="font-size:12px;color:var(--text-muted)">First open syncs this account's Muse mobile web page; takes about 2–3 seconds</div>
              </div>`}
        <div id="mobile-mirror-busy" class="space-mirror-progress" style="display:${ze?"block":"none"}">
          <div class="space-mirror-progress-bar"></div>
        </div>
      </div>
      ${Z()}
      ${ee()}
    `}if(C&&C.accountId===d){const i=C,c=i.tabs??[],h=i.items??[],l=i.actions??[],u=i.messages??[],p=(i.spaceHtml||"").trim(),b=/<(?:img|svg|table|canvas|h1|h2|h3|article|section|button)/i.test(p),$=typeof i.visibleTextLen=="number"?i.visibleTextLen:p.replace(/<[^>]+>/g,"").trim().length,j=p.length>=40&&($>=10||b||!!i.spaceIsFullDoc),D=xt(i.snapshotDataUrl),B=!!D,S=i.diag?`Source: ${i.diag.source||"main"} · Subframes: ${i.diag.childFrames??0}/${i.diag.iframeCount??0}`:"";return`
      <header class="app-header">
        ${z()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-spaces-list" aria-label="Back to Spaces list">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div style="min-width:0">
              <div class="header-title">${r(i.title)}</div>
              <div class="header-sub">${r(e?.alias||"Muse")} · Spaces</div>
            </div>
          </div>
          <div class="header-actions">
            ${i.hasComposer||u.length>0?'<button class="btn sm primary" id="btn-space-open-chat">💬 Chat</button>':""}
            <button class="icon-btn" id="btn-refresh-space-detail" title="Refresh Space" aria-label="Refresh Space">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      ${j?`<div class="space-full-wrap">
              <iframe id="space-live-iframe" class="space-full-iframe" sandbox="allow-scripts"></iframe>
              ${ce||ne?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
            </div>`:B?`<div class="space-full-wrap" style="overflow-y:auto;-webkit-overflow-scrolling:touch">
                <div class="space-snap-stage" id="space-mirror-stage" style="width:100%">
                  <img class="space-mirror-img" id="space-mirror-img" src="${r(D)}" alt="${r(i.title)}" draggable="false" />
                </div>
                ${ce||ne?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
              </div>`:`<main class="main-scroll">
                ${c.length>0?`<div class="sub-tabs">
                        ${c.map(k=>`<button class="sub-tab ${k.active?"active":""}" data-open-space-href="${r(k.href||"")}" data-open-space-label="${r(k.label)}">${r(k.label)}</button>`).join("")}
                      </div>`:""}
                ${l.length>0?`<div class="action-pills">
                        ${l.slice(0,6).map(k=>`<button class="chip" data-space-action="${r(k.label)}">${r(k.label)}</button>`).join("")}
                      </div>`:""}
                ${h.length>0?`<div class="spaces-list" style="margin-bottom:12px">
                        ${h.map(k=>`
                          <button class="space-card" data-open-space-href="${r(k.href||"")}" data-open-space-label="${r(k.title)}">
                            <div class="space-card-meta">
                              <div class="space-card-title">${r(k.title)}</div>
                              ${k.subtitle?`<div class="space-card-sub">${r(k.subtitle)}</div>`:""}
                            </div>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
                          </button>
                        `).join("")}
                      </div>`:""}
                <div class="card">
                  <h2>${r(i.title)}</h2>
                  <p style="margin-bottom:10px">Space content is loading on your computer; tap Resync below, or open the Space on your computer first.</p>
                  ${S?`<p style="font-size:11px;color:var(--text-muted);margin-bottom:10px">${r(S)}</p>`:""}
                  <div style="display:flex;gap:8px">
                    <button class="btn primary sm" id="btn-refresh-space-empty" style="flex:1">↻ Resync</button>
                    <button class="btn sm" id="btn-spaces-focus-desktop" style="flex:1">🖥️ Show on Computer</button>
                  </div>
                </div>
              </main>`}
      ${Z()}
      ${ee()}
    `}const t=d?Mt.get(d):null,n=d?qe.get(d)?.spaces??[]:[],a=t?.items&&t.items.length>0?t.items.filter(i=>!i.isToggle&&i.title&&i.title.length>=2).slice(0,24).map((i,c)=>({id:i.href||`sp_item_${c}`,title:i.title,preview:i.subtitle||"",href:i.href||""})):[],s=(t?.spaces&&t.spaces.length>0?t.spaces:n.length>0?n:a)??[],o=t?.newSpaceLabel||"";return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${r(e.avatarUrl)}" alt="" />`:r(se(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${Ee(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">Spaces · ${r(e?.alias||"Muse")}</span>
              <svg class="header-chevron ${N?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${s.length>0?`Total ${s.length} Spaces · tap to sync web page`:"Sync this account's Muse Spaces"}</div>
          </div>
        </button>
        <div class="header-actions">
          ${o?`<button class="btn sm" id="btn-new-space" data-new-space-label="${r(o)}">+ New</button>`:""}
          <button class="icon-btn" id="btn-refresh-spaces" title="Refresh Spaces list" aria-label="Refresh Space">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${ne&&s.length===0?`<div class="skeleton-wrap">
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
            </div>`:s.length>0?`<div class="spaces-list">
                ${s.map(i=>`
                  <button class="space-card" data-open-space-href="${r(i.href||"")}" data-open-space-label="${r(i.title)}">
                    <div class="thread-ico">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
                      ${i.unread?'<span class="unread-dot" style="top:-2px;right:-2px"></span>':""}
                    </div>
                    <div class="space-card-meta">
                      <div class="space-card-title">${r(i.title)}</div>
                      ${i.preview?`<div class="space-card-sub">${r(i.preview)}</div>`:""}
                    </div>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                `).join("")}
              </div>`:`<div class="card">
                <h2>${r(e?.alias||"Current Account")} · Spaces</h2>
                <p>No Spaces list scanned yet; resync, or view the live page currently open on your computer.</p>
                <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
                  <button class="btn primary sm" id="btn-spaces-reload" style="flex:1">↻ Resync List</button>
                  <button class="btn sm" id="btn-spaces-live-current" style="flex:1">🖥️ View Live Page</button>
                </div>
                <div style="margin-top:8px">
                  <button class="btn sm" id="btn-spaces-focus-desktop" style="width:100%">Bring this account to the foreground on your computer</button>
                </div>
              </div>`}
    </main>
    ${Z()}
    ${ee()}
  `}function Tn(e){switch(e){case"draft":return"Draft";case"ready":return"Ready";case"running":return"Running";case"paused":return"Paused";case"done":return"Done";case"failed":return"Failed";case"cancelled":return"Cancelled";case"pending":return"Pending";case"blocked":return"Blocked";default:return e||"Unknown"}}function Ls(e){return e==="done"?"ok":e==="running"?"working":e==="failed"||e==="cancelled"?"err":e==="paused"||e==="blocked"?"warn":""}function at(e){const t=e==="running"?'<span class="pulse-dot"></span>':"";return`<span class="badge ${Ls(e)}">${t}${r(Tn(e))}</span>`}function Cn(e){if(!e||!Number.isFinite(e))return"";try{return new Date(e).toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}catch{return""}}function Bs(e){const t=e||{},n=(t.pending||0)+(t.running||0)+(t.done||0)+(t.failed||0)+(t.blocked||0),a=typeof t.total=="number"&&t.total>0?t.total:n;if(a===0)return"No tasks yet";const s=[`${t.done||0}/${a} tasks done`];return t.running&&s.push(`${t.running} running`),t.failed&&s.push(`${t.failed} failed`),t.blocked&&s.push(`${t.blocked} blocked`),s.join(" · ")}function Rt(e){return(e||[]).map(t=>L.find(n=>n.id===t)?.name||t).filter(Boolean).join(", ")}function Xt(e,t){return t?e.members.find(n=>n.accountId===t)?.alias||x?.accounts.find(n=>n.id===t)?.alias||t:"Unassigned"}function Ze(){return!!(A||I||te||X)}function As(){const e=Et;return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Muse Network</div>
            <div class="header-sub">Your accounts as one project team, integrated by one member</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="btn sm primary" id="btn-network-new">+ New Project</button>
          <button class="icon-btn" id="btn-network-refresh" aria-label="Refresh projects" ${e?"disabled":""}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${Et&&!Gt?'<div class="empty-state">Loading Muse Network projects from your computer…</div>':Je&&J.length===0?`<div class="card">
                <h2>Could not load Muse Network</h2>
                <p>${r(Je)}</p>
                <button class="btn primary sm" id="btn-network-retry-list">Retry</button>
              </div>`:J.length===0?`<div class="empty-state">
                  <div>No Muse Network projects yet. Create one, give each signed-in account a responsibility, then Auto-plan or add tasks and Run.</div>
                  <button class="btn primary sm" id="btn-network-new-empty" style="margin-top:14px">+ New Project</button>
                </div>`:`<div class="section-list">
                  ${J.map(t=>`
                    <article class="group-card" data-open-network-project="${r(t.id)}">
                      <div class="acc-top">
                        <div class="avatar" style="background:linear-gradient(135deg,#0ea5e9,#6366f1)">N</div>
                        <div class="acc-meta">
                          <div class="acc-name-row">
                            <span class="acc-name">${r(t.name||"Untitled project")}</span>
                            ${at(t.status)}
                          </div>
                          <div class="acc-email">${r(t.goal||"No goal set")}</div>
                          <div class="network-card-meta">${t.memberCount} member${t.memberCount===1?"":"s"} · ${r(Bs(t.taskCounts))}${t.updatedAtMs?` · Updated ${r(Cn(t.updatedAtMs))}`:""}</div>
                        </div>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                      </div>
                    </article>
                  `).join("")}
                </div>`}
    </main>
    ${Z()}
    ${ee()}
    ${Nn()}
    ${Rn()}
  `}function Ms(e,t){const n=!!w||T,a=t.dependsOn.map(h=>e.tasks.find(l=>l.id===h)?.title||h).filter(Boolean),s=Rt(t.skillIds),o=t.status==="failed"||t.status==="blocked",i=t.status!=="running"&&t.status!=="done",c=e.status!=="running"&&!T;return`
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${r(t.title||"Untitled task")}</div>
        ${at(t.status)}
      </div>
      <div class="network-task-meta">
        <span>👤 ${r(Xt(e,t.assigneeAccountId))}</span>
        ${a.length?`<span>⛓ After: ${r(a.join(", "))}</span>`:""}
        ${s?`<span>✦ ${r(s)}</span>`:""}
      </div>
      ${t.instructions?`<div class="network-task-instructions">${r(t.instructions)}</div>`:""}
      ${t.error?`<details class="network-details" open>
              <summary>Error</summary>
              <div class="network-result error">${Te(t.error)}</div>
            </details>`:""}
      ${t.result?`<details class="network-details" ${t.status==="done"?"":"open"}>
              <summary>Result</summary>
              <div class="network-result">${Te(t.result)}</div>
            </details>`:""}
      <div class="network-task-actions">
        ${o?`<button class="btn sm primary" data-network-retry-task="${r(t.id)}" ${n?"disabled":""}>↻ Retry</button>`:""}
        ${i?`<button class="btn sm" data-network-reassign-task="${r(t.id)}" ${n?"disabled":""}>Reassign</button>`:""}
        <span class="picker-foot-spacer"></span>
        ${c?`<button class="btn sm" data-network-edit-task="${r(t.id)}" ${n?"disabled":""}>Edit</button>`:""}
        ${c?`<button class="btn sm danger" data-network-delete-task="${r(t.id)}" ${n?"disabled":""}>Delete</button>`:""}
      </div>
    </article>
  `}function Ts(){const e=E;if(!e)return`
      <header class="app-header">
        ${z()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <div class="header-title">Muse Network</div>
              <div class="header-sub">${Qe?"Loading project from your computer…":"Project unavailable"}</div>
            </div>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${Qe?"Loading project…":"This project could not be loaded. Go back and try again."}</div>
      </main>
      ${Z()}
      ${ee()}
    `;const t=!!w,n=e.status==="running",a=e.status==="paused",s=!n&&!T,o=!n&&!a&&!T&&e.tasks.length>0&&e.members.length>0,i=e.tasks.filter(h=>h.status==="done").length,c=`
    <div class="network-controls">
      ${T?'<button class="btn sm primary" disabled><span class="pulse-dot"></span> Auto-planning…</button>':n?`<button class="btn sm" id="btn-network-pause" ${t?"disabled":""}>⏸ Pause</button>
               <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:a?`<button class="btn sm primary" id="btn-network-resume" ${t?"disabled":""}>▶ Resume</button>
                 <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:`<button class="btn sm" id="btn-network-plan" ${t||e.members.length===0?"disabled":""} title="Ask the coordinator/integrator to propose tasks from the goal and member responsibilities">✦ Auto-plan</button>
                 <button class="btn sm primary" id="btn-network-run" ${t||!o?"disabled":""} title="${e.tasks.length===0?"Add tasks or Auto-plan first":e.members.length===0?"Add team members first":"Run this project on your computer"}">▶ ${e.status==="done"||e.status==="failed"||e.status==="cancelled"?"Run Again":"Run"}</button>`}
      <button class="btn sm" id="btn-network-edit-project" ${t||!s?"disabled":""} title="${n?"Pause the run before editing the project":"Edit name, goal, and team"}">Edit Project</button>
      <button class="btn sm danger" id="btn-network-delete-project" ${t||n||T?"disabled":""}>Delete</button>
    </div>
    ${T?'<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Auto-planning on your computer…</div><div class="transfer-banner-sub">Proposed tasks will appear below. Review and edit them before you Run.</div></div></div></div>':n?`<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Project is running on your computer (${i}/${e.tasks.length} tasks done).</div><div class="transfer-banner-sub">Keep Muse Manager open there. This board refreshes automatically.</div></div></div></div>`:""}
  `;return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${r(e.name||"Untitled project")}</div>
            <div class="header-sub">${r(Tn(e.status))} · ${e.members.length} members · ${i}/${e.tasks.length} tasks done</div>
          </div>
        </div>
        <div class="header-actions">
          ${at(e.status)}
          <button class="icon-btn" id="btn-network-refresh-project" aria-label="Refresh project" ${Qe?"disabled":""}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${c}
      <div class="card network-section">
        <h2>Goal</h2>
        <p style="margin-bottom:0">${r(e.goal||"No goal set. Edit the project to add one.")}</p>
      </div>
      <div class="card network-section">
        <h2>Team</h2>
        ${e.members.length===0?'<p style="margin-bottom:0">No members yet. Edit the project and pick signed-in accounts.</p>':`<div class="network-member-list">
                ${e.members.map(h=>{const l=x?.accounts.find(p=>p.id===h.accountId),u=Rt(h.skillIds);return`
                    <div class="network-member-row">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${l?.avatarUrl?`<img src="${r(l.avatarUrl)}" alt="" />`:r(se(h.alias||l?.alias||"M"))}</div>
                        ${l?`<span class="sw-status-dot ${Ee(l)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${r(h.alias||l?.alias||h.accountId)}</span>
                          <span class="badge ${h.role==="integrator"?"ok":h.role==="coordinator"?"working":""}">${r(h.role)}</span>
                        </div>
                        <div class="network-member-sub">${r(h.responsibility||"No responsibility set")}${u?` · ✦ ${r(u)}`:""}</div>
                      </div>
                    </div>`}).join("")}
              </div>`}
      </div>
      <div class="network-section-head">
        <h2>Task Board</h2>
        <button class="btn sm primary" id="btn-network-add-task" ${t||!s?"disabled":""} title="${n?"Pause the run before adding tasks":"Add a task"}">+ Add Task</button>
      </div>
      ${e.tasks.length===0?'<div class="card"><p style="margin-bottom:0">No tasks yet. Tap <strong>Auto-plan</strong> to have the team propose tasks from the goal, review and edit them here, then Run — or add tasks manually.</p></div>':`<div class="network-task-list">${e.tasks.map(h=>Ms(e,h)).join("")}</div>`}
      ${e.finalResult?`<div class="card network-section">
              <h2>Final Result</h2>
              <div class="network-result">${Te(e.finalResult)}</div>
            </div>`:""}
      <div class="card network-section">
        <h2>Activity</h2>
        ${e.activityLog.length===0?'<p style="margin-bottom:0">No activity yet.</p>':`<div class="network-activity-list">
                ${[...e.activityLog].reverse().slice(0,80).map(h=>`
                  <div class="network-activity-row">
                    <span class="network-activity-time">${r(Cn(h.atMs))}</span>
                    <span>${r(h.message)}</span>
                  </div>`).join("")}
              </div>`}
      </div>
    </main>
    ${Z()}
    ${ee()}
    ${Nn()}
    ${Cs()}
    ${Ns()}
    ${Rn()}
  `}function Nn(){const e=A;if(!e)return"";const t=jt(),n=new Map(e.members.map(c=>[c.accountId,c])),a=e.members.filter(c=>!t.some(h=>h.id===c.accountId)),s=!J.some(c=>c.id===e.id)&&E?.id!==e.id,o=w==="save",i=(c,h,l,u,p)=>{const b=n.get(c),$=!!b;return`
      <div class="network-editor-member ${$?"selected":""}">
        <label class="network-editor-member-head">
          <input type="checkbox" class="skill-check" data-network-member-toggle="${r(c)}"
            data-network-member-alias="${r(h)}" ${$?"checked":""} ${u||$?"":"disabled"} />
          <span class="avatar sm">${l?`<img src="${r(l)}" alt="" />`:r(se(h))}</span>
          <span class="sw-meta">
            <span class="sw-name-row"><span class="sw-name">${r(h)}</span>${p?`<span class="badge warn">${r(p)}</span>`:""}</span>
          </span>
        </label>
        ${b?`<div class="network-editor-member-fields">
                <div class="field">
                  <label>Responsibility</label>
                  <input type="text" data-network-member-responsibility="${r(c)}"
                    placeholder="e.g. Research and draft the outline"
                    value="${r(b.responsibility)}" />
                </div>
                <div class="network-editor-inline">
                  <div class="field" style="flex:1">
                    <label>Role</label>
                    <select class="network-select" data-network-member-role="${r(c)}">
                      <option value="worker" ${b.role==="worker"?"selected":""}>Worker</option>
                      <option value="integrator" ${b.role==="integrator"?"selected":""}>Integrator (combines everyone's work)</option>
                      <option value="coordinator" ${b.role==="coordinator"?"selected":""}>Coordinator (plans &amp; assigns)</option>
                    </select>
                  </div>
                  <button class="btn sm" data-network-member-skills="${r(c)}" type="button">
                    ✦ Skills${b.skillIds.length?` (${b.skillIds.length})`:""}
                  </button>
                </div>
                ${b.skillIds.length?`<div class="network-member-sub">✦ ${r(Rt(b.skillIds))}</div>`:""}
              </div>`:""}
      </div>
    `};return`
    <div class="switcher-backdrop" id="network-editor-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${s?"New Muse Network project":"Edit Muse Network project"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-editor"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${s?"New Muse Network Project":"Edit Project"}</span></div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-project-name">Project name</label>
          <input id="network-project-name" type="text" placeholder="e.g. Launch landing page"
            value="${r(e.name)}" />
        </div>
        <div class="field">
          <label for="network-project-goal">Goal</label>
          <textarea id="network-project-goal" rows="4" placeholder="What should the team deliver together? The coordinator/integrator uses this to plan and combine the work.">${r(e.goal)}</textarea>
        </div>
        <div class="network-editor-label">Team members (signed-in accounts)</div>
        <div class="picker-hint" style="padding:0 0 8px">Pick the accounts on the team, give each a responsibility, and mark one as <strong>Integrator</strong> to combine everyone's work into the final result.</div>
        ${t.length===0&&a.length===0?'<div class="empty-state" style="padding:18px 10px">No accounts yet; add and sign in to accounts on your computer first.</div>':t.map(c=>i(c.id,c.alias,c.avatarUrl,c.authState!=="logged_out",c.authState==="logged_out"?"Signed out":c.authState==="unknown"?"Sign-in unknown":"")).join("")+a.map(c=>i(c.accountId,c.alias||c.accountId,null,!1,"Not in account list")).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-count">${e.members.length} member${e.members.length===1?"":"s"} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-editor" ${o?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-project" ${o?"disabled":""}>${o?"Saving…":s?"Create Project":"Save Project"}</button>
      </div>
    </div>
  `}function Cs(){const e=I,t=E;if(!e||!t)return"";const n=!t.tasks.some(c=>c.id===e.id),a=w==="save",s=t.tasks.filter(c=>c.id!==e.id),o=new Map(t.tasks.map(c=>[c.id,c])),i=c=>{const h=new Set,l=[c];for(;l.length>0;){const u=l.pop();if(u===e.id)return!0;if(!h.has(u)){h.add(u);for(const p of o.get(u)?.dependsOn??[])l.push(p)}}return!1};return`
    <div class="switcher-backdrop" id="network-task-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${n?"Add task":"Edit task"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-task"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${n?"Add Task":"Edit Task"}</span>${at(e.status)}</div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-task-title">Title</label>
          <input id="network-task-title" type="text" placeholder="e.g. Draft the outline" value="${r(e.title)}" />
        </div>
        <div class="field">
          <label for="network-task-instructions">Instructions</label>
          <textarea id="network-task-instructions" rows="5" placeholder="What exactly should the assignee do, and what should they hand back?">${r(e.instructions)}</textarea>
        </div>
        <div class="field">
          <label for="network-task-assignee">Assignee</label>
          <select id="network-task-assignee" class="network-select">
            <option value="" ${e.assigneeAccountId?"":"selected"}>Unassigned</option>
            ${t.members.map(c=>`<option value="${r(c.accountId)}" ${e.assigneeAccountId===c.accountId?"selected":""}>${r(c.alias||c.accountId)} (${r(c.role)})</option>`).join("")}
          </select>
        </div>
        <div class="network-editor-label">Depends on (must finish first)</div>
        ${s.length===0?'<div class="picker-hint" style="padding:0 0 8px">No other tasks yet.</div>':`<div class="network-dep-list">
                ${s.map(c=>{const h=i(c.id)&&!e.dependsOn.includes(c.id);return`
                  <label class="switcher-item skill-item ${h?"disabled":""}">
                    <input type="checkbox" class="skill-check" data-network-task-dep="${r(c.id)}"
                      ${e.dependsOn.includes(c.id)?"checked":""} ${h?"disabled":""} />
                    <span class="sw-meta">
                      <span class="sw-name-row"><span class="sw-name">${r(c.title||"Untitled task")}</span>${at(c.status)}</span>
                      <span class="skill-sub">${r(Xt(t,c.assigneeAccountId))}${h?" · would create a dependency cycle":""}</span>
                    </span>
                  </label>`}).join("")}
              </div>`}
        <div class="network-editor-inline" style="margin-top:10px">
          <button class="btn sm" id="btn-network-task-skills" type="button">✦ Task Skills${e.skillIds.length?` (${e.skillIds.length})`:""}</button>
          ${e.skillIds.length?`<span class="network-member-sub">✦ ${r(Rt(e.skillIds))}</span>`:""}
        </div>
        ${e.error?`<div class="network-result error" style="margin-top:10px">${Te(e.error)}</div>`:""}
        ${e.result?`<details class="network-details"><summary>Current result</summary><div class="network-result">${Te(e.result)}</div></details>`:""}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-task" ${a?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-task" ${a?"disabled":""}>${a?"Saving…":n?"Add Task":"Save Task"}</button>
      </div>
    </div>
  `}function Ns(){const e=E;if(!e||!te)return"";const t=e.tasks.find(a=>a.id===te);if(!t)return"";const n=!!w;return`
    <div class="switcher-backdrop" id="network-reassign-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Reassign task">
      <div class="sheet-grabber-wrap" id="btn-close-network-reassign"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>Reassign Task</span></div>
      </div>
      <div class="picker-hint">Choose who should take over “${r(t.title||"this task")}” (currently ${r(Xt(e,t.assigneeAccountId))}).</div>
      <div class="switcher-list">
        ${e.members.length===0?'<div class="empty-state" style="padding:20px 12px">No team members yet. Edit the project to add members first.</div>':e.members.map(a=>{const s=x?.accounts.find(i=>i.id===a.accountId),o=t.assigneeAccountId===a.accountId;return`
                    <button class="switcher-item ${o?"active":""}" data-network-reassign-to="${r(a.accountId)}" ${n||o?"disabled":""}>
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${s?.avatarUrl?`<img src="${r(s.avatarUrl)}" alt="" />`:r(se(a.alias||s?.alias||"M"))}</div>
                        ${s?`<span class="sw-status-dot ${Ee(s)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${r(a.alias||s?.alias||a.accountId)}</span><span class="badge">${r(a.role)}</span>${o?'<span class="badge ok">Current</span>':""}</div>
                        <div class="sw-quota-mini"><span>${r(a.responsibility||"No responsibility set")}</span></div>
                      </div>
                    </button>`}).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-network-reassign">Cancel</button>
      </div>
    </div>
  `}function jn(){if(_e&&L.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=yn(L,Nt);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${L.length===0?"No skills in your library yet. Import a SKILL.md file from a chat's Skills picker or Skills & Plugins on your computer.":"No skills match your search."}</div>`:e.map(t=>{const n=At(t),a=ue.includes(t.id),s=[`/${t.slug}`,t.description].filter(Boolean).join(" · ");return`
        <label class="switcher-item skill-item ${!n&&!a?"disabled":""}">
          <input type="checkbox" class="skill-check" data-network-skill-id="${r(t.id)}"
            ${a?"checked":""} ${n||a?"":"disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${r(t.name)}</span>
              ${t.category?`<span class="badge">${r(t.category)}</span>`:""}
              ${n?"":'<span class="badge warn">Disabled</span>'}
            </span>
            ${s?`<span class="skill-sub">${r(s)}</span>`:""}
          </span>
        </label>
      `}).join("")}function Rn(){if(!X)return"";const e=X.kind==="task"?"this task":(()=>{const t=A?.members.find(n=>n.accountId===X?.accountId);return t?.alias?`“${t.alias}”`:"this member"})();return`
    <div class="switcher-backdrop network-skill-backdrop" id="network-skill-backdrop"></div>
    <div class="switcher-sheet network-skill-sheet" role="dialog" aria-modal="true" aria-label="Pick skills">
      <div class="sheet-grabber-wrap" id="btn-close-network-skills"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Skills for ${r(e)}</span></div>
      </div>
      <div class="picker-hint">Selected skills are attached for ${r(e)} when their work runs. Disabled skills can be removed but not newly selected; enable them in Skills &amp; Plugins on your computer first.</div>
      <div class="picker-search-wrap">
        <input id="network-skill-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${r(Nt)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="network-skill-list">${jn()}</div>
      <div class="picker-foot">
        <span class="picker-count" id="network-skill-count">${ue.length} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-skills">Cancel</button>
        <button class="btn sm primary" id="btn-apply-network-skills">Apply Skills</button>
      </div>
    </div>
  `}function js(){const e=x?.groups??[];return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Multi-Account Group Chat</div>
            <div class="header-sub">Supports @members and @Muse auto-routing</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn" id="btn-refresh-snapshot" aria-label="Refresh">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${e.length===0?'<div class="empty-state">No group chats created on your computer yet; create one in Group Chat there</div>':`<div class="section-list">
              ${e.map(t=>`
                  <article class="group-card" data-open-group="${r(t.id)}">
                    <div class="acc-top">
                      <div class="avatar" style="background:linear-gradient(135deg,#6366f1,#8b5cf6)">G</div>
                      <div class="acc-meta">
                        <div class="acc-name-row">
                          <span class="acc-name">${r(t.name)}</span>
                          <span class="badge">${t.members.length} members</span>
                        </div>
                        <div class="acc-email">${r(t.lastPreview||`${t.messageCount} messages`)}</div>
                      </div>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                    </div>
                  </article>
                `).join("")}
            </div>`}
    </main>
    ${Z()}
    ${ee()}
  `}function Rs(e){const t=tt.get(e)||x?.groups.find(s=>s.id===e),n=Ln(t);nt=n.fp;const a=t?.members??[];return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-groups" aria-label="Back to group list">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${r(t?.name||"Group Chat")}</div>
            <div class="header-sub">${a.length} members · ${r(t?.workflowMode||"parallel")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn" id="btn-refresh-group" aria-label="Refresh group chat">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <div class="chat-messages" id="chat-messages-scroll">${n.html}</div>
    <div class="quick-chips">
      <button class="chip" data-mention="@Muse ">@Muse Auto-Route</button>
      ${a.map(s=>`<button class="chip" data-mention="@${r(s.name)} ">@${r(s.name)}</button>`).join("")}
    </div>
    <div class="composer-bar">
      ${Bn()}
      <div class="composer-pill">
        <button class="composer-inline-btn voice-wave-btn ${rt==="group-input"?"listening":""}" id="btn-voice-group" type="button" title="Voice to text" aria-label="Voice input">
          ${en}
        </button>
        <textarea id="group-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message the group; @mention members or @Muse…"></textarea>
        <button id="btn-send-group" class="send-btn" ${ve?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${Z()}
    ${ee()}
  `}function Ps(){const e=d?x?.accounts.find(c=>c.id===d):null,t=e?.quotaDetail,n=e?lt(e):null,a=Qt.get(`${d||""}:settings`),s=a?.tabs??[],o=a?.items??[],i=a?.actions??[];return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${r(e.avatarUrl)}" alt="" />`:r(se(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${Ee(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${r(e?.alias||"Muse")} · Account Settings</span>
              <svg class="header-chevron ${N?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${r(e?.email||"Per-account Muse web settings and quota sync")}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="icon-btn" id="btn-set-open-muse-settings" title="Resync Muse settings" aria-label="Sync settings">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${e?`<div class="card">
              <h2>${r(e.alias)} · Quota & Quick Controls</h2>
              ${e.email?`<div class="kv-row"><span>Linked Email</span><span>${r(e.email)}</span></div>`:""}
              <div class="kv-row"><span>${r(t?.planLabel||"Base Quota")}</span><span>${r(t?.planValue||n?.label||"-")}</span></div>
              ${t?.planSubtext?`<div class="kv-row"><span>Reset Time</span><span>${r(t.planSubtext)}</span></div>`:""}
              ${t?.extraLabel?`<div class="kv-row"><span>${r(t.extraLabel)}</span><span>${r(t.extraValue||`${t.extraUsedPercent??0}%`)}</span></div>`:""}
              <div class="settings-quick-grid">
                <button class="settings-quick-btn" id="btn-set-refresh-quota">⚡ Sync Quota</button>
                <button class="settings-quick-btn" id="btn-set-reload-web">🔄 Reload Page</button>
                <button class="settings-quick-btn" id="btn-set-focus-desktop">🖥️ Show on Computer</button>
                <button class="settings-quick-btn" id="btn-set-go-chat">💬 Back to Chat</button>
              </div>
            </div>`:""}
      <div class="card">
        <h2>${r(e?.alias||"Current Account")} · Muse Web Settings</h2>
        <p>${r(a?.url?a.url.replace(/^https?:\/\//,""):"Syncing this account's Muse web settings from your computer…")}</p>
        ${s.length>0?`<div class="sub-tabs">
                ${s.map(c=>`<button class="sub-tab ${c.active?"active":""}" data-open-settings-href="${r(c.href||"")}" data-open-settings-label="${r(c.label)}">${r(c.label)}</button>`).join("")}
              </div>`:""}
        ${i.length>0?`<div class="action-pills">
                ${i.slice(0,6).map(c=>`<button class="chip" data-open-settings-label="${r(c.label)}">${r(c.label)}</button>`).join("")}
              </div>`:""}
        ${ne&&!a?`<div class="skeleton-wrap">
                <div class="skel-bubble" style="width:100%;height:54px"></div>
                <div class="skel-bubble" style="width:100%;height:54px"></div>
              </div>`:o.length>0?`<div class="spaces-list">
                  ${o.slice(0,20).map(c=>`
                    <button class="space-card" data-open-settings-href="${r(c.href||"")}" data-open-settings-label="${r(c.title)}">
                      <div class="space-card-meta">
                        <div class="space-card-title">${r(c.title)}</div>
                        ${c.subtitle?`<div class="space-card-sub">${r(c.subtitle)}</div>`:""}
                      </div>
                      ${c.isToggle?`<span class="badge ${c.checked?"ok":""}">${c.checked?"On":"Off"}</span>`:'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>'}
                    </button>
                  `).join("")}
                </div>`:a?.summaryText?`<div class="summary-pre">${r(a.summaryText)}</div>`:`<p style="margin-bottom:0">Could not read this account's web settings yet; tap ↻ at the top-right to retry or Show on Computer above to view directly.</p>`}
      </div>
    </main>
    ${Z()}
    ${ee()}
  `}function _s(){const e=m?.config;return`
    <header class="app-header">
      ${z()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-from-relay" aria-label="Back">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div>
            <div class="header-title">Muse Relay Settings</div>
            <div class="header-sub">${r(U.hostOnline?"Computer online":U.error||"Waiting to connect")}</div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      <div class="card">
        <h2>Mobile Relay Connection Status</h2>
        <div class="kv-row"><span>Connection Method</span><span>${e?.mode==="relay"?"Public E2EE Relay":"LAN / Tailscale Direct"}</span></div>
        <div class="kv-row"><span>Target Address</span><span>${r(e?.mode==="relay"?e.relayUrl:e?.hostUrl||"-")}</span></div>
        <div class="kv-row"><span>Computer Host</span><span>${r(x?.hostName||"-")} (${r(x?.platform||"-")})</span></div>
        <div class="kv-row"><span>Desktop Version</span><span>${x?.appVersion?`v${r(x.appVersion)}`:"-"}</span></div>
        <div class="kv-row"><span>Round-Trip Latency</span><span>${U.latencyMs!=null?`${U.latencyMs} ms`:"-"}</span></div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button id="btn-copy-pair-url" class="btn" style="flex:1">Copy Pairing Link</button>
          <button id="btn-reconnect" class="btn primary" style="flex:1">Reconnect</button>
          <button id="btn-unpair" class="btn danger" style="flex:1">Unpair</button>
        </div>
      </div>
      <div class="card">
        <h2>About Muse Manager</h2>
        <p style="margin-bottom:0">• <strong>iPhone Safari</strong>: Tap Share at the bottom, then Add to Home Screen, for full-screen instant access with pairing remembered.<br/>• <strong>Open source</strong>: <a href="${En}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);font-weight:600">github.com/shantoaitools/muse-manager</a></p>
      </div>
    </main>
    ${Z()}
    ${ee()}
  `}function Zt(e){if(v!=="account_chat"||d!==e)return!1;const t=x?.accounts.find(h=>h.id===e),n=document.getElementById("chat-messages-scroll");if(!t||!n)return!1;const a=In(t);if(a.fp===Y||Array.from(n.querySelectorAll("audio, video")).some(h=>!h.paused&&!h.ended))return!0;const o=n.scrollHeight-n.scrollTop-n.clientHeight<120;Y=a.fp,n.innerHTML=a.html,Dn(),o&&(n.scrollTop=n.scrollHeight);const i=document.getElementById("chat-header-sub");if(i){const h=lt(t);i.textContent=a.isWorking?"Muse is replying…":`${h.label}${U.latencyMs!=null?` · ${U.latencyMs}ms`:""}`}const c=document.getElementById("approval-banner-slot");return c&&(c.innerHTML=xn(a.needsApproval,a.approvalDetail),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void It("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void It("deny"))),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void Un()),_n(n),Pn(n),!0}function Us(e){if(v!=="group_chat"||W!==e)return!1;const t=document.getElementById("chat-messages-scroll");if(!t)return!1;const n=tt.get(e)||x?.groups.find(o=>o.id===e),a=Ln(n);if(a.fp===nt)return!0;const s=t.scrollHeight-t.scrollTop-t.clientHeight<120;return nt=a.fp,t.innerHTML=a.html,s&&(t.scrollTop=t.scrollHeight),!0}let un="";function g(e=!1){const t=document.getElementById("app");if(!t)return;const a=document.activeElement?.id||"",s=["chat-input","group-input","pair-url-input","skill-picker-search"],o=new Map;for(const h of s){const l=document.getElementById(h);l&&l.value&&o.set(h,l.value)}let i="";if(m?v==="group_chat"&&W?i=Rs(W):v==="groups"?i=js():v==="network"?i=As():v==="network_project"?i=Ts():v==="spaces"?(Ae(),i=Is()):v==="account_settings"?(Ae(),i=Ps()):v==="relay_settings"?i=_s():(Ae(),i=Ss(d)):i=ys(),i===un){if(e){const h=document.getElementById("chat-messages-scroll");h&&(h.scrollTop=h.scrollHeight)}return}un=i,t.innerHTML=i;for(const[h,l]of o){const u=document.getElementById(h);u&&(u.value=l,u instanceof HTMLTextAreaElement&&ge(u),h===a&&u.focus())}const c=document.getElementById("chat-messages-scroll");c&&e&&(c.scrollTop=c.scrollHeight),ua()}async function V(e=!0){if(m)try{const t=d,n=await m.rpc("relay.snapshot"),a=JSON.stringify({a:n.accounts.map(i=>[i.id,i.alias,i.authState,i.botState,i.quotaPercent,i.quotaText]),g:n.groups.map(i=>[i.id,i.messageCount])});x=n,Ae();const s=!t&&!!d,o=v==="network"||v==="network_project";s&&!o&&!Ze()||!N&&!H&&!F&&!Ze()&&a!==Ie&&v!=="account_chat"&&!o?(Ie=a,g(s)):a!==Ie&&(Ie=a,d&&!Zt(d)&&!N&&!H&&!F&&!Ze()&&!o&&g(!1)),v==="account_chat"&&d&&(!Q.has(d)||d!==t)&&G(d,!0)}catch(t){e||f(t instanceof Error?t.message:"Refresh failed")}}async function G(e,t=!0){if(m)try{const n=Q.has(e),a=await m.rpc("relay.getChat",{accountId:e});if(Q.set(e,a),v==="account_chat"&&d===e){if(!Zt(e))g(!n);else if(!n){const s=document.getElementById("chat-messages-scroll");s&&(s.scrollTop=s.scrollHeight)}}}catch(n){t||f(n instanceof Error?n.message:"Failed to load conversation")}}async function vt(e,t=!0){if(m)try{const n=tt.has(e),a=await m.rpc("relay.getGroup",{groupId:e});tt.set(e,a),v==="group_chat"&&W===e&&(Us(e)||g(!n))}catch(n){t||f(n instanceof Error?n.message:"Failed to load group chat")}}function Ds(){qt&&window.clearInterval(qt);let e=0;qt=window.setInterval(()=>{!m||document.hidden||(e+=1,v==="account_chat"&&d?(G(d,!0),e%4===0&&V(!0)):v==="spaces"&&d&&Ue!==!1&&!ze&&!We?e%2===0&&oe(d,"refresh",void 0,!0):v==="group_chat"&&W?vt(W,!0):v==="network"||v==="network_project"?e%4===0&&V(!0):V(!0))},2400)}async function zt(e){bn(),m?.destroy(),m=new ss(e,t=>{U=t;const n=document.getElementById("brand-status-text"),a=document.getElementById("btn-open-relay-settings");if(n&&a){const s=t.hostOnline?`${e.mode==="relay"?"E2EE":"LAN"}${t.latencyMs!=null?` · ${t.latencyMs}ms`:""}`:t.error?"Reconnecting":"Connecting";n.textContent=s;const o=a.querySelector(".conn-dot");o&&(o.className=`conn-dot ${De()}`)}else{const s=document.querySelector(".conn-dot");s&&(s.className=`conn-dot ${De()}`)}}),g(!1),await m.connect(),e.mode==="relay"?window.setTimeout(()=>void V(!0),450):await V(!1),Ds()}function bt(e){if(le(),d=e,bs(e),N=!1,P=!1,H=!1,F=!1,Se(),nn(),Be=!1,re=[],ke=null,yt(),v==="spaces"){g(!1),Ue!==!1?oe(e,"openSpaces"):it(e,!1);return}if(v==="account_settings"){g(!1),et(e,"settings",!1,{targetBucket:"settings"});return}v="account_chat",Y="",g(!0),G(e,!1)}async function oe(e,t,n,a=!1){if(!m||a&&(ze||We))return;He&&(window.clearTimeout(He),He=null);const s=++je,o=i=>{ze=i;const c=document.getElementById("mobile-mirror-busy");c&&(c.style.display=i?"block":"none")};We=!0,a||o(!0);try{const i=pt.get(e),c=t==="openSpaces"||t==="reload"?18e3:11e3,h=await m.rpc("relay.mobileMirror",{accountId:e,action:t,rx:n?.rx,ry:n?.ry,deltaY:n?.deltaY,lastHash:t==="refresh"?i?.frameHash:void 0},c);if(Ue=!0,a&&s<je)return;if(h.unchanged&&i){pt.set(e,{...i,title:h.title||i.title,url:h.url||i.url});return}const l=!!i?.snapshotDataUrl,u=h.snapshotDataUrl?h:{...h,snapshotDataUrl:i?.snapshotDataUrl,frameHash:h.frameHash||i?.frameHash};if(pt.set(e,u),!a&&s===je&&o(!1),v==="spaces"&&d===e){const p=document.getElementById("mobile-mirror-img"),b=xt(u.snapshotDataUrl);p&&l&&b?(p.style.transition="",p.style.transform="",p.src=b):g(!1)}(t==="tap"||t==="openSpaces"||t==="back")&&(He=window.setTimeout(()=>{He=null,v==="spaces"&&d===e&&!ze&&!We&&oe(e,"refresh",void 0,!0)},950))}catch(i){const c=i instanceof Error?i.message:String(i);/Unknown Relay command|unknown/i.test(c)?(Ue=!1,v==="spaces"&&d===e&&(s===je&&o(!1),g(!1),it(e,!1))):!a&&s===je&&f(c||"Space sync timed out; please retry")}finally{s===je&&(We=!1,a||o(!1))}}async function pn(e,t=!0){if(m){Wt=!0,P&&g(!1);try{const n=await m.rpc("relay.listThreads",{accountId:e},18e3);qe.set(e,n),Array.isArray(n.spaces)&&n.spaces.length>0&&Mt.set(e,{accountId:e,title:"Spaces",url:n.url,spaces:n.spaces,navTabs:n.navTabs,newSpaceLabel:n.newSpaceLabel})}catch(n){t||f(n instanceof Error?n.message:"Failed to sync side chat list")}finally{Wt=!1,(P||v==="account_chat")&&g(!1)}}}async function it(e,t=!0){if(m){ne=!0,v==="spaces"&&g(!1);try{const n=await m.rpc("relay.listSpaces",{accountId:e},2e4);Mt.set(e,n)}catch(n){t||f(n instanceof Error?n.message:"Failed to sync Spaces list")}finally{ne=!1,v==="spaces"&&g(!1)}}}async function Re(e,t){if(!m||!d)return;const n=d,a=++Ge;Pe+=1,ce=!1,ne=!0,Ke="native",f(t?`Opening "${t}"…`:"Syncing current Space…",1600),C&&g(!1);try{const s=await m.rpc("relay.openSpace",{accountId:n,href:e||void 0,label:t||void 0,wantSnapshot:!1},3e4);if(a!==Ge||d!==n||v!=="spaces")return;C=s,s.messages&&s.messages.length>0&&Q.set(n,{accountId:n,title:s.title,url:s.url,isGenerating:!!s.isGenerating,hasPendingApproval:!1,messages:s.messages})}catch(s){a===Ge&&f(s instanceof Error?s.message:"Failed to open Space")}finally{a===Ge&&(ne=!1,g(!1))}}async function xe(e,t){if(!m||!d||!C||ce)return;const n=d,a=++Pe,s=C.title,o=C.cropRect||void 0;ce=!0,g(!1);try{const i=await m.rpc("relay.interactSpace",{accountId:n,action:e,title:s,cropRect:o,rx:t?.rx,ry:t?.ry,deltaY:t?.deltaY,actId:t?.actId,label:t?.label,wantSnapshot:t?.wantSnapshot??(Ke==="snapshot"||e==="snapshot")},26e3);if(a!==Pe||d!==n||v!=="spaces")return;C=i,i.messages&&i.messages.length>0&&Q.set(n,{accountId:n,title:i.title,url:i.url,isGenerating:!!i.isGenerating,hasPendingApproval:!1,messages:i.messages})}catch(i){a===Pe&&f(i instanceof Error?i.message:"Failed to sync web action")}finally{a===Pe&&(ce=!1,g(!1))}}async function Ht(e,t){if(!m||!d)return;const n=d;P=!1,v="account_chat",f(`Switching to "${t||"Conversation"}"…`,1400),g(!1);try{const a=await m.rpc("relay.selectThread",{accountId:n,href:e||void 0,label:t||void 0},22e3);Q.set(n,a),Y="",d===n&&v==="account_chat"&&g(!0)}catch(a){f(a instanceof Error?a.message:"Failed to switch side chat")}}async function et(e,t,n=!0,a){if(m){ne=!0,(v==="spaces"||v==="account_settings")&&g(!1);try{const s=await m.rpc("relay.navigateSection",{accountId:e,section:t,url:a?.url,clickLabel:a?.clickLabel},22e3),o=a?.targetBucket??(t==="settings"||v==="account_settings"?"settings":"spaces");Qt.set(`${e}:${o}`,s)}catch(s){n||f(s instanceof Error?s.message:"Failed to load page")}finally{ne=!1,g(!1)}}}function ie(e){if(le(),N=!1,P=!1,H=!1,F=!1,Be=!1,ke=null,e!=="network_project"&&(Se(),nn()),e==="network"){v="network",g(!1),Oe(!0),V(!0);return}if(e==="groups"){v="groups",W=null,g(!1),V(!0);return}if(e==="spaces"){Ae(),yt(),v="spaces",g(!1),d&&(Ue!==!1?oe(d,"openSpaces"):it(d,!1));return}if(e==="account_settings"){Ae(),v="account_settings",g(!1),d&&et(d,"settings",!1,{targetBucket:"settings"});return}if(e==="relay_settings"){v="relay_settings",g(!1);return}if(Ae(),v="account_chat",Y="",g(!0),d){const t=d;m?.rpc("relay.navigateSection",{accountId:t,section:"chat"}).catch(()=>{}),G(t,!0)}}const en='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><circle cx="8.2" cy="12" r="0.9" fill="currentColor" stroke="none"/><path d="M11 9.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13.8 7.6a6.2 6.2 0 0 1 0 8.8"/></svg>';let Le=null,rt=null;function le(){if(Le){const e=Le;Le=null;try{e.onresult=null,e.onerror=null,e.onend=null,e.stop()}catch{}}rt=null,document.querySelectorAll(".voice-wave-btn.listening").forEach(e=>e.classList.remove("listening"))}function hn(e,t){if(rt===e){le();return}le();const n=window.SpeechRecognition||window.webkitSpeechRecognition;if(!n){f("Voice recognition is not supported in this browser — use your keyboard's voice key instead",2600);return}const a=document.getElementById(e);if(!a)return;const s=a.value;try{const o=new n;o.lang=navigator.language||"en-US",o.interimResults=!0,o.continuous=!1,Le=o,rt=e,t.classList.add("listening"),f("Listening — please speak…",1800),o.onresult=i=>{if(Le!==o)return;let c="";for(let l=0;l<i.results.length;l++)c+=i.results[l][0]?.transcript||"";const h=document.getElementById(e);h&&c&&(h.value=s?`${s}${s.endsWith(" ")?"":" "}${c}`:c,h.style.height="auto",h.style.height=`${Math.min(h.scrollHeight,118)}px`)},o.onerror=i=>{Le===o&&(le(),i?.error&&i.error!=="aborted"&&i.error!=="no-speech"&&f("Voice recognition was denied or failed — check microphone permission",2400))},o.onend=()=>{Le===o&&le()},o.start()}catch{le(),f("Could not start voice input — check browser microphone permission",2400)}}function Pn(e){e.querySelectorAll("[data-relay-option]").forEach(t=>{t.dataset.optBound!=="1"&&(t.dataset.optBound="1",t.addEventListener("click",()=>{const n=(t.dataset.relayOption||"").trim();if(!n||!d||!m)return;const a=Array.from((t.closest(".msg-options")||t.parentElement||document).querySelectorAll("[data-relay-option]"));a.forEach(o=>{o.disabled=!0}),t.classList.add("picked");const s=d;(async()=>{try{await m.rpc("relay.clickOption",{accountId:s,label:n}),f(`Selected: ${n}`),window.setTimeout(()=>d===s&&void G(s,!0),850)}catch(o){a.forEach(i=>{i.disabled=!1}),t.classList.remove("picked"),f(o instanceof Error?o.message:"Option click failed",2400)}})()}))}),e.querySelectorAll("[data-relay-open-space-title]").forEach(t=>{t.dataset.spBound!=="1"&&(t.dataset.spBound="1",t.addEventListener("click",()=>{const n=(t.dataset.relayOpenSpaceHref||"").trim(),a=(t.dataset.relayOpenSpaceTitle||"Space").trim();d&&(v="spaces",g(),Re(n,a))}))})}function _n(e){e.querySelectorAll(".msg-img").forEach(t=>{t.addEventListener("click",()=>{const n=Vt(t.getAttribute("src"));n&&(ke=n,g(!1))})})}async function It(e="allow"){if(!(!d||!m))try{const t=await m.rpc("relay.approvePending",{accountId:d,decision:e});f(e==="deny"?t?.denied?"Approval denied":"Deny command sent":t?.approved?"Approval allowed":"Allow command sent"),window.setTimeout(()=>d&&void G(d,!0),900)}catch(t){f(t instanceof Error?t.message:"Approval action failed")}}async function Un(){if(!d||!m)return;const e=d;try{await m.rpc("relay.stopGeneration",{accountId:e}),f("Stop command sent"),window.setTimeout(()=>d===e&&void G(e,!0),600)}catch(t){f(t instanceof Error?t.message:"Failed to stop")}}async function Os(){if(!d||!m)return;const e=d,t=document.getElementById("btn-load-earlier");t&&(t.disabled=!0,t.textContent="Loading earlier history…");try{const n=await m.rpc("relay.loadEarlierChat",{accountId:e},2e4);Q.set(e,n),v==="account_chat"&&d===e&&(Y="",Zt(e))}catch(n){f(n instanceof Error?n.message:"Failed to load earlier history"),t&&(t.disabled=!1,t.textContent="↑ Load Earlier History")}}function Dn(){document.getElementById("btn-load-earlier")?.addEventListener("click",()=>void Os()),document.getElementById("btn-sync-history-empty")?.addEventListener("click",()=>{d&&(f("Syncing this account's history…",1600),Y="",G(d,!1))})}function be(){const e=document.getElementById("transfer-banner-slot");e&&(e.innerHTML=An(),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{O&&(Tt=O.transferId),be()}));const t=document.getElementById("btn-transfer-chat");if(t){const n=O?.status==="running"&&we!==null;t.disabled=n,t.textContent=n?"⇄ Transferring…":"⇄ Transfer"}}function Pt(){we!==null&&(window.clearInterval(we),we=null),ht=!1,mt=0}function On(e){const t=O;if(O=e,e.status==="running"){ds(t,e)&&f(e.message,4500),be();return}if(!ls(e.status)){be();return}if(Pt(),e.status==="succeeded"){f(e.message||`Chat transferred${e.targetAlias?` to “${e.targetAlias}”`:""} — the export was imported into a new chat there.`,6500),be();const a=e.targetAccountId;a&&x?.accounts.some(s=>s.id===a)?(Q.delete(a),qe.delete(a),Ye.delete(a),H=!1,v="account_chat",bt(a),V(!0)):(g(!1),V(!0));return}const n=e.message||"Transfer failed on your computer. Nothing was switched.";f(e.exportPath&&!n.includes(e.exportPath)?`${n} Saved export file: ${e.exportPath}`:n,9e3),be(),document.getElementById("transfer-banner-slot")||g(!1)}function qn(){Pt(),Sn=Date.now(),we=window.setInterval(()=>{qs()},rs),be()}async function qs(){if(!(!m||ht)){if(us(Sn,Date.now())){Pt(),be(),f("Transfer is taking longer than expected; it may still be running on your computer. Tap Transfer to check its status.",8e3);return}ht=!0;try{const e=await m.rpc("relay.transferStatus",{},15e3);mt=0,On(Jt(e))}catch{mt+=1,mt===3&&f("Lost contact with your computer while checking Transfer; it keeps running there and this page will keep checking.",6e3)}finally{ht=!1}}}async function Hn(){if(!m)return!1;try{const e=await m.rpc("relay.transferStatus",{},15e3),t=Jt(e);return t.status!=="running"?!1:(O=t,H=!1,g(!1),f(t.message||"A chat transfer is already in progress on your computer.",5e3),qn(),!0)}catch(e){const t=e instanceof Error?e.message:"";return/unknown relay command/i.test(t)?(f("Update Muse Manager on your computer to use Transfer and Skills from mobile.",6e3),!0):!1}}async function Hs(){if(!m||!d)return;if(O?.status==="running"&&we!==null){f(O.message||"A chat transfer is already in progress.",4500);return}if(await Hn())return;if(wn(x?.accounts??[],d).length===0){f("No other signed-in account is available for Transfer. Sign in to another account on your computer first.",5500);return}N=!1,P=!1,F=!1,H=!0,g(!1)}async function Fs(e){if(!m||!d)return;const t=d,n=x?.accounts.find(a=>a.id===e)?.alias||"the target account";H=!1,g(!1),f(`Transferring this chat to “${n}”: exporting this chat first, then importing it into a new chat there. This can take a while.`,5500);try{const a=await m.rpc("relay.transferChat",{sourceAccountId:t,targetAccountId:e},25e3),s=Jt(a);O=s,Tt="",g(!1),s.status==="running"?(s.message&&f(s.message,4500),qn()):On(s)}catch(a){const s=a instanceof Error?a.message:"Transfer failed to start.";if(/already in progress/i.test(s)&&await Hn())return;f(s,8e3),g(!1)}}function ot(){const e=document.getElementById("skill-picker-list");e&&(e.innerHTML=Mn());const t=$e(L,q).length,n=document.getElementById("skill-picker-count");n&&(n.textContent=`${t} selected (max ${Me})`);const a=document.getElementById("btn-attach-skills");a&&(a.disabled=t===0||de||st||ye);const s=document.getElementById("btn-import-skill");s&&(s.disabled=de,s.textContent=de?"Importing…":"Import skill file"),Fn()}function Fn(){document.querySelectorAll("[data-skill-attach-id]").forEach(e=>{e.addEventListener("change",()=>{const t=L.find(n=>n.id===e.dataset.skillAttachId);t&&(q=is($e(L,q),t),ot())})})}async function Ws(){if(!(!m||!d)){if(ye){f("Skills are already being attached to the chat. Please wait for it to finish.");return}N=!1,P=!1,H=!1,F=!0,Ct="",q=[],st=!0,g(!1);try{const e=await m.rpc("relay.listSkills",{},2e4);L=Array.isArray(e?.skills)?e.skills:[],q=$e(L,q)}catch(e){const t=e instanceof Error?e.message:"Failed to load skills from your computer.";f(/unknown relay command/i.test(t)?"Update Muse Manager on your computer to use Transfer and Skills from mobile.":t,6500)}finally{st=!1,F&&ot()}}}async function Gs(e){if(!m||de)return;let t="";try{t=await e.text()}catch{f("That skill file could not be read on this device.",5e3);return}const n=ms(e.name,t);if(!n.ok){f(n.error,5500);return}de=!0,ot();try{const a=await m.rpc("relay.importSkill",{filename:e.name,content:t},6e4);L=Array.isArray(a?.skills)?a.skills:L;const s=a?.skill;if(s&&s.enabled){const o=$e(L,q);!o.includes(s.id)&&o.length<Me?q=[...o,s.id]:q=o}else q=$e(L,q);f(s?.name?`Imported skill “${s.name}” into your library on your computer.`:"Imported the skill file into your library on your computer.",5e3)}catch(a){f(a instanceof Error?a.message:"Skill import failed.",7e3)}finally{de=!1,F&&ot()}}async function Vs(){if(!m||!d||ye)return;const e=$e(L,q);if(e.length===0){f("Select at least one enabled skill to attach.",4500);return}const t=d;ye=!0,F=!1,g(!1),f("Attaching skill(s) to this chat on your computer…",4500);try{const n=await m.rpc("relay.attachSkills",{accountId:t,skillIds:e},12e4),a=(n?.skillNames??[]).filter(Boolean).join(", ");n?.method==="content"?f(`File attach unavailable — sent skill content into the chat instead${a?`: ${a}`:""}.`,6500):f(`Attached skill file(s) to the chat${a?`: ${a}`:""}.`,6500),window.setTimeout(()=>{d===t&&G(t,!0)},900)}catch(n){const a=n instanceof Error?n.message:"Could not attach the selected skill(s).";f(/timed out/i.test(a)?"Attaching skills timed out waiting for your computer; check the chat before retrying so skills are not sent twice.":a,8e3)}finally{ye=!1,g(!1)}}const zs=3e3,Ks=900*1e3;let dt=0,ut=0,Kt=!1;function _t(e){return JSON.parse(JSON.stringify(e))}function tn(){try{if(typeof crypto<"u"&&typeof crypto.randomUUID=="function")return crypto.randomUUID()}catch{}return`net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`}function Wn(e){const t=String(e||"draft");return["draft","ready","running","paused","done","failed","cancelled"].includes(t)?t:"draft"}function Ys(e){const t=String(e||"pending");return["pending","running","done","failed","blocked"].includes(t)?t:"pending"}function Ft(e){return Array.isArray(e)?e.map(t=>String(t)).filter(Boolean):[]}function Ce(e){const t=e?.project??e;if(!t||typeof t!="object")return null;const n=t;if(!n.id)return null;const a=Array.isArray(n.members)?n.members:[],s=Array.isArray(n.tasks)?n.tasks:[],o=Array.isArray(n.activityLog)?n.activityLog:[];return{id:String(n.id),name:String(n.name||""),goal:String(n.goal||""),status:Wn(n.status),members:a.filter(i=>i&&typeof i=="object").map(i=>{const c=i,h=String(c.role||"worker");return{accountId:String(c.accountId||""),alias:String(c.alias||""),responsibility:String(c.responsibility||""),role:["worker","integrator","coordinator"].includes(h)?h:"worker",skillIds:Ft(c.skillIds)}}).filter(i=>i.accountId),tasks:s.filter(i=>i&&typeof i=="object").map(i=>{const c=i;return{id:String(c.id||tn()),title:String(c.title||""),instructions:String(c.instructions||""),assigneeAccountId:String(c.assigneeAccountId||""),dependsOn:Ft(c.dependsOn),status:Ys(c.status),result:String(c.result||""),error:String(c.error||""),skillIds:Ft(c.skillIds)}}),finalResult:String(n.finalResult||""),activityLog:o.filter(i=>i&&typeof i=="object").map(i=>{const c=i;return{atMs:Number(c.atMs)||0,message:String(c.message||"")}}).filter(i=>i.message),createdAtMs:Number(n.createdAtMs)||0,updatedAtMs:Number(n.updatedAtMs)||0}}function Js(e){if(!e||typeof e!="object")return null;const t=e;if(!t.id)return null;const n={};if(t.taskCounts&&typeof t.taskCounts=="object")for(const[a,s]of Object.entries(t.taskCounts)){const o=Number(s);Number.isFinite(o)&&(n[a]=o)}return{id:String(t.id),name:String(t.name||""),goal:String(t.goal||""),status:Wn(t.status),memberCount:Number(t.memberCount)||0,taskCounts:n,updatedAtMs:Number(t.updatedAtMs)||0}}function Ut(e){return/unknown relay command|unknown command|not implemented|unsupported.*command/i.test(e)}function Gn(e,t){const n=e instanceof Error?e.message:String(e||"");return Ut(n)?"Update Muse Manager on your computer to use Muse Network from mobile. Your desktop version does not support it yet.":n||t}function pe(e,t){f(Gn(e,t),7e3)}function _(){(v==="network"||v==="network_project")&&g(!1)}function Vn(){const t=document.querySelector(".main-scroll")?.scrollTop??0;g(!1);const n=document.querySelector(".main-scroll");n&&t>0&&(n.scrollTop=t)}function Ne(e){const t=E;E=e;const n={id:e.id,name:e.name,goal:e.goal,status:e.status,memberCount:e.members.length,taskCounts:{total:e.tasks.length,pending:e.tasks.filter(s=>s.status==="pending").length,running:e.tasks.filter(s=>s.status==="running").length,done:e.tasks.filter(s=>s.status==="done").length,failed:e.tasks.filter(s=>s.status==="failed").length,blocked:e.tasks.filter(s=>s.status==="blocked").length},updatedAtMs:e.updatedAtMs},a=J.findIndex(s=>s.id===e.id);a>=0?J[a]=n:J=[n,...J],t&&t.id===e.id&&t.status==="running"&&(e.status==="done"||e.status==="failed"||e.status==="cancelled")&&f(e.status==="done"?`Muse Network project “${e.name}” is done. The final result is on the board.`:e.status==="failed"?`Muse Network project “${e.name}” failed. Check the task board for errors and Retry.`:`Muse Network project “${e.name}” was cancelled.`,7e3),K()}function Se(){Xe!==null&&(window.clearInterval(Xe),Xe=null),ft=!1,gt=0}function zn(){return!!(v==="network_project"&&E&&(T||E.status==="running"))}function K(){if(!zn()){Se();return}Xe===null&&(Xe=window.setInterval(()=>{Qs()},zs))}async function Qs(){if(!m||ft||document.hidden)return;const e=E?.id;if(!e||v!=="network_project"){Se();return}if(!(T&&St&&Date.now()>St&&(T=!1,w==="plan"&&(w=""),f("Auto-plan is taking longer than expected; it may still be running on your computer. Refresh the project to check for proposed tasks.",8e3),_(),K(),!zn()))){ft=!0;try{const t=await m.rpc("relay.networkGet",{projectId:e},15e3);gt=0;const n=Ce(t);if(!n||n.id!==e||v!=="network_project")return;Ne(n),T&&w!=="plan"&&(n.tasks.length>0||n.status==="ready"||n.status==="done"||n.status==="failed"||n.status==="cancelled")&&(T=!1,f("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500),K()),Ze()||Vn(),K()}catch(t){const n=t instanceof Error?t.message:"";if(Ut(n)){T=!1,Se(),pe(t,"Muse Network is unavailable.");return}gt+=1,gt===3&&f("Lost contact with your computer while checking Muse Network; the project keeps running there and this page will keep checking.",6e3)}finally{ft=!1}}}async function ct(e=!1){if(!(!m||_e)&&!(Kt&&!e)){_e=!0;try{const t=await m.rpc("relay.listSkills",{},2e4);L=Array.isArray(t?.skills)?t.skills:L,Kt=!0}catch{}finally{_e=!1}}}async function Oe(e=!0){if(!m)return;const t=++ut;Et=!0,v==="network"&&g(!1);try{const n=await m.rpc("relay.networkList",{},2e4);if(t!==ut)return;J=(Array.isArray(n?.projects)?n.projects:[]).map(Js).filter(a=>!!a).sort((a,s)=>s.updatedAtMs-a.updatedAtMs),Gt=!0,Je=""}catch(n){if(t!==ut)return;Gt=!0,Je=Gn(n,"Failed to load Muse Network projects."),e&&f(Je,7e3)}finally{t===ut&&(Et=!1,v==="network"&&g(!1))}}async function Lt(e,t=!0){if(!m)return;const n=++dt;Qe=!0,v==="network_project"&&!E&&g(!1);try{const a=await m.rpc("relay.networkGet",{projectId:e},2e4);if(n!==dt)return;const s=Ce(a);if(!s)throw new Error("Your computer returned an unreadable Muse Network project.");Ne(s),ct(!1).then(()=>{v==="network_project"&&!Ze()&&Vn()})}catch(a){if(n!==dt)return;t&&pe(a,"Failed to load the Muse Network project.")}finally{n===dt&&(Qe=!1,_(),K())}}function Xs(e){N=!1,P=!1,H=!1,F=!1,E?.id!==e&&(E=null,T=!1,Se()),A=null,I=null,te="",X=null,v="network_project",g(!1),K(),Lt(e,!0)}function Zs(){Se(),A=null,I=null,te="",X=null,v="network",g(!1),Oe(!1)}function nn(){A=null,I=null,te="",X=null}function mn(){const e=Date.now();A={id:tn(),name:"",goal:"",status:"draft",members:[],tasks:[],finalResult:"",activityLog:[],createdAtMs:e,updatedAtMs:e},ct(!1),g(!1)}function ea(){E&&(A=_t(E),ct(!1),g(!1))}function Ve(){const e=A;if(!e)return;const t=document.getElementById("network-project-name");t&&(e.name=t.value);const n=document.getElementById("network-project-goal");n&&(e.goal=n.value),document.querySelectorAll("[data-network-member-responsibility]").forEach(a=>{const s=e.members.find(o=>o.accountId===a.dataset.networkMemberResponsibility);s&&(s.responsibility=a.value)}),document.querySelectorAll("[data-network-member-role]").forEach(a=>{const s=e.members.find(o=>o.accountId===a.dataset.networkMemberRole);s&&(s.role=a.value)})}async function ta(){if(!m||!A||w)return;Ve();const e=_t(A);if(e.name=e.name.trim(),e.goal=e.goal.trim(),!e.name){f("Give the project a name first.",4500);return}if(!e.goal){f("Describe the project goal so the team knows what to deliver.",4500);return}if(e.members.length===0){f("Pick at least one signed-in account for the team.",4500);return}e.members=e.members.map(n=>({...n,alias:x?.accounts.find(a=>a.id===n.accountId)?.alias||n.alias,responsibility:n.responsibility.trim()}));const t=new Set(e.members.map(n=>n.accountId));e.tasks=e.tasks.map(n=>({...n,assigneeAccountId:t.has(n.assigneeAccountId)?n.assigneeAccountId:""})),e.updatedAtMs=Date.now(),w="save",g(!1);try{const n=await m.rpc("relay.networkSave",{project:e},3e4),a=Ce(n)||e;A=null,Ne(a),v="network_project",f(`Saved Muse Network project “${a.name}”.`,4500),g(!1),K(),Oe(!1)}catch(n){pe(n,"Failed to save the Muse Network project."),_()}finally{w==="save"&&(w=""),_()}}async function Kn(e,t){if(!m||w)return!1;e.updatedAtMs=Date.now(),w="save",_();try{const n=await m.rpc("relay.networkSave",{project:e},3e4),a=Ce(n)||e;return Ne(a),t&&f(t,4500),!0}catch(n){return pe(n,"Failed to save the Muse Network project."),!1}finally{w==="save"&&(w=""),_(),K()}}function na(){E&&(I={id:tn(),title:"",instructions:"",assigneeAccountId:E.members[0]?.accountId||"",dependsOn:[],status:"pending",result:"",error:"",skillIds:[]},ct(!1),g(!1))}function sa(e){const t=E?.tasks.find(n=>n.id===e);t&&(I=JSON.parse(JSON.stringify(t)),ct(!1),g(!1))}function kt(){const e=I;if(!e)return;const t=document.getElementById("network-task-title");t&&(e.title=t.value);const n=document.getElementById("network-task-instructions");n&&(e.instructions=n.value);const a=document.getElementById("network-task-assignee");a&&(e.assigneeAccountId=a.value);const s=document.querySelectorAll("[data-network-task-dep]");s.length>0&&(e.dependsOn=Array.from(s).filter(o=>o.checked).map(o=>o.dataset.networkTaskDep||"").filter(Boolean))}async function aa(){if(!E||!I)return;kt();const e={...I,title:I.title.trim(),instructions:I.instructions.trim(),dependsOn:I.dependsOn.filter(s=>s!==I?.id)};if(!e.title){f("Give the task a title first.",4500);return}const t=_t(E),n=t.tasks.findIndex(s=>s.id===e.id);n>=0?t.tasks[n]=e:t.tasks.push(e),await Kn(t,n>=0?`Saved task “${e.title}”.`:`Added task “${e.title}”.`)&&(I=null,_())}async function ia(e){if(!E||w)return;const t=E.tasks.find(a=>a.id===e);if(!t||!window.confirm(`Delete task “${t.title||"Untitled task"}”?`))return;const n=_t(E);n.tasks=n.tasks.filter(a=>a.id!==e).map(a=>({...a,dependsOn:a.dependsOn.filter(s=>s!==e)})),await Kn(n,`Deleted task “${t.title||"Untitled task"}”.`)}async function ra(){if(!m||!E||w||T)return;const e=E;if(!(e.tasks.length>0&&!window.confirm("Auto-plan will ask the coordinator/integrator on your computer to propose tasks from the goal and member responsibilities. Existing tasks may be replaced. Continue?"))){T=!0,on=Date.now(),St=on+Ks,w="plan",_(),K(),f("Auto-planning on your computer… proposed tasks will appear on the board.",5e3);try{const t=await m.rpc("relay.networkPlan",{projectId:e.id},18e4);w==="plan"&&(w="");const n=Ce(t);n&&Ne(n),n&&n.tasks.length===0&&n.status!=="failed"?(T=!0,St=Date.now()+12e4,f("Auto-planning on your computer… proposed tasks will appear on the board.",6e3)):(T=!1,f("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500)),_()}catch(t){const n=t instanceof Error?t.message:"";if(/timed out|timeout|aborted/i.test(n)&&!Ut(n)){w==="plan"&&(w=""),f("Auto-plan is taking a while; it may still be running on your computer. This board will keep checking for proposed tasks.",8e3),_(),K();return}T=!1,w==="plan"&&(w=""),pe(t,"Auto-plan failed on your computer."),_()}finally{K()}}}async function oa(){if(!m||!E||w||T)return;const e=E.id;w="run",_();try{const t=await m.rpc("relay.networkRun",{projectId:e},6e4),n=Ce(t);n&&Ne(n),f("Muse Network project is running on your computer.",5e3),n&&n.status!=="running"&&window.setTimeout(()=>{v==="network_project"&&E?.id===e&&Lt(e,!1)},3e3)}catch(t){const n=t instanceof Error?t.message:"";/timed out|timeout|aborted/i.test(n)&&!Ut(n)?(f("Starting the run timed out waiting for your computer; checking the board for its status.",7e3),Lt(e,!1)):pe(t,"Failed to run the Muse Network project.")}finally{w==="run"&&(w=""),_(),K()}}async function Fe(e,t,n){if(!m||!E||w)return;const a=E.id;if(!(e==="cancel"&&!window.confirm("Cancel this Muse Network run? Tasks that already finished keep their results."))){w=e,_();try{const s={projectId:a,action:e};t&&(s.taskId=t),n&&(s.accountId=n);const o=await m.rpc("relay.networkControl",s,6e4),i=Ce(o);i&&Ne(i),e==="reassignTask"&&(te=""),f(e==="pause"?"Project paused.":e==="resume"?"Project resumed on your computer.":e==="cancel"?"Project run cancelled.":e==="retryTask"?"Retrying the task on your computer.":"Task reassigned.",4500)}catch(s){pe(s,"That Muse Network action failed on your computer.")}finally{w===e&&(w=""),_(),K()}}}async function la(){if(!m||!E||w)return;const e=E;if(window.confirm(`Delete Muse Network project “${e.name||"Untitled project"}”? This cannot be undone.`)){w="delete",_();try{await m.rpc("relay.networkDelete",{projectId:e.id},3e4),Se(),T=!1,J=J.filter(t=>t.id!==e.id),E=null,nn(),v="network",f(`Deleted Muse Network project “${e.name}”.`,4500),g(!1),Oe(!1)}catch(t){pe(t,"Failed to delete the Muse Network project."),_()}finally{w==="delete"&&(w=""),_()}}}function Bt(){const e=document.getElementById("network-skill-list");e&&(e.innerHTML=jn());const t=document.getElementById("network-skill-count");t&&(t.textContent=`${ue.length} selected`),Yn()}function Yn(){document.querySelectorAll("[data-network-skill-id]").forEach(e=>{e.addEventListener("change",()=>{const t=e.dataset.networkSkillId;t&&(ue=e.checked?Array.from(new Set([...ue,t])):ue.filter(n=>n!==t),Bt())})})}async function fn(e,t){X=e,ue=[...t],Nt="",g(!1),_e=!0,Bt();try{if(!m)return;const n=await m.rpc("relay.listSkills",{},2e4);L=Array.isArray(n?.skills)?n.skills:L,Kt=!0}catch(n){pe(n,"Failed to load skills from your computer.")}finally{_e=!1,X&&Bt()}}function ca(){const e=X;if(e){if(e.kind==="task"&&I)I.skillIds=[...ue];else if(e.kind==="member"&&A&&e.accountId){const t=A.members.find(n=>n.accountId===e.accountId);t&&(t.skillIds=[...ue])}X=null,g(!1)}}function da(){document.getElementById("btn-network-new")?.addEventListener("click",mn),document.getElementById("btn-network-new-empty")?.addEventListener("click",mn),document.getElementById("btn-network-refresh")?.addEventListener("click",()=>{Oe(!0)}),document.getElementById("btn-network-retry-list")?.addEventListener("click",()=>{Oe(!0)}),document.querySelectorAll("[data-open-network-project]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.openNetworkProject;o&&Xs(o)})}),document.getElementById("btn-back-network")?.addEventListener("click",Zs),document.getElementById("btn-network-refresh-project")?.addEventListener("click",()=>{E&&Lt(E.id,!0)}),document.getElementById("btn-network-edit-project")?.addEventListener("click",ea),document.getElementById("btn-network-plan")?.addEventListener("click",()=>{ra()}),document.getElementById("btn-network-run")?.addEventListener("click",()=>{oa()}),document.getElementById("btn-network-pause")?.addEventListener("click",()=>{Fe("pause")}),document.getElementById("btn-network-resume")?.addEventListener("click",()=>{Fe("resume")}),document.getElementById("btn-network-cancel")?.addEventListener("click",()=>{Fe("cancel")}),document.getElementById("btn-network-delete-project")?.addEventListener("click",()=>{la()}),document.getElementById("btn-network-add-task")?.addEventListener("click",na),document.querySelectorAll("[data-network-edit-task]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkEditTask;o&&sa(o)})}),document.querySelectorAll("[data-network-delete-task]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkDeleteTask;o&&ia(o)})}),document.querySelectorAll("[data-network-retry-task]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkRetryTask;o&&Fe("retryTask",o)})}),document.querySelectorAll("[data-network-reassign-task]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkReassignTask;o&&(te=o,g(!1))})}),document.querySelectorAll("[data-network-reassign-to]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkReassignTo;o&&te&&Fe("reassignTask",te,o)})});const e=()=>{te="",g(!1)};document.getElementById("network-reassign-backdrop")?.addEventListener("click",e),document.getElementById("btn-close-network-reassign")?.addEventListener("click",e),document.getElementById("btn-cancel-network-reassign")?.addEventListener("click",e);const t=()=>{w!=="save"&&(A=null,g(!1))};document.getElementById("network-editor-backdrop")?.addEventListener("click",t),document.getElementById("btn-close-network-editor")?.addEventListener("click",t),document.getElementById("btn-cancel-network-editor")?.addEventListener("click",t),document.getElementById("btn-save-network-project")?.addEventListener("click",()=>{ta()}),document.getElementById("network-project-name")?.addEventListener("input",s=>{A&&(A.name=s.target.value)}),document.getElementById("network-project-goal")?.addEventListener("input",s=>{A&&(A.goal=s.target.value)}),document.querySelectorAll("[data-network-member-toggle]").forEach(s=>{s.addEventListener("change",()=>{const o=A,i=s.dataset.networkMemberToggle;!o||!i||(Ve(),s.checked?o.members.some(c=>c.accountId===i)||o.members.push({accountId:i,alias:s.dataset.networkMemberAlias||i,responsibility:"",role:o.members.length===0?"coordinator":"worker",skillIds:[]}):o.members=o.members.filter(c=>c.accountId!==i),g(!1))})}),document.querySelectorAll("[data-network-member-responsibility]").forEach(s=>{s.addEventListener("input",()=>Ve())}),document.querySelectorAll("[data-network-member-role]").forEach(s=>{s.addEventListener("change",()=>Ve())}),document.querySelectorAll("[data-network-member-skills]").forEach(s=>{s.addEventListener("click",()=>{const o=s.dataset.networkMemberSkills;if(!o||!A)return;Ve();const i=A.members.find(c=>c.accountId===o);fn({kind:"member",accountId:o},i?.skillIds??[])})});const n=()=>{w!=="save"&&(I=null,g(!1))};document.getElementById("network-task-backdrop")?.addEventListener("click",n),document.getElementById("btn-close-network-task")?.addEventListener("click",n),document.getElementById("btn-cancel-network-task")?.addEventListener("click",n),document.getElementById("btn-save-network-task")?.addEventListener("click",()=>{aa()}),document.getElementById("network-task-title")?.addEventListener("input",s=>{I&&(I.title=s.target.value)}),document.getElementById("network-task-instructions")?.addEventListener("input",s=>{I&&(I.instructions=s.target.value)}),document.getElementById("network-task-assignee")?.addEventListener("change",()=>{kt()}),document.querySelectorAll("[data-network-task-dep]").forEach(s=>{s.addEventListener("change",()=>kt())}),document.getElementById("btn-network-task-skills")?.addEventListener("click",()=>{I&&(kt(),fn({kind:"task"},I.skillIds))});const a=()=>{X=null,g(!1)};document.getElementById("network-skill-backdrop")?.addEventListener("click",a),document.getElementById("btn-close-network-skills")?.addEventListener("click",a),document.getElementById("btn-cancel-network-skills")?.addEventListener("click",a),document.getElementById("btn-apply-network-skills")?.addEventListener("click",ca),document.getElementById("network-skill-search")?.addEventListener("input",s=>{Nt=s.target.value,Bt()}),Yn()}function ua(){da(),Dn(),document.getElementById("btn-pair-submit")?.addEventListener("click",()=>{const l=document.getElementById("pair-url-input")?.value||"",u=vn(l,window.location.origin);if(!u){/^wss?:\/\//i.test(l.trim())||l.includes(".workers.dev")?f("This is a bare relay URL; go back to your computer, click Copy Public Pairing Link (includes room and key), then paste it",4e3):f("Could not recognize the pairing link; click Copy Pairing Link on your computer and paste the full link",3200);return}kn(u),zt(u),f("Paired successfully; connecting to your computer…")}),document.querySelectorAll("[data-open-switcher]").forEach(l=>{l.addEventListener("click",()=>{P=!1,N=!N,g(!1)})}),document.getElementById("btn-open-threads")?.addEventListener("click",()=>{N=!1,P=!P,g(!1),P&&d&&pn(d,!1)}),document.getElementById("threads-backdrop")?.addEventListener("click",()=>{P=!1,g(!1)}),document.getElementById("btn-close-threads")?.addEventListener("click",()=>{P=!1,g(!1)}),document.getElementById("btn-drawer-refresh-threads")?.addEventListener("click",()=>{d&&pn(d,!1)}),document.getElementById("btn-open-relay-settings")?.addEventListener("click",()=>{ie("relay_settings")}),document.getElementById("btn-back-from-relay")?.addEventListener("click",()=>{ie("account_chat")}),document.getElementById("btn-drawer-new-chat")?.addEventListener("click",async l=>{if(!d||!m)return;const u=l.currentTarget?.dataset.newSideLabel||"";P=!1;try{u?(await Ht("",u),f("New side chat started")):(await m.rpc("relay.newChat",{accountId:d}),Q.delete(d),Ye.delete(d),Y="",f("New chat started"),g(!0),window.setTimeout(()=>d&&void G(d,!0),1200))}catch(p){f(p instanceof Error?p.message:"Failed to start new chat")}}),document.querySelectorAll("[data-select-thread-idx]").forEach(l=>{l.addEventListener("click",()=>{Ht(l.dataset.threadHref||"",l.dataset.threadLabel||"")})}),document.querySelectorAll("[data-open-muse-nav-label]").forEach(l=>{l.addEventListener("click",async()=>{if(!d)return;const u=l.dataset.openMuseNavHref||"",p=l.dataset.openMuseNavLabel||"";P=!1,/spaces/i.test(u+" "+p)?ie("spaces"):/settings/i.test(u+" "+p)?ie("account_settings"):(v="spaces",g(!1),await et(d,"openItem",!1,{url:u,clickLabel:p,targetBucket:"spaces"}))})}),document.getElementById("btn-drawer-go-main")?.addEventListener("click",()=>{Ht("https://muse.ai/","Main Chat")}),document.getElementById("btn-drawer-go-spaces")?.addEventListener("click",()=>ie("spaces")),document.getElementById("btn-drawer-go-acc-settings")?.addEventListener("click",()=>ie("account_settings")),document.querySelectorAll("[data-nav-tab]").forEach(l=>{l.addEventListener("click",()=>{const u=l.dataset.navTab;u&&ie(u)})}),document.getElementById("btn-refresh-spaces")?.addEventListener("click",()=>{d&&it(d,!1)}),document.getElementById("btn-spaces-reload")?.addEventListener("click",()=>{d&&it(d,!1)}),document.getElementById("btn-spaces-live-current")?.addEventListener("click",()=>{Re("","")}),document.getElementById("btn-new-space")?.addEventListener("click",l=>{const u=l.currentTarget?.dataset.newSpaceLabel||"New Space";Re("",u)}),document.getElementById("btn-back-spaces-list")?.addEventListener("click",()=>{yt(),g(!1)}),document.getElementById("btn-refresh-space-detail")?.addEventListener("click",()=>{C&&xe("refresh")}),document.getElementById("btn-refresh-space-empty")?.addEventListener("click",()=>{C&&Re(C.url||"",C.title||"")}),document.getElementById("btn-toggle-space-view")?.addEventListener("click",()=>{C&&(Ke==="snapshot"?(Ke="native",g(!1)):(Ke="snapshot",C.snapshotDataUrl?g(!1):xe("snapshot",{wantSnapshot:!0})))}),document.getElementById("btn-mirror-back")?.addEventListener("click",()=>{d&&oe(d,"back")}),document.getElementById("btn-mirror-refresh")?.addEventListener("click",()=>{d&&oe(d,"reload")});const e=document.getElementById("mobile-mirror-stage");if(e){let l=0,u=0,p=!1,b=0;const $=(S,k)=>{const M=(document.getElementById("mobile-mirror-img")||e).getBoundingClientRect();return M.width<20||M.height<20?null:{rx:Math.max(0,Math.min(1,(S-M.left)/M.width)),ry:Math.max(0,Math.min(1,(k-M.top)/M.height)),rect:M}},j=(S,k)=>{const R=e.getBoundingClientRect(),M=document.createElement("span");M.className="space-tap-dot",M.style.left=`${S-R.left}px`,M.style.top=`${k-R.top}px`,e.appendChild(M),window.setTimeout(()=>M.remove(),420)};e.addEventListener("touchstart",S=>{if(S.touches.length!==1)return;p=!0,l=S.touches[0].clientX,u=S.touches[0].clientY;const k=document.getElementById("mobile-mirror-img");k&&(k.style.transition="none")},{passive:!0}),e.addEventListener("touchmove",S=>{if(!p||S.touches.length!==1)return;S.preventDefault();const k=S.touches[0].clientY-u,R=S.touches[0].clientX-l;if(Math.abs(k)>8&&Math.abs(k)>=Math.abs(R)){const M=document.getElementById("mobile-mirror-img");if(M){const he=Math.max(-68,Math.min(68,Math.round(k*.35)));M.style.transform=`translateY(${he}px)`}}},{passive:!1}),e.addEventListener("touchend",S=>{if(!p||!d)return;p=!1,b=Date.now();const k=document.getElementById("mobile-mirror-img"),R=S.changedTouches[0];if(!R){k&&(k.style.transition="transform 160ms ease",k.style.transform="");return}const M=R.clientX-l,he=R.clientY-u,me=$(R.clientX,R.clientY);if(!me){k&&(k.style.transition="transform 160ms ease",k.style.transform="");return}if(Math.abs(he)>=20&&Math.abs(he)>=Math.abs(M)){const Dt=Math.round(-he*1.8);k&&(k.style.transition="transform 180ms ease",k.style.transform=""),oe(d,"scroll",{rx:me.rx,ry:me.ry,deltaY:Dt})}else k&&(k.style.transition="transform 120ms ease",k.style.transform=""),Math.hypot(M,he)<18&&(j(R.clientX,R.clientY),oe(d,"tap",{rx:me.rx,ry:me.ry}))}),e.addEventListener("click",S=>{if(Date.now()-b<500||!d)return;const k=$(S.clientX,S.clientY);k&&(j(S.clientX,S.clientY),oe(d,"tap",{rx:k.rx,ry:k.ry}))});let D=null,B=0;e.addEventListener("wheel",S=>{if(S.preventDefault(),!d)return;B+=S.deltaY;const k=$(S.clientX,S.clientY)||{rx:.5,ry:.5};D&&window.clearTimeout(D),D=window.setTimeout(()=>{const R=Math.round(B);B=0,d&&Math.abs(R)>=10&&oe(d,"scroll",{rx:k.rx,ry:k.ry,deltaY:R})},120)},{passive:!1})}const t=document.getElementById("space-live-iframe");t&&C&&C.spaceHtml&&(t.srcdoc=xs(C)),document.getElementById("btn-space-snap-refresh")?.addEventListener("click",()=>{xe("snapshot",{wantSnapshot:!0})}),document.getElementById("btn-space-scroll-up")?.addEventListener("click",()=>{xe("scroll",{deltaY:-440,wantSnapshot:!0})}),document.getElementById("btn-space-scroll-down")?.addEventListener("click",()=>{xe("scroll",{deltaY:440,wantSnapshot:!0})}),document.getElementById("space-mirror-stage")?.addEventListener("click",l=>{if(ce)return;const u=l.currentTarget,p=document.getElementById("space-mirror-img");if(!u||!p)return;const b=p.getBoundingClientRect();if(b.width<20||b.height<20)return;const $=Math.max(0,Math.min(1,(l.clientX-b.left)/b.width)),j=Math.max(0,Math.min(1,(l.clientY-b.top)/b.height)),D=document.createElement("span");D.className="space-tap-dot",D.style.left=`${$*100}%`,D.style.top=`${j*100}%`,u.appendChild(D),window.setTimeout(()=>D.remove(),480),xe("tap",{rx:$,ry:j,wantSnapshot:!0})}),document.getElementById("btn-space-open-chat")?.addEventListener("click",()=>{v="account_chat",Y="",g(!0),d&&G(d,!0)}),document.getElementById("btn-spaces-focus-desktop")?.addEventListener("click",async()=>{if(!(!d||!m))try{await m.rpc("relay.navigateSection",{accountId:d,section:"focusDesktop"}),f("Brought this account to the foreground on your computer")}catch(l){f(l instanceof Error?l.message:"Failed to bring account to foreground on computer")}}),document.querySelectorAll("[data-open-space-label]").forEach(l=>{l.addEventListener("click",()=>{Re(l.dataset.openSpaceHref||"",l.dataset.openSpaceLabel||"")})}),document.querySelectorAll("[data-space-action]").forEach(l=>{l.addEventListener("click",()=>{Re("",l.dataset.spaceAction||"")})}),document.getElementById("btn-set-refresh-quota")?.addEventListener("click",async()=>{f("Syncing quota for all accounts…",1400);try{await m?.rpc("relay.refreshQuota",{})}catch{}Ie="",await V(!1),g(!1)}),document.getElementById("btn-set-reload-web")?.addEventListener("click",async()=>{if(!(!d||!m)){f("Refreshing this account's Muse page…",1500);try{await m.rpc("relay.navigateSection",{accountId:d,section:"reload"}),f("Page refreshed")}catch(l){f(l instanceof Error?l.message:"Failed to refresh page")}}}),document.getElementById("btn-set-open-muse-settings")?.addEventListener("click",()=>{d&&(f("Syncing this account's Muse web settings…",1500),et(d,"settings",!1,{targetBucket:"settings"}))}),document.getElementById("btn-set-focus-desktop")?.addEventListener("click",async()=>{if(!(!d||!m))try{await m.rpc("relay.navigateSection",{accountId:d,section:"focusDesktop"}),f("Brought this account to the foreground on your computer")}catch(l){f(l instanceof Error?l.message:"Failed to bring account to foreground on computer")}}),document.getElementById("btn-set-go-chat")?.addEventListener("click",()=>ie("account_chat")),document.querySelectorAll("[data-open-settings-label]").forEach(l=>{l.addEventListener("click",async()=>{if(!d)return;const u=l.dataset.openSettingsHref||"",p=l.dataset.openSettingsLabel||"";f(`Syncing "${p}"…`,1400),await et(d,"openItem",!1,{url:u,clickLabel:p,targetBucket:"settings"})})}),document.getElementById("switcher-backdrop")?.addEventListener("click",()=>{N=!1,g(!1)}),document.getElementById("btn-close-sheet")?.addEventListener("click",()=>{N=!1,g(!1)}),document.querySelectorAll("[data-switch-account]").forEach(l=>{l.addEventListener("click",()=>{const u=l.dataset.switchAccount;u&&bt(u)})}),document.getElementById("btn-sw-refresh")?.addEventListener("click",async()=>{f("Syncing status for all accounts…",1200);try{await m?.rpc("relay.refreshQuota",{})}catch{}Ie="",await V(!1),g(!1)}),document.getElementById("btn-sw-best")?.addEventListener("click",async()=>{if(m){N=!1,g(!1);try{const l=await m.rpc("relay.switchBest",{handoff:!1});l?.accountId&&(f(`Switched to best-quota account: ${l.alias||""}`),bt(l.accountId))}catch(l){f(l instanceof Error?l.message:"Failed to switch"),g(!1)}}}),document.getElementById("btn-sw-acc-settings")?.addEventListener("click",()=>ie("account_settings")),document.getElementById("btn-sw-relay-conn")?.addEventListener("click",()=>ie("relay_settings")),document.getElementById("btn-refresh-snapshot")?.addEventListener("click",async()=>{f("Syncing computer status…",1200),Ie="",await V(!1),g(!1)}),document.querySelectorAll("[data-open-group]").forEach(l=>{l.addEventListener("click",()=>{const u=l.dataset.openGroup;u&&(W=u,v="group_chat",nt="",g(!0),vt(u,!1))})}),document.getElementById("btn-back-groups")?.addEventListener("click",()=>{W=null,v="groups",g(!1),V(!0)}),document.getElementById("btn-refresh-chat")?.addEventListener("click",()=>{d&&(Y="",G(d,!1))}),document.getElementById("btn-refresh-group")?.addEventListener("click",()=>{W&&(nt="",vt(W,!1))}),document.getElementById("btn-new-chat")?.addEventListener("click",async()=>{if(!(!d||!m))try{await m.rpc("relay.newChat",{accountId:d}),Q.delete(d),Ye.delete(d),Y="",f("New chat started"),g(!0),window.setTimeout(()=>d&&void G(d,!0),1200)}catch(l){f(l instanceof Error?l.message:"Failed to start new chat")}}),document.getElementById("btn-handoff-chat")?.addEventListener("click",async()=>{if(!(!d||!m)){f("Extracting context and switching to best-quota account…");try{const l=await m.rpc("relay.switchBest",{currentAccountId:d,handoff:!0});l?.accountId&&(f(`Handoff switched to  ${l.alias||"Best-Quota Account"}`),bt(l.accountId))}catch(l){f(l instanceof Error?l.message:"Cross-account handoff failed")}}}),document.getElementById("btn-transfer-chat")?.addEventListener("click",()=>{Hs()}),document.getElementById("transfer-picker-backdrop")?.addEventListener("click",()=>{H=!1,g(!1)}),document.getElementById("btn-close-transfer-picker")?.addEventListener("click",()=>{H=!1,g(!1)}),document.getElementById("btn-cancel-transfer-picker")?.addEventListener("click",()=>{H=!1,g(!1)}),document.querySelectorAll("[data-transfer-target]").forEach(l=>{l.addEventListener("click",()=>{const u=l.dataset.transferTarget;u&&Fs(u)})}),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{O&&(Tt=O.transferId),be()}),document.getElementById("btn-open-skill-picker")?.addEventListener("click",()=>{Ws()}),document.getElementById("skill-picker-backdrop")?.addEventListener("click",()=>{F=!1,g(!1)}),document.getElementById("btn-close-skill-picker")?.addEventListener("click",()=>{F=!1,g(!1)}),document.getElementById("btn-cancel-skill-picker")?.addEventListener("click",()=>{F=!1,g(!1)}),document.getElementById("skill-picker-search")?.addEventListener("input",l=>{Ct=l.target.value,ot()}),Fn(),document.getElementById("btn-import-skill")?.addEventListener("click",()=>{document.getElementById("skill-import-input")?.click()}),document.getElementById("skill-import-input")?.addEventListener("change",l=>{const u=l.target,p=u.files?.[0];u.value="",p&&Gs(p)}),document.getElementById("btn-attach-skills")?.addEventListener("click",()=>{Vs()}),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void It("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void It("deny")),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void Un()),document.getElementById("btn-voice-chat")?.addEventListener("click",l=>{hn("chat-input",l.currentTarget)}),document.getElementById("btn-voice-group")?.addEventListener("click",l=>{hn("group-input",l.currentTarget)});const n=document.getElementById("chat-messages-scroll");n&&(_n(n),Pn(n)),document.getElementById("btn-close-lightbox")?.addEventListener("click",()=>{ke=null,g(!1)}),document.getElementById("img-lightbox")?.addEventListener("click",l=>{l.target===l.currentTarget&&(ke=null,g(!1))}),document.getElementById("btn-pick-photo")?.addEventListener("click",()=>{document.getElementById("chat-photo-input")?.click()}),document.getElementById("chat-photo-input")?.addEventListener("change",async l=>{const u=l.target,p=Array.from(u.files||[]).slice(0,2);u.value="";for(const b of p){if(re.length>=2)break;const $=await vs(b);$&&re.push($)}g(!1)}),document.querySelectorAll("[data-remove-photo]").forEach(l=>{l.addEventListener("click",()=>{const u=Number(l.dataset.removePhoto);Number.isInteger(u)&&u>=0&&u<re.length&&(re.splice(u,1),g(!1))})}),document.getElementById("btn-toggle-prompts")?.addEventListener("click",()=>{Be=!Be,g(!1)}),document.querySelectorAll("[data-quick-prompt]").forEach(l=>{l.addEventListener("click",()=>{const u=document.getElementById("chat-input");if(!u)return;u.value=l.dataset.quickPrompt||"",ge(u),Be=!1,g(!1);const p=document.getElementById("chat-input");p&&(p.value=l.dataset.quickPrompt||"",ge(p),p.focus())})}),document.querySelectorAll("[data-mention]").forEach(l=>{l.addEventListener("click",()=>{const u=document.getElementById("group-input");if(!u)return;const p=l.dataset.mention||"";u.value=u.value?`${u.value.trimEnd()} ${p}`:p,ge(u),u.focus()})});const a=document.getElementById("chat-input");a?.addEventListener("input",()=>ge(a));const s=document.getElementById("group-input");s?.addEventListener("input",()=>ge(s));const o=document.getElementById("app"),i=l=>{o?.classList.toggle("kb-open",l)};a?.addEventListener("focus",()=>i(!0)),a?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120)),s?.addEventListener("focus",()=>i(!0)),s?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120));const c=async()=>{le();const l=document.getElementById("chat-input");if(!l||!d||!m||ve)return;const u=l.value.trim(),p=re.slice(0,2);if(!u&&p.length===0)return;const b=d;ve=!0,l.value="",re=[],ge(l),Ye.set(b,{text:u||"[Image]",atMs:Date.now()}),g(!0);const $=document.getElementById("btn-send-chat");$&&($.disabled=!0);try{await m.rpc("relay.sendChat",p.length>0?{accountId:b,text:u,attachments:p}:{accountId:b,text:u},35e3),window.setTimeout(()=>d===b&&void G(b,!0),900)}catch(j){f(j instanceof Error?j.message:"Failed to send")}finally{ve=!1;const j=document.getElementById("btn-send-chat");j&&(j.disabled=!1)}};document.getElementById("btn-send-chat")?.addEventListener("click",()=>void c()),a?.addEventListener("keydown",l=>{l.key==="Enter"&&!l.shiftKey&&!l.isComposing&&(l.preventDefault(),c())});const h=async()=>{le();const l=document.getElementById("group-input");if(!l||!W||!m||ve)return;const u=l.value.trim();if(!u)return;const p=W;ve=!0,l.value="",ge(l);const b=document.getElementById("btn-send-group");b&&(b.disabled=!0);try{await m.rpc("relay.sendGroup",{groupId:p,text:u},35e3),await vt(p,!0)}catch($){f($ instanceof Error?$.message:"Failed to send group message")}finally{ve=!1;const $=document.getElementById("btn-send-group");$&&($.disabled=!1)}};document.getElementById("btn-send-group")?.addEventListener("click",()=>void h()),s?.addEventListener("keydown",l=>{l.key==="Enter"&&!l.shiftKey&&!l.isComposing&&(l.preventDefault(),h())}),document.getElementById("btn-copy-pair-url")?.addEventListener("click",async()=>{if(!m)return;const l=es(m.config);try{await navigator.clipboard.writeText(l),f("Full pairing link copied; open it directly in Safari")}catch{f("Just copy the link from the browser address bar",2800)}}),document.getElementById("btn-reconnect")?.addEventListener("click",()=>{m&&(zt(m.config),f("Reconnecting…"))}),document.getElementById("btn-unpair")?.addEventListener("click",()=>{m?.destroy(),m=null,x=null,Q.clear(),qe.clear(),Mt.clear(),yt(),Qt.clear(),tt.clear(),d=null,W=null,N=!1,P=!1,H=!1,F=!1,Pt(),O=null,L=[],q=[],re=[],ke=null,ts(),f("Unpaired"),g(!1)})}window.addEventListener("message",e=>{const t=document.getElementById("space-live-iframe");if(!t||!t.contentWindow||e.source!==t.contentWindow)return;const n=e.data;!n||n.type!=="__muse_phone_space_act__"||!wt||n.nonce!==wt||v!=="spaces"||!C||ce||xe("clickAct",{actId:typeof n.actId=="string"?n.actId:"",label:typeof n.label=="string"?n.label:"",wantSnapshot:!1})});if("serviceWorker"in navigator&&window.location.protocol!=="file:"){let e=!1;navigator.serviceWorker.addEventListener("controllerchange",()=>{e||(e=!0,window.location.reload())}),window.addEventListener("load",()=>{navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(t=>{t.update().catch(()=>{}),document.addEventListener("visibilitychange",()=>{document.hidden||t.update().catch(()=>{})})}).catch(()=>{})})}const pa=ns(),gn=pa||Xn();gn?zt(gn):g(!1);

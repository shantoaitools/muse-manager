(function(){const t=document.createElement("link").relList;if(t&&t.supports&&t.supports("modulepreload"))return;for(const a of document.querySelectorAll('link[rel="modulepreload"]'))n(a);new MutationObserver(a=>{for(const o of a)if(o.type==="childList")for(const i of o.addedNodes)i.tagName==="LINK"&&i.rel==="modulepreload"&&n(i)}).observe(document,{childList:!0,subtree:!0});function s(a){const o={};return a.integrity&&(o.integrity=a.integrity),a.referrerPolicy&&(o.referrerPolicy=a.referrerPolicy),a.crossOrigin==="use-credentials"?o.credentials="include":a.crossOrigin==="anonymous"?o.credentials="omit":o.credentials="same-origin",o}function n(a){if(a.ep)return;a.ep=!0;const o=s(a);fetch(a.href,o)}})();const Vs="muse_mobile_relay_conn_v1";function Ma(e){const t=e.length%4===0?"":"=".repeat(4-e.length%4),s=(e+t).replace(/-/g,"+").replace(/_/g,"/"),n=atob(s),a=new Uint8Array(n.length);for(let o=0;o<n.length;o++)a[o]=n.charCodeAt(o);return a}function dn(e){let t="";for(let s=0;s<e.length;s++)t+=String.fromCharCode(e[s]);return btoa(t)}function un(e){const t=atob(e),s=new Uint8Array(t.length);for(let n=0;n<t.length;n++)s[n]=t.charCodeAt(n);return s}function Rn(e,t){const s=(e||"").trim();if(!s)return null;let n="",a=t||"";if(s.includes("#")){const g=s.indexOf("#"),v=s.slice(0,g);if(n=s.slice(g+1),/^https?:\/\//i.test(v))try{a=new URL(v).origin}catch{}}else if(s.includes("?")){const g=s.indexOf("?"),v=s.slice(0,g);if(n=s.slice(g+1),/^https?:\/\//i.test(v))try{a=new URL(v).origin}catch{}}else if(s.includes("="))n=s;else return null;const o=new URLSearchParams(n),i=(o.get("relay")||"").trim(),r=(o.get("room")||"").trim(),f=(o.get("key")||"").trim();if(i&&r&&f&&/^(?:https?|wss?):\/\//i.test(i))return{mode:"relay",relayUrl:i.replace(/\/+$/,""),roomId:r,e2eeKey:f};const c=(o.get("pair")||o.get("token")||"").trim(),h=(o.get("host")||a||"").trim().replace(/\/+$/,"");return c&&h&&/^https?:\/\//i.test(h)?{mode:"lan",hostUrl:h,token:c}:null}function Aa(){try{const e=localStorage.getItem(Vs);if(!e)return null;const t=JSON.parse(e);if(t&&t.mode==="lan"&&t.hostUrl&&t.token||t&&t.mode==="relay"&&t.relayUrl&&t.roomId&&t.e2eeKey)return t}catch{}return null}function La(e){return e.mode==="relay"?`#relay=${encodeURIComponent(e.relayUrl)}&room=${encodeURIComponent(e.roomId)}&key=${encodeURIComponent(e.e2eeKey)}`:typeof window<"u"&&window.location.origin===e.hostUrl?`#pair=${encodeURIComponent(e.token)}`:`#host=${encodeURIComponent(e.hostUrl)}&pair=${encodeURIComponent(e.token)}`}function Ba(e){return`${typeof window<"u"?`${window.location.origin}${window.location.pathname}`:"https://museswitcher.org/mobile/"}${La(e)}`}function Nn(e){try{window.location.hash&&window.history.replaceState(null,"",`${window.location.pathname}${window.location.search}`)}catch{}}function jn(e){try{localStorage.setItem(Vs,JSON.stringify(e))}catch{}Nn()}function Ta(){try{localStorage.removeItem(Vs)}catch{}try{window.history.replaceState(null,"",window.location.pathname+window.location.search)}catch{}}function Ca(){const e=window.location.hash||"";if(!e||e.length<4)return null;const t=Rn(window.location.href,window.location.origin);return t&&jn(t),t}class Ra{constructor(t,s){this.ws=null,this.cryptoKey=null,this.pending=new Map,this.reconnectTimer=null,this.pingTimer=null,this.lastRxAt=0,this.onWakeBound=null,this.destroyed=!1,this.status={connected:!1,hostOnline:!1,latencyMs:null,error:null},this.cfg=t,this.onStatusChange=s}get config(){return this.cfg}emitStatus(t){this.status={...this.status,...t},this.onStatusChange(this.status)}async connect(){if(this.cfg.mode==="lan"){this.emitStatus({connected:!0,hostOnline:!0,error:null});return}if(!this.cryptoKey){let t;try{t=Ma(this.cfg.e2eeKey)}catch{this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format; please scan the QR code again"});return}if(t.length!==32){this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format (32 bytes required)"});return}const s=t.buffer.slice(t.byteOffset,t.byteOffset+t.byteLength);this.cryptoKey=await crypto.subtle.importKey("raw",s,"AES-GCM",!1,["encrypt","decrypt"])}this.attachWakeListeners(),this.openWebSocket()}attachWakeListeners(){this.onWakeBound||typeof window>"u"||(this.onWakeBound=()=>{if(this.destroyed||this.cfg.mode!=="relay"||typeof document<"u"&&document.visibilityState==="hidden")return;const t=this.lastRxAt>0&&Date.now()-this.lastRxAt>2e4;if(!this.ws||this.ws.readyState!==WebSocket.OPEN||t)this.forceReconnect();else try{this.ws.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}},window.addEventListener("online",this.onWakeBound),window.addEventListener("focus",this.onWakeBound),typeof document<"u"&&document.addEventListener("visibilitychange",this.onWakeBound))}forceReconnect(){if(this.destroyed||this.cfg.mode!=="relay")return;this.reconnectTimer&&(window.clearTimeout(this.reconnectTimer),this.reconnectTimer=null),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null);const t=this.ws;if(this.ws=null,t){t.onclose=null,t.onerror=null,t.onmessage=null;try{t.close()}catch{}}this.openWebSocket()}openWebSocket(){if(this.destroyed||this.cfg.mode!=="relay"||this.ws&&(this.ws.readyState===WebSocket.OPEN||this.ws.readyState===WebSocket.CONNECTING))return;const s=`${this.cfg.relayUrl.replace(/^http:\/\//i,"ws://").replace(/^https:\/\//i,"wss://")}/ws?room=${encodeURIComponent(this.cfg.roomId)}&role=client`;try{const n=new WebSocket(s);this.ws=n,this.lastRxAt=Date.now(),n.onopen=()=>{this.ws===n&&(this.lastRxAt=Date.now(),this.emitStatus({connected:!0,error:null}),this.pingTimer&&window.clearInterval(this.pingTimer),this.pingTimer=window.setInterval(()=>{if(!(this.ws!==n||n.readyState!==WebSocket.OPEN)){if(Date.now()-this.lastRxAt>34e3){this.forceReconnect();return}try{n.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}}},15e3))},n.onmessage=a=>{this.ws===n&&(this.lastRxAt=Date.now(),this.handleWsMessage(String(a.data||"")))},n.onerror=()=>{this.ws===n&&this.emitStatus({error:"Relay connection error; retrying…"})},n.onclose=()=>{this.ws===n&&(this.ws=null,this.emitStatus({connected:!1,hostOnline:!1}),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null),this.destroyed||(this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.reconnectTimer=window.setTimeout(()=>this.openWebSocket(),2200)))}}catch(n){this.emitStatus({connected:!1,hostOnline:!1,error:n instanceof Error?n.message:"Could not establish a WebSocket connection"})}}async handleWsMessage(t){let s;try{s=JSON.parse(t)}catch{return}if(s.type==="presence"||s.type==="pong"){this.emitStatus({connected:!0,hostOnline:!!s.hostOnline,error:s.hostOnline?null:"Muse Manager on your computer is not online yet"});return}if(s.type==="error"){const n=typeof s.id=="string"?s.id:"",a=s.message==="host_offline"?"Muse Manager on your computer is offline; make sure the app is open and Mobile Relay is enabled":String(s.message||"Relay returned an error");if(n&&this.pending.has(n)){const o=this.pending.get(n);window.clearTimeout(o.timer),this.pending.delete(n),o.reject(new Error(a))}else this.emitStatus({hostOnline:s.message!=="host_offline",error:a});return}if(s.type==="e2ee"&&typeof s.iv=="string"&&typeof s.ct=="string"&&this.cryptoKey)try{const n=un(s.iv),a=un(s.ct),o=n.buffer.slice(n.byteOffset,n.byteOffset+n.byteLength),i=a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength),r=await crypto.subtle.decrypt({name:"AES-GCM",iv:o},this.cryptoKey,i),f=new TextDecoder().decode(r),c=JSON.parse(f);if(c.dir&&c.dir!=="h2c"||c.roomId&&this.cfg.mode==="relay"&&c.roomId!==this.cfg.roomId)return;if(c.id&&this.pending.has(c.id)){const h=this.pending.get(c.id);window.clearTimeout(h.timer),this.pending.delete(c.id),c.ok?h.resolve(c.data):h.reject(new Error(c.error||"Desktop execution failed"))}}catch{}}async rpc(t,s={},n=25e3){const a=performance.now();if(this.cfg.mode==="lan"){const h=new AbortController,g=window.setTimeout(()=>h.abort(),n);try{const v=await fetch(`${this.cfg.hostUrl}/api/rpc`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${this.cfg.token}`},body:JSON.stringify({method:t,params:s}),signal:h.signal});if(window.clearTimeout(g),v.status===401)throw new Error("Pairing token has expired; scan the QR code again on your computer");const p=await v.json(),E=Math.round(performance.now()-a);if(!p.ok)throw new Error(p.error||`Request failed (${v.status})`);return this.emitStatus({connected:!0,hostOnline:!0,latencyMs:E,error:null}),p.data}catch(v){window.clearTimeout(g);const p=v instanceof Error&&v.name==="AbortError"?"Request timed out; check that your phone and computer are on the same network":v instanceof Error?v.message:"Failed to connect to your computer";throw this.emitStatus({connected:!1,hostOnline:!1,error:p}),new Error(p)}}if(this.cryptoKey||await this.connect(),!this.ws||this.ws.readyState!==WebSocket.OPEN)throw this.openWebSocket(),new Error("Connecting to the public encrypted relay; please retry shortly…");const o=`m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`,i=new TextEncoder().encode(JSON.stringify({id:o,method:t,params:s,ts:Date.now(),dir:"c2h",roomId:this.cfg.roomId})),r=crypto.getRandomValues(new Uint8Array(12)),f=await crypto.subtle.encrypt({name:"AES-GCM",iv:r},this.cryptoKey,i),c={v:1,type:"e2ee",id:o,iv:dn(r),ct:dn(new Uint8Array(f))};return new Promise((h,g)=>{const v=window.setTimeout(()=>{this.pending.delete(o),g(new Error("Remote response timed out; make sure your computer is online"))},n);this.pending.set(o,{resolve:p=>{this.emitStatus({connected:!0,hostOnline:!0,latencyMs:Math.round(performance.now()-a),error:null}),h(p)},reject:g,timer:v}),this.ws.send(JSON.stringify(c))})}destroy(){this.destroyed=!0,this.onWakeBound&&typeof window<"u"&&(window.removeEventListener("online",this.onWakeBound),window.removeEventListener("focus",this.onWakeBound),typeof document<"u"&&document.removeEventListener("visibilitychange",this.onWakeBound),this.onWakeBound=null),this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.pingTimer&&window.clearInterval(this.pingTimer);for(const t of this.pending.values())window.clearTimeout(t.timer),t.reject(new Error("Connection closed"));this.pending.clear();try{this.ws?.close()}catch{}this.ws=null}}function Na(e,t){return!e||!e.id||t&&e.id===t?!1:e.authState!=="logged_out"}function Pn(e,t){return e?e.filter(s=>Na(s,t)):[]}const dt=8;function $s(e){return!!(e&&e.id&&e.enabled)}function Dn(e,t){if(!e)return[];const s=(t??"").trim().toLowerCase();return s?e.filter(n=>[n.name,n.description,n.category,n.slug].some(a=>(a??"").toLowerCase().includes(s))):[...e]}function Xe(e,t){if(!e||!t)return[];const s=new Set(e.filter($s).map(a=>a.id)),n=[];for(const a of t)if(!(!s.has(a)||n.includes(a))&&(n.push(a),n.length>=dt))break;return n}function ja(e,t){return!t||!t.id?[...e]:e.includes(t.id)?e.filter(s=>s!==t.id):$s(t)?e.length>=dt?[...e]:[...e,t.id]:[...e]}const Pa=2500,Da=1200*1e3;function Oa(e){return e==="succeeded"||e==="failed"}function Ys(e){const t=e&&typeof e=="object"?e:{},s=r=>typeof r=="string"&&r.trim()?r.trim():null,n=r=>typeof r=="number"&&Number.isFinite(r)&&r>0?r:null,a=typeof t.status=="string"?t.status:"",o=a==="running"||a==="succeeded"||a==="failed"?a:"idle",i=s(t.message)??s(t.stage)??s(t.error)??"";return{transferId:s(t.transferId)??s(t.id)??"",status:o,message:i,sourceAccountId:s(t.sourceAccountId),targetAccountId:s(t.targetAccountId),targetAlias:s(t.targetAlias),exportPath:s(t.exportPath)??_a(i),exportFilename:s(t.exportFilename),startedAtMs:n(t.startedAtMs),updatedAtMs:n(t.updatedAtMs),finishedAtMs:n(t.finishedAtMs)}}function _a(e){const s=String(e??"").match(/saved at\s+((?:[A-Za-z]:[\\/]|\/)[^\s;]+?\.(?:zip|md))(?:\s|;|\.|$)/i);return s?s[1]:null}function Ua(e,t){return t.message?e?e.transferId!==t.transferId||e.status!==t.status||e.message!==t.message:!0:!1}function qa(e,t){return t-e>=Da}const Fa=256*1024;function Ha(e){const s=(String(e??"").split(/[\\/]/).pop()?.trim()??"").replace(/\.(?:md|markdown|txt)$/i,"").trim();return!s||/^skill$/i.test(s)?"Imported skill":s.slice(0,48)}function Wa(e,t){const s=Ha(e),n=String(e??"").trim();if(!/\.(?:md|markdown|txt)$/i.test(n))return{ok:!1,error:"Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.",fallbackName:s};const a=String(t??"");return a.trim()?a.length>Fa?{ok:!1,error:"That skill file is larger than 256 KB; trim it before importing.",fallbackName:s}:{ok:!0,error:"",fallbackName:s}:{ok:!1,error:"That skill file is empty.",fallbackName:s}}const le={businesses:50,experts:200,schedules:200,decisions:500,records:2e3,kpis:200,updates:500,workflows:200,triggers:200,audit:1e3};let pn=0;function Js(e="ops"){const t=globalThis.crypto;return t?.randomUUID?`${e}-${t.randomUUID()}`:(pn+=1,`${e}-${Date.now().toString(36)}-${pn.toString(36)}-${Math.floor(Math.random()*1e9).toString(36)}`)}function On(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||""}catch{return""}}function Qs(){return{autonomy:"manual",killSwitch:!1,notifications:!0,timezone:On(),missedPolicy:"skip",heartbeatMinutes:30,qualityMaxRework:2}}function Ka(e=Date.now()){return{version:1,businesses:[],experts:[],schedules:[],decisions:[],records:[],kpis:[],updates:[],workflows:[],triggers:[],audit:[],settings:Qs()}}function pe(e){return e&&typeof e=="object"&&!Array.isArray(e)?e:{}}function ve(e){return Array.isArray(e)?e:[]}function Bt(e,t){return typeof e=="string"?e.slice(0,t):""}function x(e,t){return Bt(e,t).trim()}function mt(e,t){return typeof e=="boolean"?e:t}function Re(e,t){return typeof e=="number"&&Number.isFinite(e)&&e>0?Math.floor(e):t}function ft(e){return typeof e=="number"&&Number.isFinite(e)&&e>0?Math.floor(e):null}function Mt(e,t){return typeof e=="number"&&Number.isFinite(e)?e:t}function ht(e,t,s=512){const n=[];for(const a of ve(e)){const o=x(a,s);if(o&&!n.includes(o)&&n.push(o),n.length>=t)break}return n}function Ie(e,t){return x(e,128)||Js(t)}function Me(e,t,s=!1){const n=new Set,a=[];for(const o of e)n.has(o.id)||(n.add(o.id),a.push(o));return s?a.slice(-t):a.slice(0,t)}function qs(e){const t=x(e,64);if(!t)return"";try{return new Intl.DateTimeFormat("en-US",{timeZone:t}),t}catch{return""}}function _n(e){const t=x(e,8).match(/^(\d{1,2}):(\d{2})$/);if(!t)return"09:00";const s=Number(t[1]),n=Number(t[2]);return s>23||n>59?"09:00":`${String(s).padStart(2,"0")}:${String(n).padStart(2,"0")}`}function mn(e,t){return e==="run"||e==="skip"?e:t}function za(e){switch(e){case"pending":case"running":case"done":case"failed":case"blocked":case"cancelled":return e;case"completed":case"complete":case"success":return"done";case"canceled":return"cancelled";default:return"pending"}}function Ga(e){switch(e){case"low":case"normal":case"high":case"urgent":return e;case"medium":return"normal";case"critical":return"urgent";default:return"normal"}}function Va(e,t=Date.now()){const s=pe(e),n=Re(t,Date.now()),a=pe(s.settings),o=Qs(),i={autonomy:a.autonomy==="off"||a.autonomy==="manual"||a.autonomy==="autopilot"?a.autonomy:o.autonomy,killSwitch:mt(a.killSwitch,o.killSwitch),notifications:mt(a.notifications,o.notifications),timezone:qs(a.timezone)||o.timezone,missedPolicy:mn(a.missedPolicy,o.missedPolicy),heartbeatMinutes:Math.min(1440,Math.max(5,Math.round(Mt(a.heartbeatMinutes,o.heartbeatMinutes)))),qualityMaxRework:Math.min(10,Math.max(0,Math.round(Mt(a.qualityMaxRework,o.qualityMaxRework))))},r=Me(ve(s.businesses).map($=>{const u=pe($);return{id:Ie(u.id,"business"),name:x(u.name,200)||"Untitled business",logo:Bt(u.logo,1e5),createdAtMs:Re(u.createdAtMs,n)}}),le.businesses),f=Me(ve(s.experts).map($=>{const u=pe($),M=mt(u.paused,!1),N=x(u.title,200);return{id:Ie(u.id,"expert"),name:x(u.name,200)||N||"Untitled expert",title:N,icon:x(u.icon,32),accountId:x(u.accountId,128),responsibility:x(u.responsibility,2e3),skillIds:ht(u.skillIds,32,128),department:x(u.department,120),businessIds:ht(u.businessIds,le.businesses,128),shared:mt(u.shared,!1),paused:M,pauseReason:M?x(u.pauseReason,1e3):"",pausedAtMs:M?Re(u.pausedAtMs,n):null,memory:Bt(u.memory,2e4),permissions:ht(u.permissions,32,128),role:u.role==="integrator"||u.role==="coordinator"?u.role:"worker",createdAtMs:Re(u.createdAtMs,n)}}),le.experts),c=Me(ve(s.schedules).map($=>{const u=pe($),M=u.cadence==="weekly"||u.cadence==="once"?u.cadence:"daily",N=Mt(u.weekday,-1);return{id:Ie(u.id,"schedule"),title:x(u.title,300)||"Untitled schedule",instructions:x(u.instructions,2e4),expertId:x(u.expertId,128),businessId:x(u.businessId,128),cadence:M,time:_n(u.time),weekday:M==="weekly"&&N>=0&&N<=6?Math.floor(N):null,timezone:qs(u.timezone),enabled:mt(u.enabled,!0),lastRunMs:ft(u.lastRunMs),nextRunMs:ft(u.nextRunMs),lastResult:Bt(u.lastResult,4e3),missedPolicy:mn(u.missedPolicy,i.missedPolicy)}}),le.schedules),h=Me(ve(s.decisions).map($=>{const u=pe($),M=u.status==="approved"||u.status==="rejected"?u.status:"pending";return{id:Ie(u.id,"decision"),title:x(u.title,300)||"Untitled decision",detail:x(u.detail,1e4),options:ht(u.options,12,1e3),recommendation:x(u.recommendation,2e3),expertId:x(u.expertId,128),businessId:x(u.businessId,128),status:M,exactPreview:Bt(u.exactPreview,2e4),createdAtMs:Re(u.createdAtMs,n),decidedAtMs:M==="pending"?null:ft(u.decidedAtMs),expiresAtMs:ft(u.expiresAtMs)}}),le.decisions,!0),g=Me(ve(s.records).map($=>{const u=pe($),M=za(u.status);return{id:Ie(u.id,"record"),taskId:x(u.taskId,128),projectId:x(u.projectId,128),title:x(u.title,300)||"Untitled task",expertId:x(u.expertId,128),accountId:x(u.accountId,128),businessId:x(u.businessId,128),status:M,createdAtMs:Re(u.createdAtMs,n),completedAtMs:ft(u.completedAtMs),priority:Ga(u.priority),dueAtMs:ft(u.dueAtMs),acceptance:x(u.acceptance,4e3),attachments:ht(u.attachments,32,1e3),resultFile:x(u.resultFile,1e3)}}),le.records,!0),v=Me(ve(s.kpis).map($=>{const u=pe($);return{id:Ie(u.id,"kpi"),name:x(u.name,200)||"Untitled KPI",target:Mt(u.target,0),current:Mt(u.current,0),unit:x(u.unit,32),businessId:x(u.businessId,128)}}),le.kpis),p=Me(ve(s.updates).map($=>{const u=pe($);return{id:Ie(u.id,"update"),title:x(u.title,300)||"Untitled update",body:x(u.body,2e4),atMs:Re(u.atMs,n)}}),le.updates,!0),E=Me(ve(s.workflows).map($=>{const u=pe($);return{id:Ie(u.id,"workflow"),name:x(u.name,200)||"Untitled workflow",description:x(u.description,2e3),steps:ht(u.steps,50,1e3)}}),le.workflows),C=Me(ve(s.triggers).map($=>{const u=pe($);return{id:Ie(u.id,"trigger"),name:x(u.name,200)||"Untitled trigger",event:x(u.event,200),action:x(u.action,2e3),enabled:mt(u.enabled,!0)}}),le.triggers),j=Me(ve(s.audit).map($=>{const u=pe($),M=x(u.action,200);return M?{id:Ie(u.id,"audit"),atMs:Re(u.atMs,n),actor:x(u.actor,200)||"system",action:M,detail:x(u.detail,2e3)}:null}).filter($=>$!==null),le.audit,!0);return{version:1,businesses:r,experts:f,schedules:c,decisions:h,records:g,kpis:v,updates:p,workflows:E,triggers:C,audit:j,settings:i}}const Ya=[{id:"chief-of-staff",name:"Chief of Staff",title:"Chief of Staff",responsibility:"Coordinates the expert team, breaks goals into tasks, tracks progress, and integrates everyone's work into one final result.",department:"Leadership",icon:"🧭",role:"coordinator"},{id:"operations-manager",name:"Operations Manager",title:"Operations Manager",responsibility:"Runs day-to-day operations: schedules, checklists, follow-ups, and making sure nothing falls through the cracks.",department:"Operations",icon:"⚙️",role:"worker"},{id:"marketing-strategist",name:"Marketing Strategist",title:"Marketing Strategist",responsibility:"Plans campaigns and positioning, chooses channels, and turns business goals into measurable marketing actions.",department:"Marketing",icon:"📣",role:"worker"},{id:"content-writer",name:"Content Writer",title:"Content Writer",responsibility:"Writes posts, scripts, emails, and landing-page copy in the brand voice, ready to publish.",department:"Marketing",icon:"✍️",role:"worker"},{id:"social-media-manager",name:"Social Media Manager",title:"Social Media Manager",responsibility:"Plans the content calendar, drafts captions and hooks, and reports what is working on each platform.",department:"Marketing",icon:"📱",role:"worker"},{id:"seo-specialist",name:"SEO Specialist",title:"SEO Specialist",responsibility:"Researches keywords, audits pages, and improves titles, structure, and internal links for search visibility.",department:"Marketing",icon:"🔍",role:"worker"},{id:"sales-lead",name:"Sales Lead",title:"Sales Lead",responsibility:"Qualifies leads, drafts outreach and follow-ups, prepares proposals, and keeps the pipeline moving.",department:"Sales",icon:"💼",role:"worker"},{id:"customer-support-lead",name:"Customer Support Lead",title:"Customer Support Lead",responsibility:"Drafts replies to customer questions, spots recurring issues, and keeps help content up to date.",department:"Support",icon:"🎧",role:"worker"},{id:"finance-analyst",name:"Finance Analyst",title:"Finance Analyst",responsibility:"Tracks income, expenses, and KPIs, flags unusual numbers, and prepares clear financial summaries.",department:"Finance",icon:"📊",role:"worker"},{id:"product-manager",name:"Product Manager",title:"Product Manager",responsibility:"Turns user needs into prioritized features, writes specs, and checks releases against acceptance criteria.",department:"Product",icon:"🧩",role:"worker"},{id:"research-analyst",name:"Research Analyst",title:"Research Analyst",responsibility:"Researches markets, competitors, and topics, then returns sourced summaries with clear conclusions.",department:"Research",icon:"🔬",role:"worker"},{id:"data-analyst",name:"Data Analyst",title:"Data Analyst",responsibility:"Analyzes numbers and trends, builds simple reports, and explains what the data means for decisions.",department:"Data",icon:"📈",role:"worker"},{id:"designer",name:"Designer",title:"Designer",responsibility:"Creates visual concepts, layouts, and brand assets, and reviews designs for consistency and clarity.",department:"Design",icon:"🎨",role:"worker"},{id:"engineering-lead",name:"Engineering Lead",title:"Engineering Lead",responsibility:"Plans technical work, reviews code and architecture, and breaks builds into safe, testable steps.",department:"Engineering",icon:"🛠️",role:"worker"},{id:"quality-reviewer",name:"Quality Reviewer",title:"Quality Reviewer",responsibility:"Checks finished work against the brief and acceptance criteria, and sends back specific fixes when it falls short.",department:"Operations",icon:"✅",role:"integrator"}],Ja=[{id:"daily-operations-brief",name:"Daily operations brief",description:"Start the day with priorities, blockers, and yesterday's results in one brief.",steps:["Collect yesterday's completed and failed task records","List today's due tasks and pending decisions","Flag overdue items and paused experts","Summarize into one short brief with the top 3 priorities"]},{id:"content-production",name:"Content production",description:"Take one content idea from research to a publish-ready draft.",steps:["Research the topic and competing content","Draft an outline and get it approved","Write the full draft in the brand voice","Review for quality, facts, and SEO","Prepare the publish pack: title, description, and tags"]},{id:"lead-follow-up",name:"Lead follow-up",description:"Keep every new lead answered and moving through the pipeline.",steps:["Qualify the lead and note their need and budget signals","Draft a personalized first reply for approval","Schedule follow-ups until they reply or opt out","Summarize the outcome and next step in the record"]},{id:"product-launch",name:"Product launch",description:"Coordinate marketing, content, and support around a launch date.",steps:["Define the launch goal, audience, and date","Prepare announcement copy and visuals","Draft support answers for expected questions","Publish and monitor responses on launch day","Report results against the launch KPIs"]},{id:"weekly-review",name:"Weekly review",description:"Review the week: completion, KPIs, decisions, and next week's plan.",steps:["Compute task completion per expert for the week","Compare KPIs against their targets","List decisions still pending and why","Propose next week's priorities and schedule changes"]},{id:"customer-support-triage",name:"Customer support triage",description:"Sort incoming questions and draft replies for approval.",steps:["Group new questions by topic and urgency","Draft a reply for each group using past answers","Escalate anything sensitive as a pending decision","Note recurring issues for the product team"]}];function as(e,t,s){return!(t!==void 0&&e<t||s!==void 0&&e>s)}function Un(e,t,s,n,a){let o,i,r;typeof s=="number"?(i=s,r=n):(o=s,i=n,r=a);const f=typeof t=="string"?t:t.id,c=typeof t=="string"?e.experts.find(p=>p.id===f)?.accountId??"":t.accountId;let h=0,g=0;const v=new Set;for(const p of e.records)(p.expertId===f||!p.expertId&&c!==""&&p.accountId===c)&&(p.taskId&&v.add(p.taskId),as(p.completedAtMs??p.createdAtMs,i,r)&&(g+=1,p.status==="done"&&(h+=1)));if(o&&c)for(const p of o)for(const E of p.tasks)E.assigneeAccountId===c&&(v.has(E.id)||(g+=1,E.status==="done"&&(h+=1)));return{done:h,total:g,percent:g===0?null:Math.round(h/g*100)}}function Qa(e,t=Date.now()){const s=new Date(t),n=new Date(s.getFullYear(),s.getMonth(),s.getDate()).getTime(),a=1440*60*1e3;switch(e){case"today":return{fromMs:n,toMs:t,label:"Today"};case"yesterday":return{fromMs:n-a,toMs:n-1,label:"Yesterday"};case"last7":case"7d":return{fromMs:t-7*a,toMs:t,label:"Last 7 days"};case"last30":case"30d":return{fromMs:t-30*a,toMs:t,label:"Last 30 days"};case"last90":case"90d":return{fromMs:t-90*a,toMs:t,label:"Last 90 days"};case"thisWeek":case"week":{const o=(s.getDay()+6)%7;return{fromMs:n-o*a,toMs:t,label:"This week"}}case"thisMonth":case"month":return{fromMs:new Date(s.getFullYear(),s.getMonth(),1).getTime(),toMs:t,label:"This month"};case"thisYear":return{fromMs:new Date(s.getFullYear(),0,1).getTime(),toMs:t,label:"This year"};case"all":default:return{fromMs:0,toMs:t,label:"All time"}}}function qn(e,t){const s=new Intl.DateTimeFormat("en-US",{timeZone:t,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(e)),n=r=>Number(s.find(f=>f.type===r)?.value??0),a=n("year"),o=n("month"),i=n("day");return{year:a,month:o,day:i,hour:n("hour")%24,minute:n("minute"),second:n("second"),weekday:new Date(Date.UTC(a,o-1,i)).getUTCDay()}}function fn(e,t){const s=qn(e,t);return Date.UTC(s.year,s.month-1,s.day,s.hour,s.minute,s.second)-Math.floor(e/1e3)*1e3}function Ps(e,t,s,n,a,o){const i=Date.UTC(e,t-1,s,n,a);let r=i-fn(i,o);const f=i-fn(r,o);return f!==r&&(r=f),r}function hn(e,t,s,n){const a=new Date(Date.UTC(e,t-1,s+n));return{year:a.getUTCFullYear(),month:a.getUTCMonth()+1,day:a.getUTCDate()}}function Xa(e,t=Date.now()){if(e.cadence==="once"&&e.nextRunMs!==null&&e.nextRunMs!==void 0&&e.nextRunMs>t)return e.nextRunMs;const s=qs(e.timezone)||On()||"UTC",[n,a]=_n(e.time).split(":").map(Number),o=qn(t,s);if(e.cadence==="weekly"){const f=e.weekday!==null&&e.weekday!==void 0&&e.weekday>=0&&e.weekday<=6?Math.floor(e.weekday):o.weekday;for(let c=0;c<=7;c+=1){if((o.weekday+c)%7!==f)continue;const h=hn(o.year,o.month,o.day,c),g=Ps(h.year,h.month,h.day,n,a,s);if(g>t)return g}return null}const i=Ps(o.year,o.month,o.day,n,a,s);if(i>t)return i;if(e.cadence==="once")return null;const r=hn(o.year,o.month,o.day,1);return Ps(r.year,r.month,r.day,n,a,s)}function Fn(e,t=Date.now()){return e.schedules.filter(s=>s.enabled&&s.nextRunMs!==null&&s.nextRunMs<=t).sort((s,n)=>(s.nextRunMs??0)-(n.nextRunMs??0))}function Za(e,t,s,n,a=Date.now()){const o={id:Js("audit"),atMs:Re(a,Date.now()),actor:t.trim().slice(0,200)||"system",action:s.trim().slice(0,200)||"event",detail:n.trim().slice(0,2e3)};return{...e,audit:[...e.audit,o].slice(-le.audit)}}function ei(e,t={}){const s=(t.query??"").trim().toLowerCase(),n=(t.department??"").trim().toLowerCase(),a=e.experts.filter(i=>!(t.businessId&&!i.shared&&!i.businessIds.includes(t.businessId)||t.status==="active"&&i.paused||t.status==="paused"&&!i.paused||t.status==="shared"&&!i.shared||n&&i.department.toLowerCase()!==n||s&&!`${i.name} ${i.title} ${i.department} ${i.responsibility}`.toLowerCase().includes(s))),o=(i,r)=>i.localeCompare(r,"en");switch(t.sort??"name"){case"title":a.sort((i,r)=>o(i.title||i.name,r.title||r.name));break;case"department":a.sort((i,r)=>o(i.department,r.department)||o(i.name,r.name));break;case"newest":a.sort((i,r)=>r.createdAtMs-i.createdAtMs);break;case"oldest":a.sort((i,r)=>i.createdAtMs-r.createdAtMs);break;case"name":default:a.sort((i,r)=>o(i.name,r.name));break}return a}function ti(e,t){const s=t&&!Array.isArray(t)?t:void 0,n=Array.isArray(t)?t:s?.accounts,a=s?.nowMs??Date.now(),o=[],i=[];e.settings.killSwitch&&o.push("Kill switch is on; automated work is stopped."),e.experts.length===0&&i.push("No experts yet. Add an expert to start delegating work.");const r=n?new Map(n.map(p=>[p.id,p])):null;for(const p of e.experts){if(p.paused){i.push(`${p.name} is paused${p.pauseReason?`: ${p.pauseReason}`:"."}`);continue}if(!p.accountId){i.push(`${p.name} has no account assigned.`);continue}if(r){const E=r.get(p.accountId);E?E.authState==="logged_out"&&i.push(`${p.name}'s account is signed out.`):o.push(`${p.name}'s account no longer exists.`)}}const f=e.decisions.filter(p=>p.status==="pending");f.length>0&&i.push(`${f.length} decision${f.length===1?"":"s"} waiting for approval.`);const c=f.filter(p=>p.expiresAtMs!==null&&p.expiresAtMs<a);c.length>0&&i.push(`${c.length} pending decision(s) have expired.`);const h=e.records.filter(p=>p.dueAtMs!==null&&p.dueAtMs<a&&p.status!=="done"&&p.status!=="cancelled");h.length>0&&i.push(`${h.length} task(s) are overdue.`);const g=e.records.filter(p=>p.status==="failed");g.length>0&&i.push(`${g.length} task(s) failed and may need a retry.`);const v=Fn(e,a).filter(p=>p.nextRunMs!==null&&p.nextRunMs<a-6e4);return v.length>0&&!e.settings.killSwitch&&i.push(`${v.length} schedule(s) are due to run.`),o.length>0?{level:"critical",label:e.settings.killSwitch?"Paused by kill switch":"Critical",reasons:[...o,...i]}:i.length>0?{level:"warning",label:"Needs attention",reasons:i}:{level:"healthy",label:"Healthy",reasons:[]}}function nt(e){return e===null?"":new Date(e).toISOString()}function me(e){return e.replace(/\|/g,"\\|").replace(/\r?\n/g," ").trim()}function si(e){return/[",\r\n]/.test(e)?`"${e.replace(/"/g,'""')}"`:e}function ni(e,t,s,n="md"){const a=p=>e.experts.find(E=>E.id===p)?.name??p,o=p=>e.businesses.find(E=>E.id===p)?.name??p,i=e.records.filter(p=>as(p.completedAtMs??p.createdAtMs,t,s)).sort((p,E)=>p.createdAtMs-E.createdAtMs);if(n==="csv"){const p=["created_at","completed_at","title","expert","business","status","priority","due_at","result_file"],E=i.map(C=>[nt(C.createdAtMs),nt(C.completedAtMs),C.title,C.expertId?a(C.expertId):C.accountId,C.businessId?o(C.businessId):"",C.status,C.priority,nt(C.dueAtMs),C.resultFile].map(si).join(","));return[p.join(","),...E].join(`
`)+`
`}const r=i.filter(p=>p.status==="done").length,f=i.filter(p=>p.status==="failed").length,c=e.decisions.filter(p=>as(p.createdAtMs,t,s)),h=e.decisions.filter(p=>p.status==="pending").length,g=e.updates.filter(p=>as(p.atMs,t,s)).sort((p,E)=>E.atMs-p.atMs),v=["# Muse Network operations report","",`Range: ${nt(t)} to ${nt(s)}`,"","## Summary","",`- Businesses: ${e.businesses.length}`,`- Experts: ${e.experts.length} (${e.experts.filter(p=>p.paused).length} paused)`,`- Tasks in range: ${i.length} (${r} done, ${f} failed)`,`- Decisions in range: ${c.length} (${h} pending overall)`,`- Autonomy: ${e.settings.autonomy}${e.settings.killSwitch?" (kill switch ON)":""}`,"","## Expert completion",""];if(e.experts.length===0)v.push("No experts yet.","");else{v.push("| Expert | Department | Done | Total | Completion |","| --- | --- | ---: | ---: | ---: |");for(const p of e.experts){const E=Un(e,p,null,t,s);v.push(`| ${me(p.name)} | ${me(p.department)} | ${E.done} | ${E.total} | ${E.percent===null?"No data":`${E.percent}%`} |`)}v.push("")}if(v.push("## Tasks",""),i.length===0)v.push("No tasks in this range.","");else{v.push("| Created | Title | Expert | Business | Status | Priority |","| --- | --- | --- | --- | --- | --- |");for(const p of i)v.push(`| ${nt(p.createdAtMs)} | ${me(p.title)} | ${me(p.expertId?a(p.expertId):p.accountId)} | ${me(p.businessId?o(p.businessId):"")} | ${p.status} | ${p.priority} |`);v.push("")}if(v.push("## Decisions",""),c.length===0)v.push("No decisions in this range.","");else{for(const p of c)v.push(`- [${p.status}] ${me(p.title)}${p.recommendation?` — recommended: ${me(p.recommendation)}`:""}`);v.push("")}if(v.push("## KPIs",""),e.kpis.length===0)v.push("No KPIs yet.","");else{v.push("| KPI | Business | Current | Target | Unit |","| --- | --- | ---: | ---: | --- |");for(const p of e.kpis)v.push(`| ${me(p.name)} | ${me(p.businessId?o(p.businessId):"")} | ${p.current} | ${p.target} | ${me(p.unit)} |`);v.push("")}if(v.push("## Schedules",""),e.schedules.length===0)v.push("No schedules yet.","");else{for(const p of e.schedules)v.push(`- ${me(p.title)}: ${p.cadence} at ${p.time}${p.timezone?` (${p.timezone})`:""}, ${p.enabled?"enabled":"disabled"}, next run ${nt(p.nextRunMs)||"not set"}`);v.push("")}if(v.push("## Updates",""),g.length===0)v.push("No updates in this range.","");else for(const p of g)v.push(`### ${me(p.title)}`,"",p.body,"");return v.join(`
`)}const ai=Object.freeze(Object.defineProperty({__proto__:null,EXPERT_TEMPLATES:Ya,NETWORK_OPS_CAPS:le,WORKFLOW_TEMPLATES:Ja,addAudit:Za,completionForExpert:Un,computeNextRun:Xa,createNetworkOpsState:Ka,dateRangePreset:Qa,defaultOpsSettings:Qs,dueSchedules:Fn,exportOpsReport:ni,filterExperts:ei,newOpsId:Js,normalizeNetworkOpsState:Va,opsHealth:ti},Symbol.toStringTag,{value:"Module"}));function $e(e){const t=(e||"M").trim();return(Array.from(t)[0]??"").toUpperCase()}const ii="Waiting for response…";function oi(e){return e.content?{text:e.content,isSystemText:!1}:e.error?{text:e.error,isSystemText:!0}:e.status==="pending"?{text:ii,isSystemText:!0}:{text:"",isSystemText:!1}}const Hn="muse_mobile_last_account_v1",Wn="https://github.com/shantoaitools/muse-manager",ri='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13v3.16c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>';let y=null,K={connected:!1,hostOnline:!1,latencyMs:null,error:null},B=null,w="account_chat",m=null,ae=null,H=!1,V=!1,Fs=!1,we=!1,rt=!1,he=new Map,It=new Map,Es=new Map,is=new Map,Et=null,Nt=!1,Tt=!1,gt=0,At=null,F=null,jt="native",je=!1,Ct=0,vt=0,ms="";function fs(){Ct+=1,vt+=1,F=null,we=!1,je=!1}let Xs=new Map,Pt=new Map,Wt=new Map,Ke=!1,hs=null,Ds=null,Os=null,fe="",Kt="",it="",Le=[],Ve=null,se=!1,ee=null,Ye=null,os=!1,Kn=0,rs=0,Ss="",ne=!1,zt=!1,Pe=!1,Je=!1,O=[],xs="",te=[],Y=[],gs=!1,Hs=!1,Dt="",T=null,Ot=!1,S="",q=!1,gn=0,bs=0,_t=null,ls=!1,cs=0,_=null,D=null,ye="",ge=null,De=[],Is="",yt=!1,Qe="projects",ze=null,Z="",kt="all",wt="",Be="";function l(e){return String(e??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;")}function vs(e){const t=String(e||"").trim();return/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(t)?t:""}function Ws(e){const t=String(e||"").trim();return/^https?:\/\/[^\s"'<>]+$/i.test(t)?t:vs(t)}function bn(e){const t=String(e||"").trim();return!t||/[<>;{}()\\]|url\s*\(|expression\s*\(/i.test(t)?"":t.slice(0,64)}function vn(e,t){const s=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"");try{const a=new DOMParser().parseFromString(s,"text/html");return a.querySelectorAll("script, iframe, object, embed, applet, frame, frameset, meta[http-equiv], base").forEach(o=>o.remove()),a.querySelectorAll("*").forEach(o=>{for(const i of Array.from(o.attributes)){const r=i.name.toLowerCase(),f=i.value.trim();(r.startsWith("on")||r==="srcdoc"||(r==="href"||r==="src"||r==="action"||r==="formaction"||r==="xlink:href")&&/^(?:javascript|vbscript|data:text\/html):/i.test(f.replace(/[\s\u0000-\u001f]+/g,"")))&&o.removeAttribute(i.name)}}),t?`<!doctype html>
${a.documentElement.outerHTML}`:a.body.innerHTML}catch{return l(s)}}function li(){const e=new Uint8Array(12);return typeof crypto<"u"&&crypto.getRandomValues&&crypto.getRandomValues(e),Array.from(e,t=>t.toString(16).padStart(2,"0")).join("")||String(Date.now())}function ut(e){const t=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"").trim(),s=[],n=o=>{const i=s.length;return s.push(o),`\0HOLD${i}\0`};let a=l(t);return a=a.replace(/```([\s\S]*?)```/g,(o,i)=>n(`<pre><code>${i.trim()}</code></pre>`)),a=a.replace(/`([^`\n]+)`/g,(o,i)=>n(`<code>${i}</code>`)),a=a.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s<>"')]+)\)/g,(o,i,r)=>n(`<a href="${r}" target="_blank" rel="noopener noreferrer">${i}</a>`)),a=a.replace(/\*\*([^*\n]+)\*\*/g,"<strong>$1</strong>"),a=a.replace(/(https?:\/\/[^\s<>"')]+)/g,'<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'),a.replace(/\u0000HOLD(\d+)\u0000/g,(o,i)=>s[Number(i)]??"")}function zn(e,t){if(!e)return"";const s=String(t||"").trim().slice(0,220);return`<div class="approval-banner">
    <div class="approval-info">
      <div class="approval-title">⚠️ This account has a tool approval awaiting confirmation</div>
      ${s?`<div class="approval-detail">${l(s)}</div>`:""}
    </div>
    <div class="approval-actions">
      <button class="btn sm" id="btn-deny-pending">Deny</button>
      <button class="btn sm primary" id="btn-approve-pending">Allow</button>
    </div>
  </div>`}async function ci(e){return new Promise(t=>{const s=new FileReader;s.onerror=()=>t(null),s.onload=()=>{const n=new Image;n.onerror=()=>t(null),n.onload=()=>{try{const o=Math.min(1,1200/Math.max(n.width||1,n.height||1)),i=Math.max(1,Math.round((n.width||1)*o)),r=Math.max(1,Math.round((n.height||1)*o)),f=document.createElement("canvas");f.width=i,f.height=r;const c=f.getContext("2d");if(!c){t(null);return}c.drawImage(n,0,0,i,r);const h=f.toDataURL("image/jpeg",.8);if(!h||!h.startsWith("data:image/")){t(null);return}t({id:`mob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`,name:(e.name||"photo.jpg").replace(/\.[^.]+$/,"")+".jpg",mimeType:"image/jpeg",dataUrl:h})}catch{t(null)}},n.src=String(s.result||"")},s.readAsDataURL(e)})}function b(e,t=2200){hs=e,yn(),Ds&&window.clearTimeout(Ds),Ds=window.setTimeout(()=>{hs=null,yn()},t)}function yn(){let e=document.getElementById("muse-mobile-toast");if(!hs){e?.remove();return}e||(e=document.createElement("div"),e.id="muse-mobile-toast",e.className="toast",document.body.appendChild(e)),e.textContent=hs}function di(e){try{localStorage.setItem(Hn,e)}catch{}}function ui(){try{return localStorage.getItem(Hn)}catch{return null}}function Ms(){return[...B?.accounts??[]].sort((t,s)=>+!!s.pinned-+!!t.pinned)}function lt(){const e=Ms();if(e.length===0){m=null;return}if(m&&e.some(s=>s.id===m))return;const t=ui();if(t&&e.some(s=>s.id===t)){m=t;return}if(B?.activeAccountId&&e.some(s=>s.id===B.activeAccountId)){m=B.activeAccountId;return}m=e[0].id}function St(){return y?K.connected&&K.hostOnline?"ok":K.connected?"warn":"err":""}function Ze(e){return e.botState==="needs_auth"?"warn":e.botState==="working"?"working":e.authState==="authenticated"?"ok":e.authState==="logged_out"?"err":""}function Xt(e){const t=e.quotaDetail;if(t){const n=t.planUsedPercent??e.quotaPercent??0;return n>=99&&t.extraLabel?{pct:t.extraUsedPercent??0,label:`Base full · Extra ${t.extraUsedPercent??0}%`,isExtra:!0}:{pct:n,label:`${t.planLabel||"Base"} ${n}%`,isExtra:!1}}const s=e.quotaPercent??0;return{pct:s,label:e.quotaText||(e.quotaPercent!=null?`Used ${s}%`:"Online"),isExtra:!1}}function We(e){e.style.height="auto",e.style.height=`${Math.min(118,Math.max(32,e.scrollHeight))}px`}function Gn(e){const t=he.get(e.id),s=Pt.get(e.id),n=[...t?.messages??[]];s&&Date.now()-s.atMs<45e3&&(n.some(v=>v.role==="user"&&v.content.trim()===s.text.trim())||n.push({role:"user",content:s.text}));const a=!!(t?.isGenerating||e.botState==="working"),o=!!(t?.hasPendingApproval||e.botState==="needs_auth"),i=String(t?.approvalDetail||"").trim(),r=n.map(g=>`${g.images?.length||0}:${g.videos?.length||0}:${g.audios?.length||0}/${g.audios?.filter(v=>!!v.url).length||0}:${g.cards?.length||0}:${g.options?.length||0}:${g.links?.length||0}`).join(","),f=`${e.id}|${a?1:0}|${o?1:0}|${i.slice(0,40)}|${n.length}|${r}|${n[n.length-1]?.content.slice(-80)||""}|${t?1:0}`;if(!t&&n.length===0)return{fp:f,isWorking:a,needsApproval:o,approvalDetail:i,html:`
        <div class="skeleton-wrap">
          <div class="skel-bubble" style="width:68%;align-self:flex-start"></div>
          <div class="skel-bubble" style="width:52%;align-self:flex-end"></div>
          <div class="skel-bubble" style="width:76%;align-self:flex-start;height:66px"></div>
        </div>
      `};const c=n.length===0?`<div class="empty-state">
          <div>No messages in this conversation yet; send one to get started</div>
          <button class="btn sm" id="btn-sync-history-empty" style="margin-top:12px">↻ Resync History</button>
        </div>`:`<div class="history-top-bar">
            <button class="history-pill-btn" id="btn-load-earlier">↑ Load Earlier History</button>
          </div>`+n.map((g,v)=>{const E=(v>0?n[v-1].role:null)!==g.role,C=Array.isArray(g.images)&&g.images.length>0?`<div class="msg-imgs">${g.images.map(L=>Ws(L)).filter(Boolean).map(L=>`<img class="msg-img" src="${l(L)}" alt="" loading="lazy" />`).join("")}</div>`:"",j=Array.isArray(g.videos)&&g.videos.length>0?`<div class="msg-videos">${g.videos.map(L=>{const xe=Ws(L.poster),Fe=L.url&&/^https?:\/\/[^\s"'<>]+$/i.test(L.url)?L.url:"";return Fe?`<div class="msg-video-card"><video class="msg-video" controls playsinline preload="metadata"${xe?` poster="${l(xe)}"`:""} src="${l(Fe)}"></video></div>`:`<div class="msg-video-card">${xe?`<img class="msg-img" src="${l(xe)}" alt="" loading="lazy" />`:""}<div class="msg-video-badge">🎬 Video generated · view or download the original on your computer</div></div>`}).join("")}</div>`:"",$=Array.isArray(g.audios)&&g.audios.length>0?`<div class="msg-audios">${g.audios.map(L=>{const xe=L.url&&(/^https?:\/\/[^\s"'<>]+$/i.test(L.url)||/^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.=_-]+)*;base64,[A-Za-z0-9+/=]+$/i.test(L.url))?L.url:"",Fe=L.durationSec&&L.durationSec>0?`${L.durationSec}"`:"";return xe?`<div class="msg-audio-card"><audio class="msg-audio" controls preload="metadata" src="${l(xe)}"></audio></div>`:`<div class="msg-audio-card fallback"><span class="msg-audio-wave">${rn}</span><span>Voice message${Fe?` · ${Fe}`:""} · Listen on desktop</span></div>`}).join("")}</div>`:"",u=Array.isArray(g.links)&&g.links.length>0?`<div class="msg-links">${g.links.filter(L=>L&&typeof L.url=="string"&&/^https?:\/\/[^\s"'<>]+$/i.test(L.url)).map(L=>`<a class="msg-link-chip" href="${l(L.url)}" target="_blank" rel="noopener noreferrer">🔗 ${l(L.label||L.url)}</a>`).join("")}</div>`:"",M=Array.isArray(g.cards)&&g.cards.length>0?`<div class="msg-cards">${g.cards.map(L=>{const xe=L.kind==="space",Fe=l(L.badge||(xe?"Space":"FILE")),Ia=L.href&&/^https?:\/\/[^\s"'<>]+$/i.test(L.href)?L.href:"",cn=L.subtitle?`<div class="msg-card-sub">${l(L.subtitle)}</div>`:"";return xe?`<button type="button" class="msg-rich-card is-space" data-relay-open-space-href="${l(Ia)}" data-relay-open-space-title="${l(L.title)}"><span class="msg-card-badge space">${Fe}</span><span class="msg-card-body"><span class="msg-card-title">${l(L.title)}</span>${cn}</span><span class="msg-card-arrow">›</span></button>`:`<div class="msg-rich-card is-file"><span class="msg-card-badge file">${Fe}</span><span class="msg-card-body"><span class="msg-card-title">${l(L.title)}</span>${cn}</span></div>`}).join("")}</div>`:"",N=g.role==="assistant"&&Array.isArray(g.options)&&g.options.length>0?`<div class="msg-options">${g.options.map(L=>`<button type="button" class="msg-option-pill" data-relay-option="${l(L)}">${l(L)}</button>`).join("")}</div>`:"",be=g.content?ut(g.content):"",Se=g.role==="user"?"user":"assistant",pt=E?Se==="assistant"?`<div class="msg-sender">
                    <span class="msg-mini-av">${e.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l($e(e.alias))}</span>
                    <span>${l(e.alias)}</span>
                  </div>`:'<div class="msg-sender user-side"><span>Me</span></div>':"";return`
            <div class="msg-row ${Se}">
              ${pt}
              <div class="bubble">${be}${C}${j}${$}${M}${u}${N}</div>
            </div>
          `}).join("");return{fp:f,isWorking:a,needsApproval:o,approvalDetail:i,html:c+(a?`<div class="msg-row assistant">
        <div class="bubble" style="display:inline-flex;align-items:center;gap:9px;color:var(--text-muted)">
          <span class="typing-dots"><i></i><i></i><i></i></span>
          <span style="font-size:13.5px">Muse is thinking…</span>
          <button class="btn-stop-gen" id="btn-stop-generation" type="button">■ Stop</button>
        </div>
      </div>`:"")}}function Vn(e){const t=e?.messages??[],s=t[t.length-1],n=`${e?.id||""}|${t.length}|${s?.status||""}|${s?.content.slice(-80)||""}`;if(t.length===0)return{fp:n,html:'<div class="empty-state">No group messages yet; @mention a member below or just send</div>'};const a=t.map(o=>{const i=o.role==="user",r=o.status==="streaming"||o.status==="pending"?'<span class="badge working"><span class="pulse-dot"></span>Replying</span>':o.status==="error"||o.status==="needs_auth"?`<span class="badge err">${o.status==="needs_auth"?"Needs Approval":"Failed"}</span>`:"",f=oi(o);return`
        <div class="msg-row ${i?"user":"assistant"}">
          ${i?"":`<div class="msg-sender">${l(o.senderName)} ${r}</div>`}
          <div class="bubble">${ut(f.text)}</div>
        </div>
      `}).join("");return{fp:n,html:a}}function oe(){const e=y?K.hostOnline?`${y.config.mode==="relay"?"E2EE":"LAN"}${K.latencyMs!=null?` · ${K.latencyMs}ms`:""}`:K.error?"Reconnecting":"Connecting":"Mobile Relay";return`
    <div class="brand-bar">
      <div class="brand-bar-left">
        <img class="brand-mini-ico" src="./icon-192.png" alt="" />
        <span class="brand-title">Muse Manager</span>
      </div>
      <div class="brand-bar-right">
        ${y?`<button class="brand-status-pill ${w==="relay_settings"?"active":""}" id="btn-open-relay-settings" title="Mobile Relay connection settings" aria-label="Relay connection settings">
                <span class="conn-dot ${St()}"></span>
                <span id="brand-status-text">${l(e)}</span>
              </button>`:`<span class="brand-status-pill">
                <span class="conn-dot ${St()}"></span>
                <span>${l(e)}</span>
              </span>`}
        <a class="brand-gh-link" href="${Wn}" target="_blank" rel="noopener noreferrer" title="Muse Manager GitHub" aria-label="GitHub open-source repo">
          ${ri}
        </a>
      </div>
    </div>
  `}function de(){if(!y)return"";const e=B?.groups.length??0,t=w==="account_chat",s=w==="spaces",n=w==="groups"||w==="group_chat",a=w==="network"||w==="network_project",o=Y.some(r=>r.status==="running"),i=w==="account_settings";return`
    <nav class="bottom-tabbar" aria-label="Muse navigation">
      <button class="tabbar-btn ${t?"active":""}" data-nav-tab="account_chat">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>Chat</span>
      </button>
      <button class="tabbar-btn ${s?"active":""}" data-nav-tab="spaces">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
        <span>Spaces</span>
      </button>
      <button class="tabbar-btn ${n?"active":""}" data-nav-tab="groups">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        ${e>0?`<span class="tabbar-badge">${e}</span>`:""}
        <span>Group Chat</span>
      </button>
      <button class="tabbar-btn ${a?"active":""}" data-nav-tab="network">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2 6.4 16.8M13.2 7.2l4.4 9.6M7.5 19h9"/></svg>
        ${o?'<span class="tabbar-badge">●</span>':""}
        <span>Muse Network</span>
      </button>
      <button class="tabbar-btn ${i?"active":""}" data-nav-tab="account_settings">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Account Settings</span>
      </button>
    </nav>
  `}function pi(){if(!V)return"";const e=m?B?.accounts.find(a=>a.id===m):null,t=m?It.get(m):null,s=t?.threads??[],n=t?.newSideChatLabel?`+ ${t.newSideChatLabel.replace(/^\+\s*/,"")}`:"+ New Chat";return`
    <div class="switcher-backdrop" id="threads-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Side chat list">
      <div class="sheet-grabber-wrap" id="btn-close-threads">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span>Side Chats · ${l(e?.alias||"Muse")}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button class="btn sm" id="btn-drawer-new-chat" data-new-side-label="${l(t?.newSideChatLabel||"")}">${l(n)}</button>
          <button class="icon-btn" id="btn-drawer-refresh-threads" style="width:30px;height:30px" title="Refresh side chat list" aria-label="Refresh side chats">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
      <div class="switcher-list">
        ${Fs&&s.length===0?'<div class="empty-state" style="padding:24px 12px">Syncing side chat list from your computer…</div>':s.length===0?`<div class="empty-state" style="padding:20px 12px">
                  <div>No side chats for this account yet; use the top-right to create or refresh</div>
                </div>`:s.map((a,o)=>`
                  <button class="thread-item ${a.active?"active":""}" data-select-thread-idx="${o}" data-thread-href="${l(a.href||"")}" data-thread-label="${l(a.title)}">
                    <div class="thread-ico">
                      ${a.isSideChat?'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>':'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'}
                      ${a.unread?'<span class="unread-dot" style="top:-2px;right:-2px"></span>':""}
                    </div>
                    <div class="thread-meta">
                      <div class="thread-title">${l(a.title)}</div>
                      ${a.preview?`<div class="thread-sub">${l(a.preview)}</div>`:""}
                    </div>
                    ${a.active?'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>':""}
                  </button>
                `).join("")}
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-drawer-go-main">💬 Main Chat</button>
        <button class="sw-foot-btn" id="btn-drawer-go-spaces">🗂️ Spaces</button>
        <button class="sw-foot-btn" id="btn-drawer-go-acc-settings">⚙️ Account Settings</button>
      </div>
    </div>
  `}function mi(){return`
    <header class="app-header">
      ${oe()}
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
  `}function ue(){if(!H)return"";const e=Ms();return`
    <div class="switcher-backdrop" id="switcher-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Switch Muse Account">
      <div class="sheet-grabber-wrap" id="btn-close-sheet">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span class="conn-dot ${St()}"></span>
          <span>Switch Muse Account (${e.length})</span>
        </div>
        <button class="icon-btn" id="btn-sw-refresh" style="width:30px;height:30px" title="Sync status and quota" aria-label="Sync status">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
      </div>
      ${e.length>0?`<div class="avatar-rail">
              ${e.map(t=>`
                    <button class="avatar-rail-btn ${w==="account_chat"&&m===t.id?"active":""}" data-switch-account="${l(t.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar lg">${t.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l($e(t.alias))}</div>
                        <span class="sw-status-dot ${Ze(t)}"></span>
                      </div>
                      <span class="avatar-rail-name">${l(t.alias)}</span>
                    </button>
                  `).join("")}
            </div>`:""}
      <div class="switcher-list">
        ${e.length===0?'<div class="empty-state" style="padding:20px 10px">No accounts yet; add one on your computer first</div>':e.map(t=>{const s=w==="account_chat"&&m===t.id,n=Xt(t),a=t.botState==="needs_auth"?'<span class="badge warn">Needs Approval</span>':t.botState==="working"?'<span class="badge working"><span class="pulse-dot"></span>Working</span>':"";return`
                    <button class="switcher-item ${s?"active":""}" data-switch-account="${l(t.id)}">
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${t.pinned?"📌 ":""}${l(t.alias)}</span>
                          ${a}
                        </div>
                        <div class="sw-quota-mini">
                          <div class="quota-bar"><div class="quota-fill ${n.isExtra?"extra":n.pct>=98?"full":""}" style="width:${Math.min(100,Math.max(0,n.pct))}%"></div></div>
                          <span>${l(n.label)}</span>
                        </div>
                      </div>
                      ${s?'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>':""}
                    </button>
                  `}).join("")}
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-sw-best">⚡ Best Quota</button>
        <button class="sw-foot-btn ${w==="account_settings"?"active":""}" id="btn-sw-acc-settings">⚙️ Account Settings</button>
        <button class="sw-foot-btn ${w==="relay_settings"?"active":""}" id="btn-sw-relay-conn">🔗 Relay Connection</button>
      </div>
    </div>
  `}function Yn(){const e=Ms(),t=e.find(a=>a.id===m)||e[0]||null,s=e.some(a=>a.botState==="needs_auth"),n=e.length;return`
    <button class="composer-av-btn" data-open-switcher="1" aria-expanded="${H?"true":"false"}" aria-label="Switch Muse Account">
      <div class="composer-av-circle">
        ${t?.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l($e(t?.alias||"M"))}
      </div>
      ${s?'<span class="composer-av-badge warn">!</span>':n>1?`<span class="composer-av-badge">${n}</span>`:""}
    </button>
  `}function Jn(){const e=ee;if(!e||e.status==="idle"||e.status==="succeeded"||e.status==="failed"&&Ss===e.transferId)return"";const t=e.status==="failed",s=e.message||(t?"Transfer failed on your computer. Nothing was switched.":"Transfer is running on your computer…"),n=e.exportPath&&!s.includes(e.exportPath)?`<div class="transfer-banner-sub">Saved export file: ${l(e.exportPath)}</div>`:"";return`
    <div class="transfer-banner ${t?"error":""}" role="status">
      <div class="transfer-banner-main">
        ${t?"":'<span class="pulse-dot"></span>'}
        <div class="transfer-banner-text">
          <div>${l(s)}</div>
          ${t?n:'<div class="transfer-banner-sub">Keep Muse Manager open on your computer. You can leave this screen; Transfer keeps running there.</div>'}
        </div>
      </div>
      ${t?'<button class="btn sm" id="btn-dismiss-transfer-banner">Dismiss</button>':""}
    </div>
  `}function fi(){if(!se)return"";const e=m?B?.accounts.find(s=>s.id===m):null,t=Pn(B?.accounts??[],m);return`
    <div class="switcher-backdrop" id="transfer-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Transfer chat to another account">
      <div class="sheet-grabber-wrap" id="btn-close-transfer-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>⇄ Transfer Chat to Another Account</span></div>
      </div>
      <div class="picker-hint">
        Choose the target account. Your computer will ask Muse in “${l(e?.alias||"this account")}”
        to create one complete export file of only this chat, download it, switch to the target
        account, and import the file into a new chat there so work continues from exactly where
        this chat left off. This can take a while; keep Muse Manager open on your computer.
      </div>
      <div class="switcher-list">
        ${t.length===0?'<div class="empty-state" style="padding:20px 12px">No other signed-in account is available for Transfer. Sign in to another account on your computer first.</div>':t.map(s=>{const a=[Xt(s).label,s.authState==="unknown"?"Sign-in status unknown":""].filter(Boolean).join(" · ");return`
                    <button class="switcher-item" data-transfer-target="${l(s.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${s.avatarUrl?`<img src="${l(s.avatarUrl)}" alt="" />`:l($e(s.alias))}</div>
                        <span class="sw-status-dot ${Ze(s)}"></span>
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${l(s.alias)}</span></div>
                        <div class="sw-quota-mini"><span>${l(a)}</span></div>
                      </div>
                    </button>
                  `}).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-transfer-picker">Cancel</button>
      </div>
    </div>
  `}function Qn(){if(zt&&O.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=Dn(O,xs),t=Xe(O,te);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${O.length===0?"No skills in your library yet. Import a SKILL.md file to get started.":"No skills match your search."}</div>`:e.map(s=>{const n=$s(s),a=t.includes(s.id),o=!a&&t.length>=dt,i=[`/${s.slug}`,s.description].filter(Boolean).join(" · ");return`
        <label class="switcher-item skill-item ${n?"":"disabled"}">
          <input type="checkbox" class="skill-check" data-skill-attach-id="${l(s.id)}"
            ${a?"checked":""} ${n&&!o?"":"disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${l(s.name)}</span>
              ${s.category?`<span class="badge">${l(s.category)}</span>`:""}
              ${n?"":'<span class="badge warn">Disabled</span>'}
            </span>
            ${i?`<span class="skill-sub">${l(i)}</span>`:""}
          </span>
        </label>
      `}).join("")}function hi(){if(!ne)return"";const e=Xe(O,te).length;return`
    <div class="switcher-backdrop" id="skill-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Attach skills to chat">
      <div class="sheet-grabber-wrap" id="btn-close-skill-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Attach Skills to Chat</span></div>
      </div>
      <div class="picker-hint">
        Pick up to ${dt} skills from your library on your computer. Each selected
        skill is attached to this chat as a SKILL.md file with a training prompt, so Muse learns
        it and keeps applying it. Disabled skills are shown but cannot be selected; enable them
        in Skills &amp; Plugins on your computer first.
      </div>
      <div class="picker-search-wrap">
        <input id="skill-picker-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${l(xs)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="skill-picker-list">${Qn()}</div>
      <div class="picker-foot">
        <input type="file" id="skill-import-input" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden />
        <button class="btn sm" id="btn-import-skill" ${Pe?"disabled":""}>
          ${Pe?"Importing…":"Import skill file"}
        </button>
        <span class="picker-count" id="skill-picker-count">${e} selected (max ${dt})</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-skill-picker">Cancel</button>
        <button class="btn sm primary" id="btn-attach-skills"
          ${e===0||Pe||zt||Je?"disabled":""}>
          Attach to Chat
        </button>
      </div>
    </div>
  `}function gi(e){const t=e?B?.accounts.find(f=>f.id===e):null;if(!t)return`
      <header class="app-header">
        ${oe()}
        <div class="header-main-row">
          <div class="header-left">
            <span class="conn-dot ${St()}"></span>
            <div>
              <div class="header-title">Syncing Accounts</div>
              <div class="header-sub">${l(K.error||"Connecting to your computer…")}</div>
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
        <div class="empty-state">${B?"No Muse accounts added on your computer yet":"Connecting to Muse Manager on your computer…"}</div>
      </main>
      ${de()}
      ${ue()}
    `;const s=Gn(t);fe=s.fp;const n=B?.quickPrompts??[],a=Xt(t),i=!!It.get(t.id)?.threads?.some(f=>f.unread),r=s.isWorking?"Muse is replying…":K.error?K.error:a.label;return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <button class="icon-btn hamburger-btn" id="btn-open-threads" title="Side chats and conversations" aria-label="Side chat list">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="16" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          ${i?'<span class="unread-dot"></span>':""}
        </button>
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${t.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l($e(t.alias))}</div>
            <span class="sw-status-dot ${Ze(t)}"></span>
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${l(t.alias)}</span>
              <svg class="header-chevron ${H?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub" id="chat-header-sub">${l(r)}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="btn sm" id="btn-handoff-chat" title="Continue on best-quota account with context">↪ Handoff</button>
          <button class="btn sm" id="btn-transfer-chat" ${ee?.status==="running"&&Ye!==null?"disabled":""}
            title="${ee?.status==="running"?"Chat transfer in progress on your computer…":"Transfer this chat to another account: exports this chat in full, then imports it into a new chat in the account you choose"}">⇄ ${ee?.status==="running"&&Ye!==null?"Transferring…":"Transfer"}</button>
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
      ${zn(s.needsApproval,s.approvalDetail)}
    </div>
    <div id="transfer-banner-slot">${Jn()}</div>
    <div class="chat-messages" id="chat-messages-scroll">${s.html}</div>
    ${rt&&n.length?`<div class="quick-chips">
            ${n.map(f=>`<button class="chip" data-quick-prompt="${l(f.content)}">${l(f.label)}</button>`).join("")}
          </div>`:""}
    ${Le.length>0?`<div class="pending-photos-bar">
            ${Le.map((f,c)=>`<div class="pending-photo-item">
                  <img src="${l(f.dataUrl)}" alt="" />
                  <button type="button" class="pending-photo-del" data-remove-photo="${c}" aria-label="Remove image">✕</button>
                </div>`).join("")}
          </div>`:""}
    <div class="composer-bar">
      ${Yn()}
      <div class="composer-pill">
        <input type="file" id="chat-photo-input" accept="image/*" multiple hidden />
        <button class="composer-inline-btn voice-wave-btn ${Jt==="chat-input"?"listening":""}" id="btn-voice-chat" type="button" title="Voice to text" aria-label="Voice input">
          ${rn}
        </button>
        <button class="composer-inline-btn" id="btn-pick-photo" type="button" title="Send image" aria-label="Send image">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
        </button>
        <button class="composer-inline-btn composer-skills-btn" id="btn-open-skill-picker" type="button"
          ${Je?"disabled":""}
          title="Attach skill file(s) from your Skill Library to this chat with a training prompt"
          aria-label="Attach skills to this chat">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>${Je?"Attaching…":"Skills"}</span>
        </button>
        ${n.length?`<button class="composer-inline-btn ${rt?"active":""}" id="btn-toggle-prompts" title="Quick prompts" aria-label="Quick prompts">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              </button>`:""}
        <textarea id="chat-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message ${l(t.alias)} …"></textarea>
        <button id="btn-send-chat" class="send-btn" ${Ke?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${Ve?`<div class="img-lightbox" id="img-lightbox">
            <button type="button" class="img-lightbox-close" id="btn-close-lightbox" aria-label="Close preview">✕</button>
            <img src="${l(Ve)}" alt="" />
          </div>`:""}
    ${de()}
    ${pi()}
    ${ue()}
    ${fi()}
    ${hi()}
  `}function bi(e){ms=li();const s=`<script>
(function(){
var __nonce = ${JSON.stringify(ms)};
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
<\/script>`,n=`<style>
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
</style>`;if(e.spaceIsFullDoc&&e.spaceHtml){let j=vn(e.spaceHtml,!0);const $='<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />';return/<head[^>]*>/i.test(j)?j=j.replace(/<head([^>]*)>/i,`<head$1>${$}${n}`):j=`${$}${n}${j}`,/<\/body>/i.test(j)?j=j.replace(/<\/body>/i,`${s}</body>`):j+=s,j}const a=(e.spaceCss||"").replace(/<\/style/gi,"<\\/style"),o=vn(e.spaceHtml||"",!1),i=(e.spaceLinks??[]).filter(j=>/^https?:\/\//i.test(j)).slice(0,16).map(j=>`<link rel="stylesheet" href="${l(j)}" />`).join(`
`),r=/^https?:\/\//i.test(e.spaceBaseUrl||"")?e.spaceBaseUrl:/^https?:\/\//i.test(e.url||"")?e.url:"https://muse.ai/",f=e.spaceHtmlClass?` class="${l(e.spaceHtmlClass)}"`:"",c=e.spaceHtmlTheme?` data-theme="${l(e.spaceHtmlTheme)}"`:"",h=e.spaceHtmlStyle?` style="${l(e.spaceHtmlStyle)}"`:"",g=bn(e.spaceBg),v=bn(e.spaceColor),E=!g||g==="rgba(0, 0, 0, 0)"||g==="transparent"?"":`background:${g};`,C=v?`color:${v};`:"";return`<!doctype html>
<html${f}${c}${h}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />
<base href="${l(r)}" target="_blank" />
${i}
<style>${a}</style>
${n}
<style>
  html, body { ${E} ${C} }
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
${s}
</body>
</html>`}function vi(){const e=m?B?.accounts.find(i=>i.id===m):null;if(Et!==!1&&m){const i=is.get(m),r=vs(i?.snapshotDataUrl),f=!!r;return`
      <header class="app-header">
        ${oe()}
        <div class="header-main-row">
          <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
            <div class="sw-av-wrap">
              <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l($e(e?.alias||"M"))}</div>
              ${e?`<span class="sw-status-dot ${Ze(e)}"></span>`:""}
            </div>
            <div style="min-width:0;text-align:left">
              <div class="header-title-row">
                <span class="header-title">Spaces · ${l(e?.alias||"Muse")}</span>
                <svg class="header-chevron ${H?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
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
        ${f?`<div id="mobile-mirror-stage" style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none">
                <img id="mobile-mirror-img" src="${l(r)}" alt="Muse Spaces" draggable="false" style="max-width:100%;max-height:100%;width:auto;height:auto;display:block;pointer-events:none;background:#fff" />
              </div>`:`<div class="empty-state" style="padding:36px 20px">
                <div style="font-size:14px;font-weight:600;margin-bottom:6px">Loading ${l(e?.alias||"Muse")} mobile Space…</div>
                <div style="font-size:12px;color:var(--text-muted)">First open syncs this account's Muse mobile web page; takes about 2–3 seconds</div>
              </div>`}
        <div id="mobile-mirror-busy" class="space-mirror-progress" style="display:${Nt?"block":"none"}">
          <div class="space-mirror-progress-bar"></div>
        </div>
      </div>
      ${de()}
      ${ue()}
    `}if(F&&F.accountId===m){const i=F,r=i.tabs??[],f=i.items??[],c=i.actions??[],h=i.messages??[],g=(i.spaceHtml||"").trim(),v=/<(?:img|svg|table|canvas|h1|h2|h3|article|section|button)/i.test(g),p=typeof i.visibleTextLen=="number"?i.visibleTextLen:g.replace(/<[^>]+>/g,"").trim().length,E=g.length>=40&&(p>=10||v||!!i.spaceIsFullDoc),C=vs(i.snapshotDataUrl),j=!!C,$=i.diag?`Source: ${i.diag.source||"main"} · Subframes: ${i.diag.childFrames??0}/${i.diag.iframeCount??0}`:"";return`
      <header class="app-header">
        ${oe()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-spaces-list" aria-label="Back to Spaces list">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div style="min-width:0">
              <div class="header-title">${l(i.title)}</div>
              <div class="header-sub">${l(e?.alias||"Muse")} · Spaces</div>
            </div>
          </div>
          <div class="header-actions">
            ${i.hasComposer||h.length>0?'<button class="btn sm primary" id="btn-space-open-chat">💬 Chat</button>':""}
            <button class="icon-btn" id="btn-refresh-space-detail" title="Refresh Space" aria-label="Refresh Space">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      ${E?`<div class="space-full-wrap">
              <iframe id="space-live-iframe" class="space-full-iframe" sandbox="allow-scripts"></iframe>
              ${je||we?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
            </div>`:j?`<div class="space-full-wrap" style="overflow-y:auto;-webkit-overflow-scrolling:touch">
                <div class="space-snap-stage" id="space-mirror-stage" style="width:100%">
                  <img class="space-mirror-img" id="space-mirror-img" src="${l(C)}" alt="${l(i.title)}" draggable="false" />
                </div>
                ${je||we?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
              </div>`:`<main class="main-scroll">
                ${r.length>0?`<div class="sub-tabs">
                        ${r.map(u=>`<button class="sub-tab ${u.active?"active":""}" data-open-space-href="${l(u.href||"")}" data-open-space-label="${l(u.label)}">${l(u.label)}</button>`).join("")}
                      </div>`:""}
                ${c.length>0?`<div class="action-pills">
                        ${c.slice(0,6).map(u=>`<button class="chip" data-space-action="${l(u.label)}">${l(u.label)}</button>`).join("")}
                      </div>`:""}
                ${f.length>0?`<div class="spaces-list" style="margin-bottom:12px">
                        ${f.map(u=>`
                          <button class="space-card" data-open-space-href="${l(u.href||"")}" data-open-space-label="${l(u.title)}">
                            <div class="space-card-meta">
                              <div class="space-card-title">${l(u.title)}</div>
                              ${u.subtitle?`<div class="space-card-sub">${l(u.subtitle)}</div>`:""}
                            </div>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
                          </button>
                        `).join("")}
                      </div>`:""}
                <div class="card">
                  <h2>${l(i.title)}</h2>
                  <p style="margin-bottom:10px">Space content is loading on your computer; tap Resync below, or open the Space on your computer first.</p>
                  ${$?`<p style="font-size:11px;color:var(--text-muted);margin-bottom:10px">${l($)}</p>`:""}
                  <div style="display:flex;gap:8px">
                    <button class="btn primary sm" id="btn-refresh-space-empty" style="flex:1">↻ Resync</button>
                    <button class="btn sm" id="btn-spaces-focus-desktop" style="flex:1">🖥️ Show on Computer</button>
                  </div>
                </div>
              </main>`}
      ${de()}
      ${ue()}
    `}const t=m?Es.get(m):null,s=m?It.get(m)?.spaces??[]:[],n=t?.items&&t.items.length>0?t.items.filter(i=>!i.isToggle&&i.title&&i.title.length>=2).slice(0,24).map((i,r)=>({id:i.href||`sp_item_${r}`,title:i.title,preview:i.subtitle||"",href:i.href||""})):[],a=(t?.spaces&&t.spaces.length>0?t.spaces:s.length>0?s:n)??[],o=t?.newSpaceLabel||"";return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l($e(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${Ze(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">Spaces · ${l(e?.alias||"Muse")}</span>
              <svg class="header-chevron ${H?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${a.length>0?`Total ${a.length} Spaces · tap to sync web page`:"Sync this account's Muse Spaces"}</div>
          </div>
        </button>
        <div class="header-actions">
          ${o?`<button class="btn sm" id="btn-new-space" data-new-space-label="${l(o)}">+ New</button>`:""}
          <button class="icon-btn" id="btn-refresh-spaces" title="Refresh Spaces list" aria-label="Refresh Space">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${we&&a.length===0?`<div class="skeleton-wrap">
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
            </div>`:a.length>0?`<div class="spaces-list">
                ${a.map(i=>`
                  <button class="space-card" data-open-space-href="${l(i.href||"")}" data-open-space-label="${l(i.title)}">
                    <div class="thread-ico">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
                      ${i.unread?'<span class="unread-dot" style="top:-2px;right:-2px"></span>':""}
                    </div>
                    <div class="space-card-meta">
                      <div class="space-card-title">${l(i.title)}</div>
                      ${i.preview?`<div class="space-card-sub">${l(i.preview)}</div>`:""}
                    </div>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                `).join("")}
              </div>`:`<div class="card">
                <h2>${l(e?.alias||"Current Account")} · Spaces</h2>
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
    ${de()}
    ${ue()}
  `}function Xn(e){switch(e){case"draft":return"Draft";case"ready":return"Ready";case"running":return"Running";case"paused":return"Paused";case"done":return"Done";case"failed":return"Failed";case"cancelled":return"Cancelled";case"pending":return"Pending";case"blocked":return"Blocked";default:return e||"Unknown"}}function yi(e){return e==="done"?"ok":e==="running"?"working":e==="failed"||e==="cancelled"?"err":e==="paused"||e==="blocked"?"warn":""}function xt(e){const t=e==="running"?'<span class="pulse-dot"></span>':"";return`<span class="badge ${yi(e)}">${t}${l(Xn(e))}</span>`}function tt(e){if(!e||!Number.isFinite(e))return"";try{return new Date(e).toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}catch{return""}}function Zn(e){const t=e||{},s=(t.pending||0)+(t.running||0)+(t.done||0)+(t.failed||0)+(t.blocked||0),n=typeof t.total=="number"&&t.total>0?t.total:s;if(n===0)return"No tasks yet";const a=[`${t.done||0}/${n} tasks done`];return t.running&&a.push(`${t.running} running`),t.failed&&a.push(`${t.failed} failed`),t.blocked&&a.push(`${t.blocked} blocked`),a.join(" · ")}function As(e){return(e||[]).map(t=>O.find(s=>s.id===t)?.name||t).filter(Boolean).join(", ")}function Zs(e,t){return t?e.members.find(s=>s.accountId===t)?.alias||B?.accounts.find(s=>s.id===t)?.alias||t:"Unassigned"}function Ut(){return!!(_||D||ye||ge)}function ki(){if(Qe!=="projects")return $i();const e=gs;return`
    <header class="app-header">
      ${oe()}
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
      ${aa()}
      ${gs&&!Hs?'<div class="empty-state">Loading Muse Network projects from your computer…</div>':Dt&&Y.length===0?`<div class="card">
                <h2>Could not load Muse Network</h2>
                <p>${l(Dt)}</p>
                <button class="btn primary sm" id="btn-network-retry-list">Retry</button>
              </div>`:Y.length===0?`<div class="empty-state">
                  <div>No Muse Network projects yet. Create one, give each signed-in account a responsibility, then Auto-plan or add tasks and Run.</div>
                  <button class="btn primary sm" id="btn-network-new-empty" style="margin-top:14px">+ New Project</button>
                </div>`:`<div class="section-list">
                  ${Y.map(t=>`
                    <article class="group-card" data-open-network-project="${l(t.id)}">
                      <div class="acc-top">
                        <div class="avatar" style="background:linear-gradient(135deg,#0ea5e9,#6366f1)">N</div>
                        <div class="acc-meta">
                          <div class="acc-name-row">
                            <span class="acc-name">${l(t.name||"Untitled project")}</span>
                            ${xt(t.status)}
                          </div>
                          <div class="acc-email">${l(t.goal||"No goal set")}</div>
                          <div class="network-card-meta">${t.memberCount} member${t.memberCount===1?"":"s"} · ${l(Zn(t.taskCounts))}${t.updatedAtMs?` · Updated ${l(tt(t.updatedAtMs))}`:""}</div>
                        </div>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                      </div>
                    </article>
                  `).join("")}
                </div>`}
    </main>
    ${de()}
    ${ue()}
    ${nn()}
    ${an()}
  `}const en="muse.networkOps.v1",X=ai,ea=[{id:"projects",label:"Projects"},{id:"command",label:"Command"},{id:"team",label:"Team"},{id:"tasks",label:"Tasks"},{id:"decisions",label:"Decisions"},{id:"schedules",label:"Schedules"},{id:"chief",label:"Chief"},{id:"reports",label:"Reports"},{id:"updates",label:"Updates"},{id:"activity",label:"Activity"},{id:"status",label:"Status"},{id:"settings",label:"Settings"}],ta=[{id:"chief-of-staff",name:"Chief of Staff",title:"Chief of Staff",department:"Leadership",icon:"",role:"coordinator",responsibility:"Coordinate the team, track priorities, surface blockers and prepare decision briefs."},{id:"marketing",name:"Marketing Expert",title:"Marketing Expert",department:"Marketing",icon:"",role:"worker",responsibility:"Plan campaigns, content calendars and growth experiments; report results."},{id:"sales",name:"Sales Expert",title:"Sales Expert",department:"Sales",icon:"",role:"worker",responsibility:"Qualify leads, draft outreach and follow-ups, and keep the pipeline moving."},{id:"support",name:"Support Expert",title:"Support Expert",department:"Support",icon:"",role:"worker",responsibility:"Draft customer replies, summarise recurring issues and escalate urgent cases."},{id:"finance",name:"Finance Expert",title:"Finance Expert",department:"Finance",icon:"",role:"worker",responsibility:"Track income and expenses, flag unusual spend and prepare simple summaries."},{id:"operations",name:"Operations Expert",title:"Operations Expert",department:"Operations",icon:"",role:"worker",responsibility:"Keep recurring processes on schedule and document standard operating procedures."},{id:"content",name:"Content Expert",title:"Content Expert",department:"Content",icon:"",role:"worker",responsibility:"Research, outline and draft articles, scripts and social posts."},{id:"research",name:"Research Expert",title:"Research Expert",department:"Research",icon:"",role:"worker",responsibility:"Gather sources, compare options and produce evidence-backed briefs."}];function Ee(e){try{const t=e();return t===void 0?null:t}catch{return null}}function J(e){return Array.isArray(e)?e.filter(t=>t&&typeof t=="object"):e&&typeof e=="object"?Object.values(e).filter(t=>t&&typeof t=="object"):[]}function d(e){return e==null?"":String(e)}function P(e){if(typeof e=="number"&&Number.isFinite(e))return e;if(e instanceof Date)return e.getTime();if(typeof e=="string"&&e){const t=Date.parse(e);return Number.isFinite(t)?t:0}return 0}function z(e){return P(e.createdAtMs)||P(e.atMs)||P(e.updatedAtMs)||P(e.decidedAtMs)||P(e.createdAt)||P(e.at)||0}function sa(){const e=Ee(()=>X.createNetworkOpsState?.()),t=e&&typeof e=="object"?{...e}:{};return Ls(t)}function Ls(e){const t={...e};for(const s of["businesses","experts","schedules","decisions","records","kpis","updates","workflows","triggers","audit"])t[s]=J(t[s]);return t.settings=t.settings&&typeof t.settings=="object"?{...t.settings}:{},t.settings.killSwitch===void 0&&(t.settings.killSwitch=!1),["off","manual","autopilot"].includes(d(t.settings.autonomy))||(t.settings.autonomy="manual"),t.businesses.length===0&&(t.businesses=[{id:"main",name:"Main Business",logo:"",createdAtMs:Date.now()}]),t}function I(){if(ze)return ze;let e=null;try{const t=localStorage.getItem(en);t&&(e=JSON.parse(t))}catch{e=null}if(e&&typeof e=="object"){const t=Ee(()=>X.normalizeNetworkOpsState?.(e));ze=Ls(t&&typeof t=="object"?{...e,...t}:e)}else ze=sa();return ze}function R(e,t=!0){const s=I();if(e){const n={id:G(),atMs:Date.now(),actor:"you",action:e,detail:""},a=J(s.audit).length,o=Ee(()=>X.addAudit?.(s,"you",e,"",Date.now()));o&&typeof o=="object"&&Array.isArray(o.audit)?ze=Ls({...s,...o}):J(I().audit).length<=a&&(I().audit=[...J(I().audit),n].slice(-1e3))}try{localStorage.setItem(en,JSON.stringify(I()))}catch{b("Could not save operations data on this device.",5e3)}t&&w==="network"&&$t()}function Zt(e){const t=I();return d(t.businesses.find(s=>d(s.id)===e)?.name)||"Main Business"}function st(){const e=I();return Z||d(e.businesses[0]?.id)||"main"}function Gt(e){if(!Z||e.shared===!0)return!0;if(Array.isArray(e.businessIds)){const s=e.businessIds.map(n=>d(n)).filter(Boolean);return s.length===0||s.includes(Z)}const t=d(e.businessId);return!t||t===Z}function wi(e){if(e.shared===!0)return"All businesses";const t=Array.isArray(e.businessIds)?e.businessIds.map(s=>d(s)).filter(Boolean):[];return t.length?t.map(Zt).join(", "):"Main Business"}function tn(){const e=Date.now(),t=Ee(()=>X.dateRangePreset?.(kt,e)??X.dateRangePreset?.(kt));if(t&&typeof t=="object"){const n=P(t.fromMs)||P(t.startMs)||P(t.from)||P(t.start)||P(t.sinceMs),a=P(t.toMs)||P(t.endMs)||P(t.to)||P(t.end)||P(t.untilMs)||e;if(n>0&&a>=n)return{fromMs:n,toMs:a}}const s=1440*60*1e3;switch(kt){case"today":{const n=new Date;return n.setHours(0,0,0,0),{fromMs:n.getTime(),toMs:e}}case"7d":return{fromMs:e-7*s,toMs:e};case"30d":return{fromMs:e-30*s,toMs:e};case"90d":return{fromMs:e-90*s,toMs:e};default:return{fromMs:0,toMs:e}}}function na(e){const t=z(e);if(!t)return!0;const{fromMs:s,toMs:n}=tn();return t>=s&&t<=n}function Q(e,t=!0){return J(I()[e]).filter(s=>Gt(s)&&(!t||na(s)))}function Oe(e){return e.paused===!0||d(e.status)==="paused"}function Bs(){const e=I(),t=J(e.experts),s=Ee(()=>X.filterExperts?.(e,{businessId:Z||void 0,query:wt||void 0,search:wt||void 0})??X.filterExperts?.(t,{businessId:Z||void 0,query:wt||void 0}));if(Array.isArray(s)&&s.length<=t.length){const n=new Set(t.map(o=>d(o.id)));return J(s).filter(o=>n.has(d(o.id))).filter(o=>Gt(o)&&kn(o))}return t.filter(n=>Gt(n)&&kn(n))}function kn(e){const t=wt.trim().toLowerCase();return t?[e.name,e.role,e.responsibility,e.title,e.department].map(s=>d(s).toLowerCase()).some(s=>s.includes(t)):!0}function Vt(e){const t=I(),{fromMs:s,toMs:n}=tn(),a=Ee(()=>X.completionForExpert?.(t,d(e.id),T?[T]:null,s,n));if(a&&typeof a=="object"&&a.percent!==null&&a.percent!==void 0){const r=Number(a.percent);if(Number.isFinite(r))return Math.max(0,Math.min(100,Math.round(r)))}const o=J(t.records).filter(r=>d(r.expertId)===d(e.id)&&na(r));if(!o.length)return 0;const i=o.filter(r=>d(r.status)==="done").length;return Math.round(i/o.length*100)}function ct(){const e=I(),t=Ee(()=>X.opsHealth?.(e,B?.accounts||[]));if(t&&typeof t=="object"&&d(t.label))return{score:null,label:d(t.label),reasons:Array.isArray(t.reasons)?t.reasons.map(n=>d(n)).filter(Boolean):[]};const s=Q("decisions").filter(n=>d(n.status)==="pending").length;return e.settings.killSwitch?{score:null,label:"Paused by kill switch",reasons:["Kill switch is on."]}:s?{score:null,label:"Needs attention",reasons:[`${s} decision(s) waiting.`]}:{score:null,label:"Healthy",reasons:[]}}function es(){const e={total:0,pending:0,running:0,done:0,failed:0,blocked:0};for(const t of Y)for(const s of Object.keys(e))e[s]+=t.taskCounts[s]||0;return e.total||(e.total=e.pending+e.running+e.done+e.failed+e.blocked),e}function sn(){const e=I(),t=Date.now(),s=Ee(()=>X.dueSchedules?.(e,t)??X.dueSchedules?.(e));if(Array.isArray(s)){const n=new Set(J(s).map(a=>d(a.id)));return J(e.schedules).filter(a=>n.has(d(a.id))&&Gt(a))}return J(e.schedules).filter(n=>Gt(n)&&n.enabled!==!1&&P(n.nextRunMs)>0&&P(n.nextRunMs)<=t)}function Ts(e){const t=Date.now();if(typeof X.computeNextRun=="function"){const n=Ee(()=>X.computeNextRun({cadence:d(e.cadence||"weekly"),time:d(e.time||"09:00"),weekday:typeof e.weekday=="number"?e.weekday:null,timezone:d(e.timezone),nextRunMs:typeof e.nextRunMs=="number"?e.nextRunMs:null},t));return P(n)}const s=1440*60*1e3;return t+(d(e.cadence)==="daily"?s:7*s)}function qt(e){const t=J(e==="expert"?X.EXPERT_TEMPLATES:X.WORKFLOW_TEMPLATES);return t.length?t:e==="expert"?ta:[]}function Cs(e){return d(e.name||e.title||e.role||"Template")}function A(e,t=""){const s=window.prompt(e,t);return s===null?null:s.trim()}function wn(e,t,s="text/plain"){try{const n=new Blob([t],{type:`${s};charset=utf-8`}),a=URL.createObjectURL(n),o=document.createElement("a");o.href=a,o.download=e,document.body.appendChild(o),o.click(),o.remove(),window.setTimeout(()=>URL.revokeObjectURL(a),4e3)}catch{b("Download is not available here; use Copy instead.",5e3)}}async function $n(e,t){try{await navigator.clipboard.writeText(e),b(`${t} copied.`,4e3)}catch{b("Copy failed on this device; use Download instead.",5e3)}}function U(e,t,s=""){return`<div class="ops-stat"><div class="ops-stat-value">${l(t)}</div>
    <div class="ops-stat-label">${l(e)}</div>
    ${s?`<div class="ops-muted">${l(s)}</div>`:""}</div>`}function Ft(e){const t=Math.max(0,Math.min(100,Math.round(e)));return`<div class="ops-bar" role="progressbar" aria-valuenow="${t}" aria-valuemin="0" aria-valuemax="100">
    <div class="ops-bar-fill" style="width:${t}%"></div></div>`}function aa(){const e=I(),t=e.settings.killSwitch===!0;return`
    <div class="ops-nav" role="tablist" aria-label="Muse Network operations">
      ${ea.map(s=>`<button type="button" role="tab" aria-selected="${Qe===s.id}"
          class="ops-chip ${Qe===s.id?"active":""}" data-ops-tab="${s.id}">${l(s.label)}</button>`).join("")}
    </div>
    ${Qe!=="projects"?`<div class="ops-filters">
            <select id="ops-business-filter" class="network-select ops-filter-select" aria-label="Business filter">
              <option value="" ${Z===""?"selected":""}>All businesses</option>
              ${e.businesses.map(s=>`<option value="${l(d(s.id))}" ${Z===d(s.id)?"selected":""}>${l(d(s.name||"Business"))}</option>`).join("")}
            </select>
            <select id="ops-date-preset" class="network-select ops-filter-select" aria-label="Date range">
              ${[["all","All time"],["today","Today"],["7d","Last 7 days"],["30d","Last 30 days"],["90d","Last 90 days"]].map(([s,n])=>`<option value="${s}" ${kt===s?"selected":""}>${n}</option>`).join("")}
            </select>
            <button type="button" class="btn sm" id="btn-ops-add-business">+ Business</button>
          </div>
          ${t?'<div class="ops-kill-banner">Kill switch is ON — new instructions are blocked until you turn it off in Settings.</div>':""}`:""}`}function $i(){return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Muse Network</div>
            <div class="header-sub">Operations — ${l(ea.find(e=>e.id===Qe)?.label||"")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="btn sm primary" id="btn-network-new">+ New Project</button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${aa()}
      ${Ei()}
    </main>
    ${de()}
    ${ue()}
    ${nn()}
    ${an()}
  `}function Ei(){switch(Qe){case"team":return Ii();case"tasks":return Li();case"decisions":return Mi();case"schedules":return Ai();case"chief":return Bi();case"reports":return Ri();case"updates":return Ni();case"activity":return ji();case"status":return Pi();case"settings":return Di();default:return Si()}}function Si(){const e=I(),t=ct(),s=es(),n=Bs(),a=Q("decisions").filter(r=>d(r.status)==="pending"),o=sn(),i=[...Q("audit")].sort((r,f)=>z(f)-z(r)).slice(0,6);return`
    <div class="ops-grid">
      ${U("Health",t.label,d(e.settings.autonomy||"manual")+" autonomy")}
      ${U("Experts active",`${n.filter(r=>!Oe(r)).length}/${n.length}`)}
      ${U("Tasks done",s.total?`${s.done}/${s.total}`:"0",s.running?`${s.running} running`:"")}
      ${U("Decisions pending",String(a.length))}
      ${U("Schedules due",String(o.length))}
      ${U("Projects",String(Y.length),Y.some(r=>r.status==="running")?"one running":"")}
    </div>
    <div class="card network-section">
      <h2>Command</h2>
      <p>Give an instruction to the Chief of Staff, clear pending decisions, or run due schedules. Operations data is saved on this device; instructions create a real Muse Network project on your computer when it is reachable.</p>
      ${ct().reasons.length?`<p>${ct().reasons.slice(0,4).map(r=>l(r)).join("<br>")}</p>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="chief">Chief of Staff</button>
        <button class="btn sm" data-ops-goto="team">Give Instruction</button>
        <button class="btn sm" data-ops-goto="decisions">Decisions (${a.length})</button>
        <button class="btn sm" data-ops-goto="schedules">Schedules (${o.length} due)</button>
        <button class="btn sm ${e.settings.killSwitch?"primary":"danger"}" id="btn-ops-kill-toggle">
          ${e.settings.killSwitch?"Turn kill switch off":"Kill switch"}
        </button>
      </div>
    </div>
    ${a.length?`<div class="card network-section"><h2>Needs your decision</h2>
            ${a.slice(0,5).map(r=>ia(r)).join("")}</div>`:""}
    ${o.length?`<div class="card network-section"><h2>Due schedules</h2>
            ${o.map(r=>oa(r)).join("")}</div>`:""}
    <div class="card network-section">
      <h2>Recent activity</h2>
      ${i.length?i.map(r=>la(r)).join(""):'<p style="margin-bottom:0">No operations activity yet.</p>'}
    </div>`}function xi(e){const t=Oe(e),s=Vt(e),n=B?.accounts.find(a=>a.id===d(e.accountId));return`
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.name||e.title||"Unnamed expert"))}</div>
        <span class="badge ${t?"warn":"ok"}">${t?"Paused":"Active"}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(d(e.title||e.role||"Expert"))}</span>
        ${e.department?`<span>${l(d(e.department))}</span>`:""}
        <span>${l(wi(e))}</span>
        <span>${n?`Account: ${l(n.alias)}`:"No account assigned"}</span>
        <span>${s}% complete</span>
      </div>
      ${Ft(s)}
      ${e.responsibility?`<div class="network-task-instructions">${l(d(e.responsibility))}</div>`:""}
      ${t&&e.pauseReason?`<div class="ops-muted">Pause reason: ${l(d(e.pauseReason))}</div>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-instruct="${l(d(e.id))}" ${t?"disabled":""}>Give Instruction</button>
        <button class="btn sm" data-ops-expert-pause="${l(d(e.id))}">${t?"Resume":"Pause"}</button>
        <button class="btn sm" data-ops-expert-edit="${l(d(e.id))}">Edit</button>
        <button class="btn sm danger" data-ops-expert-delete="${l(d(e.id))}">Delete</button>
      </div>
    </article>`}function Ii(){const e=Bs(),t=qt("expert");return`
    <div class="card network-section">
      <h2>Team — Experts</h2>
      <p>Add experts from templates or create your own, pause them, and give instructions that become Muse Network projects.</p>
      <input id="ops-expert-search" class="ops-input" type="search" placeholder="Search experts"
        value="${l(wt)}" aria-label="Search experts" />
      <div class="ops-actions" style="margin-top:10px">
        <button class="btn sm primary" id="btn-ops-expert-new">+ Custom Expert</button>
      </div>
      <div class="network-editor-label" style="margin-top:12px">Expert templates</div>
      <div class="ops-actions">
        ${t.map((s,n)=>`<button class="btn sm" data-ops-expert-template="${n}">+ ${l(d(s.title||Cs(s)))}</button>`).join("")}
      </div>
    </div>
    ${e.length?`<div class="network-task-list" style="margin-top:12px">${e.map(xi).join("")}</div>`:'<div class="empty-state" style="margin-top:12px">No experts match this business filter or search. Add one from a template above.</div>'}`}function ia(e){const t=d(e.status||"pending");return`
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.title||"Untitled decision"))}</div>
        <span class="badge ${t==="approved"?"ok":t==="rejected"?"err":"warn"}">${l(t)}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(Zt(d(e.businessId)))}</span>
        ${z(e)?`<span>${l(tt(z(e)))}</span>`:""}
      </div>
      ${e.detail?`<div class="network-task-instructions">${l(d(e.detail))}</div>`:""}
      ${e.recommendation?`<div class="ops-muted">Recommended: ${l(d(e.recommendation))}</div>`:""}
      ${e.exactPreview?`<div class="network-result">${l(d(e.exactPreview))}</div>`:""}
      <div class="ops-actions">
        ${t==="pending"?`
          <button class="btn sm primary" data-ops-decision-approve="${l(d(e.id))}">Approve</button>
          <button class="btn sm danger" data-ops-decision-reject="${l(d(e.id))}">Reject</button>`:""}
        <button class="btn sm" data-ops-decision-delete="${l(d(e.id))}">Delete</button>
      </div>
    </article>`}function Mi(){const e=[...Q("decisions")].sort((s,n)=>z(n)-z(s));return`
    <div class="card network-section">
      <h2>Decisions</h2>
      <p>${e.filter(s=>d(s.status)==="pending").length} pending · ${e.filter(s=>d(s.status)==="approved").length} approved ·
        ${e.filter(s=>d(s.status)==="rejected").length} rejected in this view.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-decision-new">+ New Decision</button></div>
    </div>
    ${e.length?e.map(ia).join(""):'<div class="empty-state" style="margin-top:12px">No decisions in this business / date view.</div>'}`}function oa(e){const t=e.enabled!==!1,s=P(e.nextRunMs),n=t&&s>0&&s<=Date.now(),a=I().experts.find(o=>d(o.id)===d(e.expertId));return`
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.title||e.name||"Untitled schedule"))}</div>
        <span class="badge ${n?"warn":t?"ok":""}">${n?"Due":t?"Active":"Paused"}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(d(e.cadence||"weekly"))}${e.time?` at ${l(d(e.time))}`:""}</span>
        <span>${l(Zt(d(e.businessId)))}</span>
        ${a?`<span>${l(d(a.name))}</span>`:""}
        <span>Next: ${s?l(tt(s)):"not set"}</span>
      </div>
      ${e.instructions?`<div class="network-task-instructions">${l(d(e.instructions))}</div>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-schedule-run="${l(d(e.id))}">Run Now</button>
        <button class="btn sm" data-ops-schedule-toggle="${l(d(e.id))}">${t?"Pause":"Enable"}</button>
        <button class="btn sm" data-ops-schedule-edit="${l(d(e.id))}">Edit</button>
        <button class="btn sm danger" data-ops-schedule-delete="${l(d(e.id))}">Delete</button>
      </div>
    </article>`}function Ai(){const e=[...Q("schedules",!1)].sort((t,s)=>(P(t.nextRunMs)||1/0)-(P(s.nextRunMs)||1/0));return`
    <div class="card network-section">
      <h2>Schedules</h2>
      <p>Recurring operations work. “Run Now” records a run and advances the next run; schedules do not execute by themselves while the app is closed.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-schedule-new">+ New Schedule</button></div>
    </div>
    ${e.length?e.map(oa).join(""):'<div class="empty-state" style="margin-top:12px">No schedules for this business yet.</div>'}`}function Li(){const e=es(),t=[...Q("records")].sort((n,a)=>z(a)-z(n)),s=e.total?Math.round(e.done/e.total*100):0;return`
    <div class="ops-grid">
      ${U("Pending",String(e.pending))}
      ${U("Running",String(e.running))}
      ${U("Done",String(e.done),`${s}% complete`)}
      ${U("Failed",String(e.failed))}
      ${U("Blocked",String(e.blocked))}
      ${U("Records",String(t.length))}
    </div>
    ${Ft(s)}
    <div class="card network-section">
      <h2>Task Board</h2>
      <p>Counts come from your Muse Network projects. Open Projects for the full board, or track standalone operations records here.</p>
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="projects">Open Projects</button>
        <button class="btn sm" id="btn-ops-record-new">+ Add Record</button>
      </div>
      ${Y.length?Y.map(n=>`
        <div class="ops-row">
          <span class="ops-row-main"><strong>${l(n.name||"Untitled project")}</strong>
            <span class="ops-muted"> · ${l(Zn(n.taskCounts))}</span></span>
          ${xt(n.status)}
        </div>`).join(""):'<p style="margin-bottom:0">No projects loaded yet. Open Projects and refresh.</p>'}
    </div>
    <div class="card network-section">
      <h2>Operations Records</h2>
      ${t.length?t.slice(0,40).map(n=>{const a=d(n.status||"open"),o=["done","completed","complete"].includes(a.toLowerCase());return`<div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(n.title||n.name||"Record"))}</strong>
            <span class="ops-muted"> · ${l(a)}${z(n)?` · ${l(tt(z(n)))}`:""}</span></span>
          ${o?"":`<button class="btn sm" data-ops-record-done="${l(d(n.id))}">Done</button>`}
          <button class="btn sm danger" data-ops-record-delete="${l(d(n.id))}">Delete</button>
        </div>`}).join(""):'<p style="margin-bottom:0">No records in this view. Instructions and schedule runs are recorded here.</p>'}
    </div>`}function ra(){return J(I().experts).find(t=>/chief/i.test(`${d(t.title)} ${d(t.name)}`))||null}function Bi(){const e=ra(),t=Q("decisions").filter(i=>d(i.status)==="pending"),s=sn(),n=Q("workflows",!1),a=Q("triggers",!1),o=qt("workflow");return`
    <div class="card network-section">
      <h2>Chief of Staff</h2>
      ${e?`
        <p><strong>${l(d(e.name))}</strong> · ${l(d(e.title||"Chief of Staff"))} ·
          ${Oe(e)?"paused":"active"} · ${Vt(e)}% complete</p>
        ${e.responsibility?`<p>${l(d(e.responsibility))}</p>`:""}
        <div class="ops-actions">
          <button class="btn sm primary" data-ops-instruct="${l(d(e.id))}" ${Oe(e)?"disabled":""}>Give Instruction</button>
          <button class="btn sm" data-ops-expert-pause="${l(d(e.id))}">${Oe(e)?"Resume":"Pause"}</button>
        </div>`:`
        <p>No Chief of Staff yet. Add one to coordinate the team and prepare decision briefs.</p>
        <div class="ops-actions"><button class="btn sm primary" id="btn-ops-chief-add">+ Add Chief of Staff</button></div>`}
      <p style="margin-top:12px">${t.length} decision(s) pending · ${s.length} schedule(s) due ·
        health ${l(ct().label)}.</p>
      <div class="ops-actions">
        <button class="btn sm" data-ops-goto="decisions">Review Decisions</button>
        <button class="btn sm" data-ops-goto="schedules">Review Schedules</button>
        <button class="btn sm" data-ops-goto="reports">Reports</button>
      </div>
    </div>
    <div class="card network-section">
      <h2>Workflows</h2>
      ${o.length?`
        <div class="network-editor-label">Workflow templates</div>
        <div class="ops-actions">${o.map((i,r)=>`<button class="btn sm" data-ops-workflow-template="${r}">+ ${l(Cs(i))}</button>`).join("")}</div>`:"<p>No workflow templates are available in this build.</p>"}
      <div class="ops-actions" style="margin-top:10px">
        <button class="btn sm" id="btn-ops-workflow-new">+ Custom Workflow</button>
      </div>
      ${n.length?n.map(i=>`
        <div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(i.name||i.title||"Workflow"))}</strong>
            <span class="ops-muted"> · ${Array.isArray(i.steps)?i.steps.length:0} step(s)${i.description?` · ${l(d(i.description))}`:""}</span></span>
          <button class="btn sm danger" data-ops-workflow-delete="${l(d(i.id))}">Delete</button>
        </div>`).join(""):'<p style="margin-bottom:0">No workflows saved yet.</p>'}
    </div>
    <div class="card network-section">
      <h2>Triggers</h2>
      <p>Saved trigger rules for operations follow-ups. They are stored on this device and do not fire while the app is closed.</p>
      <div class="ops-actions"><button class="btn sm" id="btn-ops-trigger-new">+ Add Trigger</button></div>
      ${a.length?a.map(i=>`
        <div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(i.name||i.title||"Trigger"))}</strong>
            <span class="ops-muted"> · ${l(d(i.event||""))}${i.action?` → ${l(d(i.action))}`:""} · ${i.enabled===!1?"disabled":"enabled"}</span></span>
          <button class="btn sm danger" data-ops-trigger-delete="${l(d(i.id))}">Delete</button>
        </div>`).join(""):'<p style="margin-bottom:0">No triggers saved yet.</p>'}
    </div>`}function Ti(){const e=I(),t=es(),s=Q("decisions"),n=s.filter(r=>d(r.status)!=="pending"),a=n.length?Math.round(n.filter(r=>d(r.status)==="approved").length/n.length*100):0,o=t.total?Math.round(t.done/t.total*100):0;return["# Muse Network operations report","",`Generated: ${new Date().toLocaleString()}`,`Business: ${Z?Zt(Z):"All businesses"}`,`Date range: ${kt}`,`Health: ${ct().label}`,`Kill switch: ${e.settings.killSwitch?"ON":"off"} · Autonomy: ${d(e.settings.autonomy)}`,"","## Tasks",`${t.done}/${t.total} done (${o}%) · ${t.running} running · ${t.failed} failed · ${t.blocked} blocked`,"","## Experts",...Bs().map(r=>`- ${d(r.name)} (${d(r.role)}) — ${Vt(r)}%${Oe(r)?" [paused]":""}`),"","## Decisions",`${s.filter(r=>d(r.status)==="pending").length} pending · approval ${a}%`,...s.map(r=>`- [${d(r.status)}] ${d(r.title)}`),"","## Schedules",...Q("schedules",!1).map(r=>`- ${d(r.title)} (${d(r.cadence)}), next ${P(r.nextRunMs)?tt(P(r.nextRunMs)):"not set"}${r.enabled===!1?" [paused]":""}`),"","## KPIs",...Q("kpis",!1).map(r=>`- ${d(r.name)}: ${d(r.current)}${r.target!==void 0&&r.target!==""?` / ${d(r.target)}`:""}${r.unit?` ${d(r.unit)}`:""}`)].join(`
`)}function Ci(){const e=I(),{fromMs:t,toMs:s}=tn(),n=Ee(()=>X.exportOpsReport?.(e,t,s,"md"));return typeof n=="string"&&n.trim()?n:Ti()}function Ri(){const e=es(),t=e.total?Math.round(e.done/e.total*100):0,n=Q("decisions").filter(r=>d(r.status)!=="pending"),a=n.length?Math.round(n.filter(r=>d(r.status)==="approved").length/n.length*100):0,o=Q("kpis",!1),i=Bs();return`
    <div class="ops-grid">
      ${U("Task completion",`${t}%`,`${e.done}/${e.total} done`)}
      ${U("Decision approval",`${a}%`,`${n.length} decided`)}
      ${U("Health",ct().label)}
      ${U("Experts",String(i.length),`${i.filter(r=>Oe(r)).length} paused`)}
    </div>
    ${Ft(t)}
    <div class="card network-section">
      <h2>Reports</h2>
      <p>Generate an operations report for the current business and date view, then download or copy it.</p>
      <div class="ops-actions">
        <button class="btn sm primary" id="btn-ops-report-generate">Generate Report</button>
        <button class="btn sm" id="btn-ops-report-download" ${Be?"":"disabled"}>Download</button>
        <button class="btn sm" id="btn-ops-report-copy" ${Be?"":"disabled"}>Copy</button>
      </div>
      ${Be?`<div class="network-result" style="margin-top:12px">${l(Be)}</div>`:""}
    </div>
    <div class="card network-section">
      <h2>KPIs</h2>
      <div class="ops-actions"><button class="btn sm" id="btn-ops-kpi-new">+ Add KPI</button></div>
      ${o.length?o.map(r=>{const f=Number(r.current)||0,c=Number(r.target)||0,h=c>0?Math.round(f/c*100):0;return`<div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(r.name||"KPI"))}</strong>
            <span class="ops-muted"> · ${l(d(r.current))}${c?` / ${l(d(r.target))} (${h}%)`:""}${r.unit?` ${l(d(r.unit))}`:""}</span></span>
          <button class="btn sm danger" data-ops-kpi-delete="${l(d(r.id))}">Delete</button>
        </div>${c?Ft(h):""}`}).join(""):'<p style="margin-bottom:0">No KPIs yet for this business.</p>'}
    </div>
    <div class="card network-section">
      <h2>Expert Completion</h2>
      ${i.length?i.map(r=>`
        <div class="ops-row"><span class="ops-row-main">${l(d(r.name))}</span>
          <span>${Vt(r)}%</span></div>
        ${Ft(Vt(r))}`).join(""):'<p style="margin-bottom:0">No experts in this view.</p>'}
    </div>`}function Ni(){const e=[...Q("updates")].sort((t,s)=>z(s)-z(t));return`
    <div class="card network-section">
      <h2>Updates</h2>
      <p>Business updates and announcements for the team.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-update-new">+ New Update</button></div>
    </div>
    ${e.length?e.map(t=>`
      <article class="network-task-card" style="margin-top:10px">
        <div class="network-task-head">
          <div class="network-task-title">${l(d(t.title||t.name||"Update"))}</div>
          <span class="ops-muted">${z(t)?l(tt(z(t))):""}</span>
        </div>
        ${t.body||t.detail?`<div class="network-task-instructions">${l(d(t.body||t.detail))}</div>`:""}
        <div class="ops-actions">
          <button class="btn sm danger" data-ops-update-delete="${l(d(t.id))}">Delete</button>
        </div>
      </article>`).join(""):'<div class="empty-state" style="margin-top:12px">No updates in this business / date view.</div>'}`}function la(e){return`<div class="network-activity-row">
    <span class="network-activity-time">${z(e)?l(tt(z(e))):""}</span>
    <span>${l(d(e.action||e.message||"Activity"))}${e.detail?` — ${l(d(e.detail))}`:""}${e.actor?` <span class="ops-muted">(${l(d(e.actor))})</span>`:""}</span>
  </div>`}function ji(){const e=[...Q("audit")].sort((t,s)=>z(s)-z(t));return`
    <div class="card network-section">
      <h2>Activity</h2>
      <p>Operations audit trail on this device, newest first.</p>
      <div class="ops-actions"><button class="btn sm danger" id="btn-ops-audit-clear">Clear Activity</button></div>
      <div class="network-activity-list" style="margin-top:12px">
        ${e.length?e.slice(0,100).map(la).join(""):'<p style="margin-bottom:0">No activity in this date view.</p>'}
      </div>
    </div>`}function Pi(){const e=I(),t=B?.accounts||[],s=es();return`
    <div class="ops-grid">
      ${U("Health",ct().label)}
      ${U("Accounts signed in",`${t.filter(n=>n.authState==="authenticated").length}/${t.length}`)}
      ${U("Accounts working",String(t.filter(n=>n.botState==="working").length))}
      ${U("Projects running",String(Y.filter(n=>n.status==="running").length))}
      ${U("Tasks running",String(s.running))}
      ${U("Kill switch",e.settings.killSwitch?"ON":"Off",d(e.settings.autonomy))}
    </div>
    <div class="card network-section">
      <h2>Status</h2>
      <div class="ops-row"><span class="ops-row-main">Computer connection</span>
        <span>${K.connected?K.hostOnline?"Online":"Connected, host offline":"Not connected"}</span></div>
      <div class="ops-row"><span class="ops-row-main">Desktop</span>
        <span>${l(B?.hostName||"-")}${B?.appVersion?` · v${l(B.appVersion)}`:""}</span></div>
      <div class="ops-row"><span class="ops-row-main">Pending decisions</span>
        <span>${Q("decisions").filter(n=>d(n.status)==="pending").length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Due schedules</span><span>${sn().length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Operations storage</span><span>This device (${l(en)})</span></div>
      <div class="ops-actions" style="margin-top:12px">
        <button class="btn sm" data-ops-goto="projects">Projects</button>
        <button class="btn sm" data-ops-goto="settings">Settings</button>
      </div>
    </div>`}function Di(){const e=I(),t=d(e.settings.autonomy||"manual");return`
    <div class="card network-section">
      <h2>Settings</h2>
      <div class="ops-row">
        <span class="ops-row-main"><strong>Kill switch</strong>
          <span class="ops-muted"> · blocks new instructions</span></span>
        <button class="btn sm ${e.settings.killSwitch?"primary":"danger"}" id="btn-ops-kill-toggle">
          ${e.settings.killSwitch?"Turn Off":"Turn On"}</button>
      </div>
      <div class="network-editor-label" style="margin-top:14px">Autonomy</div>
      <div class="ops-actions">
        ${["off","manual","autopilot"].map(s=>`
          <button class="btn sm ${t===s?"primary":""}" data-ops-autonomy="${s}">
            ${l(s.charAt(0).toUpperCase()+s.slice(1))}</button>`).join("")}
      </div>
      <p style="margin-top:10px">Off saves instruction projects without running them. Manual asks before running. Autopilot runs them straight away. Permission approvals in Muse still need your tap.</p>
      <div class="ops-row">
        <span class="ops-row-main"><strong>Notifications</strong></span>
        <button class="btn sm" id="btn-ops-notifications">${e.settings.notifications===!1?"Turn On":"Turn Off"}</button>
      </div>
      <div class="network-editor-label" style="margin-top:14px">Missed schedules</div>
      <div class="ops-actions">
        ${["run","skip"].map(s=>`
          <button class="btn sm ${d(e.settings.missedPolicy||"skip")===s?"primary":""}" data-ops-missed="${s}">
            ${s==="run"?"Run when back":"Skip missed"}</button>`).join("")}
      </div>
    </div>
    <div class="card network-section">
      <h2>Businesses</h2>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-add-business-2">+ Business</button></div>
      ${e.businesses.map(s=>`
        <div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(s.name||"Business"))}</strong></span>
          <button class="btn sm" data-ops-business-rename="${l(d(s.id))}">Rename</button>
          <button class="btn sm danger" data-ops-business-delete="${l(d(s.id))}"
            ${e.businesses.length<=1?"disabled":""}>Delete</button>
        </div>`).join("")}
    </div>
    <div class="card network-section">
      <h2>Backup</h2>
      <p>Export or import all operations data (businesses, experts, schedules, decisions, records, KPIs, updates, workflows, triggers, audit and settings) as JSON.</p>
      <div class="ops-actions">
        <button class="btn sm primary" id="btn-ops-backup-export">Export Backup</button>
        <button class="btn sm" id="btn-ops-backup-copy">Copy Backup</button>
        <button class="btn sm" id="btn-ops-backup-import-file">Import File</button>
        <button class="btn sm" id="btn-ops-backup-import-paste">Import Paste</button>
        <button class="btn sm danger" id="btn-ops-reset">Reset Operations</button>
      </div>
      <input id="ops-backup-file" type="file" accept="application/json,.json" hidden />
    </div>`}function ke(e,t){return J(I()[e]).find(s=>d(s.id)===t)||null}function He(e,t,s){const n=I();n[e]=J(n[e]).filter(a=>d(a.id)!==t),R(s)}function En(){const e=A("Business name");if(!e)return;const t=I(),s={id:G(),name:e,logo:"",createdAtMs:Date.now()};t.businesses=[...t.businesses,s],Z=d(s.id),R(`Business added: ${e}`),b(`Business “${e}” added.`,4e3)}function ca(){return(B?.accounts||[]).filter(e=>e.authState==="authenticated")}function Oi(e){const t=B?.accounts||[];if(!t.length)return e;const s=t.map((i,r)=>`${r+1}. ${i.alias}${i.authState==="authenticated"?"":" (signed out)"}`).join(`
`),n=A(`Assign account (number, 0 = unassign, blank = keep current):
${s}`,"");if(n===null||n==="")return e;const a=Number(n);if(a===0)return"";if(Number.isInteger(a)&&t[a-1])return t[a-1].id;const o=t.find(i=>i.alias.toLowerCase()===n.toLowerCase());return o?o.id:e}function Ks(e){const t=I(),s=ca(),n=new Set(t.experts.map(i=>d(i.accountId))),a=s.find(i=>!n.has(i.id))||s[0]||null,o={id:G(),name:d(e.name||e.title||"Expert"),title:d(e.title||e.name||"Expert"),icon:d(e.icon),accountId:a?.id||"",responsibility:d(e.responsibility||e.description),skillIds:[],department:d(e.department),businessIds:[st()],shared:!1,paused:!1,pauseReason:"",pausedAtMs:null,memory:"",permissions:[],role:["worker","integrator","coordinator"].includes(d(e.role))?d(e.role):"worker",createdAtMs:Date.now()};t.experts=[...t.experts,o],R(`Expert added: ${o.name}`),b(a?`${o.name} added and assigned to ${a.alias}.`:`${o.name} added. Assign an account with Edit.`,5e3)}function _i(){const e=A("Expert name");if(!e)return;const t=A("Expert title / job",e);if(t===null)return;const s=A("Responsibility","");if(s===null)return;const n=A("Department (optional)","");n!==null&&Ks({name:e,title:t||e,responsibility:s,department:n,role:"worker"})}function Ui(e){const t=ke("experts",e);if(!t)return;const s=A("Expert name",d(t.name));if(!s)return;const n=A("Expert title / job",d(t.title||t.name));if(n===null)return;const a=A("Responsibility",d(t.responsibility));if(a===null)return;const o=A("Department",d(t.department));if(o===null)return;const i=Oi(d(t.accountId));if(i===null)return;const r=window.confirm(`Make this expert shared across all businesses?
OK = shared, Cancel = only its current business.`);Object.assign(t,{name:s,title:n||s,responsibility:a,department:o,accountId:i,shared:r,businessIds:r?J(t.businessIds):[st()]}),R(`Expert updated: ${s}`)}function qi(e){const t=ke("experts",e);if(t)if(Oe(t))t.paused=!1,t.pauseReason="",t.pausedAtMs=null,R(`Expert resumed: ${d(t.name)}`);else{const s=A(`Pause ${d(t.name)} — reason (optional)`,"");if(s===null)return;t.paused=!0,t.pauseReason=s,t.pausedAtMs=Date.now(),R(`Expert paused: ${d(t.name)}${s?` (${s})`:""}`)}}async function da(e,t=""){const s=I(),n=ke("experts",e);if(!n)return;if(s.settings.killSwitch){b("Kill switch is ON. Turn it off in Settings before giving instructions.",6e3);return}if(Oe(n)){b(`${d(n.name)} is paused. Resume them first.`,5e3);return}const a=t||A(`Instruction for ${d(n.name)}`);if(!a)return;const o=a.split(`
`)[0].slice(0,80),i=t?o:A("Project name",o);if(!i)return;const r=ca(),f=r.find(u=>u.id===d(n.accountId))||r[0]||null,c=(Array.isArray(n.businessIds)?d(n.businessIds[0]):"")||st(),h={id:G(),taskId:"",projectId:"",title:i,expertId:d(n.id),accountId:f?.id||d(n.accountId),businessId:c,status:"pending",createdAtMs:Date.now(),completedAtMs:null,priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""};if(s.records=[...s.records,h],!y||!f){R(`Instruction queued locally for ${d(n.name)}: ${i}`),b(y?"Saved locally. Sign in an account first, then give the instruction again to run it.":"Saved locally. Connect to your computer to create and run the project.",7e3);return}if(S){R(`Instruction queued locally for ${d(n.name)}: ${i}`),b("Another Network action is in progress; instruction saved locally.",6e3);return}const g=ra(),v=r.find(u=>u.id!==f.id&&g&&u.id===d(g.accountId))||r.find(u=>u.id!==f.id)||null,p=Date.now(),E=G(),C=[{accountId:f.id,alias:f.alias,responsibility:`${d(n.name)} (${d(n.title||"Expert")}): ${d(n.responsibility)}`,role:v?"worker":"coordinator",skillIds:Array.isArray(n.skillIds)?n.skillIds.map(String):[]}],j=[{id:E,title:i,instructions:`You are ${d(n.name)}, ${d(n.title||"expert")} for ${Zt(c)}.
Responsibility: ${d(n.responsibility)}

Instruction:
${a}`,assigneeAccountId:f.id,dependsOn:[],status:"pending",result:"",error:"",skillIds:[]}];v&&(C.push({accountId:v.id,alias:v.alias,responsibility:g&&v.id===d(g.accountId)?"Chief of Staff: integrate the expert's work into the final result.":"Integrator: combine the expert's work into the final result.",role:"integrator",skillIds:[]}),j.push({id:G(),title:`Integrate: ${i}`,instructions:"Review the expert's completed work, fix gaps, and produce the final, ready-to-use result.",assigneeAccountId:v.id,dependsOn:[E],status:"pending",result:"",error:"",skillIds:[]}));const $={id:G(),name:i,goal:a,status:"draft",members:C,tasks:j,finalResult:"",activityLog:[],createdAtMs:p,updatedAtMs:p};S="save",W();try{const u=await y.rpc("relay.networkSave",{project:$},3e4),M=_e(u)||$;h.projectId=M.id,h.taskId=E,Ue(M);const N=d(s.settings.autonomy||"manual");let be=N==="autopilot";if(N==="manual"&&(be=window.confirm(`Project “${M.name}” saved on your computer. Run it now?`)),be){const Se=await y.rpc("relay.networkRun",{projectId:M.id},6e4),pt=_e(Se);pt&&Ue(pt),h.status="running",b(`Instruction sent — “${M.name}” is running on your computer.`,6e3)}else b(`Project “${M.name}” saved. Open it and tap Run when ready.`,6e3);R(`Instruction given to ${d(n.name)}: ${i}`,!1),w="network_project",k(!1),re(),qe(!1)}catch(u){h.status="blocked",R(`Instruction failed to reach computer for ${d(n.name)}: ${i}`,!1),Ce(u,"Could not create the instruction project on your computer."),W()}finally{S==="save"&&(S="")}}function Fi(){const e=A("Decision title");if(!e)return;const t=A("Detail (optional)","");if(t===null)return;const s=A("Recommendation (optional)","");if(s===null)return;const n=I();n.decisions=[...n.decisions,{id:G(),title:e,detail:t,options:[],recommendation:s,expertId:"",businessId:st(),status:"pending",exactPreview:"",createdAtMs:Date.now(),decidedAtMs:null,expiresAtMs:null}],R(`Decision requested: ${e}`)}function Sn(e,t){const s=ke("decisions",e);s&&(s.status=t,s.decidedAtMs=Date.now(),R(`Decision ${t}: ${d(s.title)}`))}function ua(e="weekly"){const t=A("Cadence: daily, weekly, or once",e);if(t===null)return null;const s=t.toLowerCase();return["daily","weekly","once"].includes(s)?s:"weekly"}function Hi(){const e=A("Schedule title");if(!e)return;const t=A("Instructions (optional)","");if(t===null)return;const s=ua();if(!s)return;const n=A("Time of day (HH:MM, 24-hour)","09:00");if(n===null)return;let a=null;if(s==="weekly"){const c=A("Weekday (0=Sunday … 6=Saturday)",String(new Date().getDay()));if(c===null)return;const h=Number(c);a=Number.isInteger(h)&&h>=0&&h<=6?h:new Date().getDay()}const o=A("Expert name (optional, blank = none)","");if(o===null)return;const i=I(),r=i.experts.find(c=>d(c.name).toLowerCase()===o.toLowerCase()),f={id:G(),title:e,instructions:t,expertId:r?d(r.id):"",businessId:st(),cadence:s,time:/^\d{1,2}:\d{2}$/.test(n)?n:"09:00",weekday:a,timezone:"",enabled:!0,lastRunMs:null,nextRunMs:null,lastResult:"",missedPolicy:d(i.settings.missedPolicy||"skip")};f.nextRunMs=Ts(f)||null,i.schedules=[...i.schedules,f],R(`Schedule added: ${e} (${s})`)}function Wi(e){const t=ke("schedules",e);if(!t)return;const s=A("Schedule title",d(t.title));if(!s)return;const n=A("Instructions",d(t.instructions));if(n===null)return;const a=ua(d(t.cadence||"weekly"));if(!a)return;const o=A("Time of day (HH:MM, 24-hour)",d(t.time||"09:00"));o!==null&&(Object.assign(t,{title:s,instructions:n,cadence:a,time:/^\d{1,2}:\d{2}$/.test(o)?o:"09:00",weekday:a==="weekly"?typeof t.weekday=="number"?t.weekday:new Date().getDay():null}),t.enabled!==!1&&(t.nextRunMs=Ts(t)||null),R(`Schedule updated: ${s}`))}function Ki(e){const t=ke("schedules",e);t&&(t.enabled=t.enabled===!1,t.enabled&&(t.nextRunMs=Ts(t)||null),R(`Schedule ${t.enabled?"enabled":"paused"}: ${d(t.title)}`))}function zi(e){const t=ke("schedules",e);if(!t)return;const s=I();t.lastRunMs=Date.now();const n=Ts({...t,nextRunMs:null});t.nextRunMs=n>Date.now()?n:null,t.nextRunMs||(t.enabled=!1),s.records=[...s.records,{id:G(),taskId:"",projectId:"",title:d(t.title),expertId:d(t.expertId),accountId:"",businessId:d(t.businessId)||st(),status:"done",createdAtMs:Date.now(),completedAtMs:Date.now(),priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""}],R(`Schedule run recorded: ${d(t.title)}`);const a=d(t.expertId),o=d(t.instructions);a&&o&&window.confirm("Also give these schedule instructions to the assigned expert now?")?da(a,o):b("Schedule run recorded and next run advanced.",4500)}function Gi(){const e=A("Record title");if(!e)return;const t=I();t.records=[...t.records,{id:G(),taskId:"",projectId:"",title:e,expertId:"",accountId:"",businessId:st(),status:"pending",createdAtMs:Date.now(),completedAtMs:null,priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""}],R(`Record added: ${e}`)}function Vi(){const e=A("KPI name");if(!e)return;const t=A("Current value","0");if(t===null)return;const s=A("Target value","100");if(s===null)return;const n=A("Unit (optional, e.g. %, orders)","");if(n===null)return;const a=I();a.kpis=[...a.kpis,{id:G(),name:e,current:Number(t)||0,target:Number(s)||0,unit:n,businessId:st()}],R(`KPI added: ${e}`)}function Yi(){const e=A("Update title");if(!e)return;const t=A("Update body","");if(t===null)return;const s=I();s.updates=[...s.updates,{id:G(),title:e,body:t,atMs:Date.now()}],R(`Update posted: ${e}`)}function xn(e){let t;if(e)t={id:G(),name:Cs(e),description:d(e.description),steps:Array.isArray(e.steps)?e.steps.map(String):[]};else{const n=A("Workflow name");if(!n)return;const a=A("Description (optional)","");if(a===null)return;const o=A("Steps (separate with ; )","");if(o===null)return;t={id:G(),name:n,description:a,steps:o.split(";").map(i=>i.trim()).filter(Boolean)}}const s=I();s.workflows=[...s.workflows,t],R(`Workflow added: ${d(t.name)}`)}function Ji(){const e=A("Trigger name");if(!e)return;const t=A("Event (e.g. task failed, decision pending)","");if(t===null)return;const s=A("Action (e.g. notify Chief of Staff)","");if(s===null)return;const n=I();n.triggers=[...n.triggers,{id:G(),name:e,event:t,action:s,enabled:!0}],R(`Trigger added: ${e}`)}function In(e){let t;try{t=JSON.parse(e)}catch{b("That backup is not valid JSON.",6e3);return}if(!window.confirm("Import this operations backup? It replaces the operations data on this device."))return;const s=Ee(()=>X.normalizeNetworkOpsState?.(t));ze=Ls(s&&typeof s=="object"?s:t),Z="",R("Operations backup imported"),b("Operations backup imported.",5e3)}function Qi(){document.querySelectorAll("[data-ops-tab]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsTab;n&&(Qe=n,k(!1),n==="projects"&&qe(!1))})}),document.querySelectorAll("[data-ops-goto]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsGoto;n&&(Qe=n,k(!1),n==="projects"&&qe(!1))})}),document.getElementById("ops-business-filter")?.addEventListener("change",s=>{Z=s.target.value,$t()}),document.getElementById("ops-date-preset")?.addEventListener("change",s=>{kt=s.target.value,$t()}),document.getElementById("btn-ops-add-business")?.addEventListener("click",En),document.getElementById("btn-ops-add-business-2")?.addEventListener("click",En);const e=document.getElementById("ops-expert-search");e?.addEventListener("input",()=>{wt=e.value,$t();const s=document.getElementById("ops-expert-search");s&&(s.focus(),s.setSelectionRange(s.value.length,s.value.length))}),document.querySelectorAll("[data-ops-expert-template]").forEach(s=>{s.addEventListener("click",()=>{const n=qt("expert")[Number(s.dataset.opsExpertTemplate)];n&&Ks(n)})}),document.getElementById("btn-ops-expert-new")?.addEventListener("click",_i),document.getElementById("btn-ops-chief-add")?.addEventListener("click",()=>{const s=qt("expert").find(n=>/chief/i.test(Cs(n)))||ta[0];Ks(s)}),document.querySelectorAll("[data-ops-instruct]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsInstruct;n&&da(n)})}),document.querySelectorAll("[data-ops-expert-pause]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertPause;n&&qi(n)})}),document.querySelectorAll("[data-ops-expert-edit]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertEdit;n&&Ui(n)})}),document.querySelectorAll("[data-ops-expert-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertDelete,a=n?ke("experts",n):null;n&&a&&window.confirm(`Delete expert “${d(a.name)}”?`)&&He("experts",n,`Expert removed: ${d(a.name)}`)})}),document.getElementById("btn-ops-decision-new")?.addEventListener("click",Fi),document.querySelectorAll("[data-ops-decision-approve]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionApprove;n&&Sn(n,"approved")})}),document.querySelectorAll("[data-ops-decision-reject]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionReject;n&&Sn(n,"rejected")})}),document.querySelectorAll("[data-ops-decision-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionDelete;n&&He("decisions",n,"Decision deleted")})}),document.getElementById("btn-ops-schedule-new")?.addEventListener("click",Hi),document.querySelectorAll("[data-ops-schedule-run]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleRun;n&&zi(n)})}),document.querySelectorAll("[data-ops-schedule-toggle]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleToggle;n&&Ki(n)})}),document.querySelectorAll("[data-ops-schedule-edit]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleEdit;n&&Wi(n)})}),document.querySelectorAll("[data-ops-schedule-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleDelete;n&&He("schedules",n,"Schedule deleted")})}),document.getElementById("btn-ops-record-new")?.addEventListener("click",Gi),document.querySelectorAll("[data-ops-record-done]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsRecordDone?ke("records",s.dataset.opsRecordDone):null;n&&(n.status="done",n.completedAtMs=Date.now(),R(`Record completed: ${d(n.title)}`))})}),document.querySelectorAll("[data-ops-record-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsRecordDelete;n&&He("records",n,"Record deleted")})}),document.querySelectorAll("[data-ops-workflow-template]").forEach(s=>{s.addEventListener("click",()=>{const n=qt("workflow")[Number(s.dataset.opsWorkflowTemplate)];n&&xn(n)})}),document.getElementById("btn-ops-workflow-new")?.addEventListener("click",()=>xn(null)),document.querySelectorAll("[data-ops-workflow-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsWorkflowDelete;n&&He("workflows",n,"Workflow deleted")})}),document.getElementById("btn-ops-trigger-new")?.addEventListener("click",Ji),document.querySelectorAll("[data-ops-trigger-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsTriggerDelete;n&&He("triggers",n,"Trigger deleted")})}),document.getElementById("btn-ops-kpi-new")?.addEventListener("click",Vi),document.querySelectorAll("[data-ops-kpi-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsKpiDelete;n&&He("kpis",n,"KPI deleted")})}),document.getElementById("btn-ops-update-new")?.addEventListener("click",Yi),document.querySelectorAll("[data-ops-update-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsUpdateDelete;n&&He("updates",n,"Update deleted")})}),document.getElementById("btn-ops-report-generate")?.addEventListener("click",()=>{Be=Ci(),R("Operations report generated")}),document.getElementById("btn-ops-report-download")?.addEventListener("click",()=>{Be&&wn("muse-network-ops-report.md",Be,"text/markdown")}),document.getElementById("btn-ops-report-copy")?.addEventListener("click",()=>{Be&&$n(Be,"Report")}),document.getElementById("btn-ops-audit-clear")?.addEventListener("click",()=>{window.confirm("Clear the operations activity trail?")&&(I().audit=[],R("Activity cleared"))}),document.getElementById("btn-ops-kill-toggle")?.addEventListener("click",()=>{const s=I();s.settings.killSwitch=!s.settings.killSwitch,R(s.settings.killSwitch?"Kill switch turned ON":"Kill switch turned off")}),document.querySelectorAll("[data-ops-autonomy]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsAutonomy;n&&(I().settings.autonomy=n,R(`Autonomy set to ${n}`))})}),document.getElementById("btn-ops-notifications")?.addEventListener("click",()=>{const s=I();s.settings.notifications=s.settings.notifications===!1,R(`Notifications ${s.settings.notifications?"on":"off"}`)}),document.querySelectorAll("[data-ops-missed]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsMissed;n&&(I().settings.missedPolicy=n,R(`Missed schedule policy set to ${n}`))})}),document.querySelectorAll("[data-ops-business-rename]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsBusinessRename?ke("businesses",s.dataset.opsBusinessRename):null;if(!n)return;const a=A("Business name",d(n.name));a&&(n.name=a,R(`Business renamed: ${a}`))})}),document.querySelectorAll("[data-ops-business-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsBusinessDelete,a=I(),o=n?ke("businesses",n):null;if(!(!n||!o||a.businesses.length<=1)&&window.confirm(`Delete business “${d(o.name)}”? Experts and records are kept.`)){a.businesses=a.businesses.filter(i=>d(i.id)!==n);for(const i of a.experts)Array.isArray(i.businessIds)&&(i.businessIds=i.businessIds.filter(r=>d(r)!==n));for(const i of["schedules","decisions","records","kpis"])for(const r of J(a[i]))d(r.businessId)===n&&(r.businessId="");Z===n&&(Z=""),R(`Business deleted: ${d(o.name)}`)}})}),document.getElementById("btn-ops-backup-export")?.addEventListener("click",()=>{wn("muse-network-ops-backup.json",JSON.stringify(I(),null,2),"application/json"),R("Operations backup exported")}),document.getElementById("btn-ops-backup-copy")?.addEventListener("click",()=>{$n(JSON.stringify(I(),null,2),"Backup")});const t=document.getElementById("ops-backup-file");document.getElementById("btn-ops-backup-import-file")?.addEventListener("click",()=>{t?.click()}),t?.addEventListener("change",()=>{const s=t.files?.[0];s&&(s.text().then(In).catch(()=>{b("Could not read that backup file.",6e3)}),t.value="")}),document.getElementById("btn-ops-backup-import-paste")?.addEventListener("click",()=>{const s=A("Paste operations backup JSON");s&&In(s)}),document.getElementById("btn-ops-reset")?.addEventListener("click",()=>{window.confirm("Reset all operations data on this device? This cannot be undone.")&&(ze=sa(),Z="",Be="",R("Operations data reset"))})}function Xi(e,t){const s=!!S||q,n=t.dependsOn.map(f=>e.tasks.find(c=>c.id===f)?.title||f).filter(Boolean),a=As(t.skillIds),o=t.status==="failed"||t.status==="blocked",i=t.status!=="running"&&t.status!=="done",r=e.status!=="running"&&!q;return`
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${l(t.title||"Untitled task")}</div>
        ${xt(t.status)}
      </div>
      <div class="network-task-meta">
        <span>👤 ${l(Zs(e,t.assigneeAccountId))}</span>
        ${n.length?`<span>⛓ After: ${l(n.join(", "))}</span>`:""}
        ${a?`<span>✦ ${l(a)}</span>`:""}
      </div>
      ${t.instructions?`<div class="network-task-instructions">${l(t.instructions)}</div>`:""}
      ${t.error?`<details class="network-details" open>
              <summary>Error</summary>
              <div class="network-result error">${ut(t.error)}</div>
            </details>`:""}
      ${t.result?`<details class="network-details" ${t.status==="done"?"":"open"}>
              <summary>Result</summary>
              <div class="network-result">${ut(t.result)}</div>
            </details>`:""}
      <div class="network-task-actions">
        ${o?`<button class="btn sm primary" data-network-retry-task="${l(t.id)}" ${s?"disabled":""}>↻ Retry</button>`:""}
        ${i?`<button class="btn sm" data-network-reassign-task="${l(t.id)}" ${s?"disabled":""}>Reassign</button>`:""}
        <span class="picker-foot-spacer"></span>
        ${r?`<button class="btn sm" data-network-edit-task="${l(t.id)}" ${s?"disabled":""}>Edit</button>`:""}
        ${r?`<button class="btn sm danger" data-network-delete-task="${l(t.id)}" ${s?"disabled":""}>Delete</button>`:""}
      </div>
    </article>
  `}function Zi(){const e=T;if(!e)return`
      <header class="app-header">
        ${oe()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <div class="header-title">Muse Network</div>
              <div class="header-sub">${Ot?"Loading project from your computer…":"Project unavailable"}</div>
            </div>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${Ot?"Loading project…":"This project could not be loaded. Go back and try again."}</div>
      </main>
      ${de()}
      ${ue()}
    `;const t=!!S,s=e.status==="running",n=e.status==="paused",a=!s&&!q,o=!s&&!n&&!q&&e.tasks.length>0&&e.members.length>0,i=e.tasks.filter(f=>f.status==="done").length,r=`
    <div class="network-controls">
      ${q?'<button class="btn sm primary" disabled><span class="pulse-dot"></span> Auto-planning…</button>':s?`<button class="btn sm" id="btn-network-pause" ${t?"disabled":""}>⏸ Pause</button>
               <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:n?`<button class="btn sm primary" id="btn-network-resume" ${t?"disabled":""}>▶ Resume</button>
                 <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:`<button class="btn sm" id="btn-network-plan" ${t||e.members.length===0?"disabled":""} title="Ask the coordinator/integrator to propose tasks from the goal and member responsibilities">✦ Auto-plan</button>
                 <button class="btn sm primary" id="btn-network-run" ${t||!o?"disabled":""} title="${e.tasks.length===0?"Add tasks or Auto-plan first":e.members.length===0?"Add team members first":"Run this project on your computer"}">▶ ${e.status==="done"||e.status==="failed"||e.status==="cancelled"?"Run Again":"Run"}</button>`}
      <button class="btn sm" id="btn-network-edit-project" ${t||!a?"disabled":""} title="${s?"Pause the run before editing the project":"Edit name, goal, and team"}">Edit Project</button>
      <button class="btn sm danger" id="btn-network-delete-project" ${t||s||q?"disabled":""}>Delete</button>
    </div>
    ${q?'<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Auto-planning on your computer…</div><div class="transfer-banner-sub">Proposed tasks will appear below. Review and edit them before you Run.</div></div></div></div>':s?`<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Project is running on your computer (${i}/${e.tasks.length} tasks done).</div><div class="transfer-banner-sub">Keep Muse Manager open there. This board refreshes automatically.</div></div></div></div>`:""}
  `;return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${l(e.name||"Untitled project")}</div>
            <div class="header-sub">${l(Xn(e.status))} · ${e.members.length} members · ${i}/${e.tasks.length} tasks done</div>
          </div>
        </div>
        <div class="header-actions">
          ${xt(e.status)}
          <button class="icon-btn" id="btn-network-refresh-project" aria-label="Refresh project" ${Ot?"disabled":""}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${r}
      <div class="card network-section">
        <h2>Goal</h2>
        <p style="margin-bottom:0">${l(e.goal||"No goal set. Edit the project to add one.")}</p>
      </div>
      <div class="card network-section">
        <h2>Team</h2>
        ${e.members.length===0?'<p style="margin-bottom:0">No members yet. Edit the project and pick signed-in accounts.</p>':`<div class="network-member-list">
                ${e.members.map(f=>{const c=B?.accounts.find(g=>g.id===f.accountId),h=As(f.skillIds);return`
                    <div class="network-member-row">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${c?.avatarUrl?`<img src="${l(c.avatarUrl)}" alt="" />`:l($e(f.alias||c?.alias||"M"))}</div>
                        ${c?`<span class="sw-status-dot ${Ze(c)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${l(f.alias||c?.alias||f.accountId)}</span>
                          <span class="badge ${f.role==="integrator"?"ok":f.role==="coordinator"?"working":""}">${l(f.role)}</span>
                        </div>
                        <div class="network-member-sub">${l(f.responsibility||"No responsibility set")}${h?` · ✦ ${l(h)}`:""}</div>
                      </div>
                    </div>`}).join("")}
              </div>`}
      </div>
      <div class="network-section-head">
        <h2>Task Board</h2>
        <button class="btn sm primary" id="btn-network-add-task" ${t||!a?"disabled":""} title="${s?"Pause the run before adding tasks":"Add a task"}">+ Add Task</button>
      </div>
      ${e.tasks.length===0?'<div class="card"><p style="margin-bottom:0">No tasks yet. Tap <strong>Auto-plan</strong> to have the team propose tasks from the goal, review and edit them here, then Run — or add tasks manually.</p></div>':`<div class="network-task-list">${e.tasks.map(f=>Xi(e,f)).join("")}</div>`}
      ${e.finalResult?`<div class="card network-section">
              <h2>Final Result</h2>
              <div class="network-result">${ut(e.finalResult)}</div>
            </div>`:""}
      <div class="card network-section">
        <h2>Activity</h2>
        ${e.activityLog.length===0?'<p style="margin-bottom:0">No activity yet.</p>':`<div class="network-activity-list">
                ${[...e.activityLog].reverse().slice(0,80).map(f=>`
                  <div class="network-activity-row">
                    <span class="network-activity-time">${l(tt(f.atMs))}</span>
                    <span>${l(f.message)}</span>
                  </div>`).join("")}
              </div>`}
      </div>
    </main>
    ${de()}
    ${ue()}
    ${nn()}
    ${eo()}
    ${to()}
    ${an()}
  `}function nn(){const e=_;if(!e)return"";const t=Ms(),s=new Map(e.members.map(r=>[r.accountId,r])),n=e.members.filter(r=>!t.some(f=>f.id===r.accountId)),a=!Y.some(r=>r.id===e.id)&&T?.id!==e.id,o=S==="save",i=(r,f,c,h,g)=>{const v=s.get(r),p=!!v;return`
      <div class="network-editor-member ${p?"selected":""}">
        <label class="network-editor-member-head">
          <input type="checkbox" class="skill-check" data-network-member-toggle="${l(r)}"
            data-network-member-alias="${l(f)}" ${p?"checked":""} ${h||p?"":"disabled"} />
          <span class="avatar sm">${c?`<img src="${l(c)}" alt="" />`:l($e(f))}</span>
          <span class="sw-meta">
            <span class="sw-name-row"><span class="sw-name">${l(f)}</span>${g?`<span class="badge warn">${l(g)}</span>`:""}</span>
          </span>
        </label>
        ${v?`<div class="network-editor-member-fields">
                <div class="field">
                  <label>Responsibility</label>
                  <input type="text" data-network-member-responsibility="${l(r)}"
                    placeholder="e.g. Research and draft the outline"
                    value="${l(v.responsibility)}" />
                </div>
                <div class="network-editor-inline">
                  <div class="field" style="flex:1">
                    <label>Role</label>
                    <select class="network-select" data-network-member-role="${l(r)}">
                      <option value="worker" ${v.role==="worker"?"selected":""}>Worker</option>
                      <option value="integrator" ${v.role==="integrator"?"selected":""}>Integrator (combines everyone's work)</option>
                      <option value="coordinator" ${v.role==="coordinator"?"selected":""}>Coordinator (plans &amp; assigns)</option>
                    </select>
                  </div>
                  <button class="btn sm" data-network-member-skills="${l(r)}" type="button">
                    ✦ Skills${v.skillIds.length?` (${v.skillIds.length})`:""}
                  </button>
                </div>
                ${v.skillIds.length?`<div class="network-member-sub">✦ ${l(As(v.skillIds))}</div>`:""}
              </div>`:""}
      </div>
    `};return`
    <div class="switcher-backdrop" id="network-editor-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${a?"New Muse Network project":"Edit Muse Network project"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-editor"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${a?"New Muse Network Project":"Edit Project"}</span></div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-project-name">Project name</label>
          <input id="network-project-name" type="text" placeholder="e.g. Launch landing page"
            value="${l(e.name)}" />
        </div>
        <div class="field">
          <label for="network-project-goal">Goal</label>
          <textarea id="network-project-goal" rows="4" placeholder="What should the team deliver together? The coordinator/integrator uses this to plan and combine the work.">${l(e.goal)}</textarea>
        </div>
        <div class="network-editor-label">Team members (signed-in accounts)</div>
        <div class="picker-hint" style="padding:0 0 8px">Pick the accounts on the team, give each a responsibility, and mark one as <strong>Integrator</strong> to combine everyone's work into the final result.</div>
        ${t.length===0&&n.length===0?'<div class="empty-state" style="padding:18px 10px">No accounts yet; add and sign in to accounts on your computer first.</div>':t.map(r=>i(r.id,r.alias,r.avatarUrl,r.authState!=="logged_out",r.authState==="logged_out"?"Signed out":r.authState==="unknown"?"Sign-in unknown":"")).join("")+n.map(r=>i(r.accountId,r.alias||r.accountId,null,!1,"Not in account list")).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-count">${e.members.length} member${e.members.length===1?"":"s"} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-editor" ${o?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-project" ${o?"disabled":""}>${o?"Saving…":a?"Create Project":"Save Project"}</button>
      </div>
    </div>
  `}function eo(){const e=D,t=T;if(!e||!t)return"";const s=!t.tasks.some(r=>r.id===e.id),n=S==="save",a=t.tasks.filter(r=>r.id!==e.id),o=new Map(t.tasks.map(r=>[r.id,r])),i=r=>{const f=new Set,c=[r];for(;c.length>0;){const h=c.pop();if(h===e.id)return!0;if(!f.has(h)){f.add(h);for(const g of o.get(h)?.dependsOn??[])c.push(g)}}return!1};return`
    <div class="switcher-backdrop" id="network-task-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${s?"Add task":"Edit task"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-task"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${s?"Add Task":"Edit Task"}</span>${xt(e.status)}</div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-task-title">Title</label>
          <input id="network-task-title" type="text" placeholder="e.g. Draft the outline" value="${l(e.title)}" />
        </div>
        <div class="field">
          <label for="network-task-instructions">Instructions</label>
          <textarea id="network-task-instructions" rows="5" placeholder="What exactly should the assignee do, and what should they hand back?">${l(e.instructions)}</textarea>
        </div>
        <div class="field">
          <label for="network-task-assignee">Assignee</label>
          <select id="network-task-assignee" class="network-select">
            <option value="" ${e.assigneeAccountId?"":"selected"}>Unassigned</option>
            ${t.members.map(r=>`<option value="${l(r.accountId)}" ${e.assigneeAccountId===r.accountId?"selected":""}>${l(r.alias||r.accountId)} (${l(r.role)})</option>`).join("")}
          </select>
        </div>
        <div class="network-editor-label">Depends on (must finish first)</div>
        ${a.length===0?'<div class="picker-hint" style="padding:0 0 8px">No other tasks yet.</div>':`<div class="network-dep-list">
                ${a.map(r=>{const f=i(r.id)&&!e.dependsOn.includes(r.id);return`
                  <label class="switcher-item skill-item ${f?"disabled":""}">
                    <input type="checkbox" class="skill-check" data-network-task-dep="${l(r.id)}"
                      ${e.dependsOn.includes(r.id)?"checked":""} ${f?"disabled":""} />
                    <span class="sw-meta">
                      <span class="sw-name-row"><span class="sw-name">${l(r.title||"Untitled task")}</span>${xt(r.status)}</span>
                      <span class="skill-sub">${l(Zs(t,r.assigneeAccountId))}${f?" · would create a dependency cycle":""}</span>
                    </span>
                  </label>`}).join("")}
              </div>`}
        <div class="network-editor-inline" style="margin-top:10px">
          <button class="btn sm" id="btn-network-task-skills" type="button">✦ Task Skills${e.skillIds.length?` (${e.skillIds.length})`:""}</button>
          ${e.skillIds.length?`<span class="network-member-sub">✦ ${l(As(e.skillIds))}</span>`:""}
        </div>
        ${e.error?`<div class="network-result error" style="margin-top:10px">${ut(e.error)}</div>`:""}
        ${e.result?`<details class="network-details"><summary>Current result</summary><div class="network-result">${ut(e.result)}</div></details>`:""}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-task" ${n?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-task" ${n?"disabled":""}>${n?"Saving…":s?"Add Task":"Save Task"}</button>
      </div>
    </div>
  `}function to(){const e=T;if(!e||!ye)return"";const t=e.tasks.find(n=>n.id===ye);if(!t)return"";const s=!!S;return`
    <div class="switcher-backdrop" id="network-reassign-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Reassign task">
      <div class="sheet-grabber-wrap" id="btn-close-network-reassign"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>Reassign Task</span></div>
      </div>
      <div class="picker-hint">Choose who should take over “${l(t.title||"this task")}” (currently ${l(Zs(e,t.assigneeAccountId))}).</div>
      <div class="switcher-list">
        ${e.members.length===0?'<div class="empty-state" style="padding:20px 12px">No team members yet. Edit the project to add members first.</div>':e.members.map(n=>{const a=B?.accounts.find(i=>i.id===n.accountId),o=t.assigneeAccountId===n.accountId;return`
                    <button class="switcher-item ${o?"active":""}" data-network-reassign-to="${l(n.accountId)}" ${s||o?"disabled":""}>
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${a?.avatarUrl?`<img src="${l(a.avatarUrl)}" alt="" />`:l($e(n.alias||a?.alias||"M"))}</div>
                        ${a?`<span class="sw-status-dot ${Ze(a)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${l(n.alias||a?.alias||n.accountId)}</span><span class="badge">${l(n.role)}</span>${o?'<span class="badge ok">Current</span>':""}</div>
                        <div class="sw-quota-mini"><span>${l(n.responsibility||"No responsibility set")}</span></div>
                      </div>
                    </button>`}).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-network-reassign">Cancel</button>
      </div>
    </div>
  `}function pa(){if(yt&&O.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=Dn(O,Is);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${O.length===0?"No skills in your library yet. Import a SKILL.md file from a chat's Skills picker or Skills & Plugins on your computer.":"No skills match your search."}</div>`:e.map(t=>{const s=$s(t),n=De.includes(t.id),a=[`/${t.slug}`,t.description].filter(Boolean).join(" · ");return`
        <label class="switcher-item skill-item ${!s&&!n?"disabled":""}">
          <input type="checkbox" class="skill-check" data-network-skill-id="${l(t.id)}"
            ${n?"checked":""} ${s||n?"":"disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${l(t.name)}</span>
              ${t.category?`<span class="badge">${l(t.category)}</span>`:""}
              ${s?"":'<span class="badge warn">Disabled</span>'}
            </span>
            ${a?`<span class="skill-sub">${l(a)}</span>`:""}
          </span>
        </label>
      `}).join("")}function an(){if(!ge)return"";const e=ge.kind==="task"?"this task":(()=>{const t=_?.members.find(s=>s.accountId===ge?.accountId);return t?.alias?`“${t.alias}”`:"this member"})();return`
    <div class="switcher-backdrop network-skill-backdrop" id="network-skill-backdrop"></div>
    <div class="switcher-sheet network-skill-sheet" role="dialog" aria-modal="true" aria-label="Pick skills">
      <div class="sheet-grabber-wrap" id="btn-close-network-skills"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Skills for ${l(e)}</span></div>
      </div>
      <div class="picker-hint">Selected skills are attached for ${l(e)} when their work runs. Disabled skills can be removed but not newly selected; enable them in Skills &amp; Plugins on your computer first.</div>
      <div class="picker-search-wrap">
        <input id="network-skill-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${l(Is)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="network-skill-list">${pa()}</div>
      <div class="picker-foot">
        <span class="picker-count" id="network-skill-count">${De.length} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-skills">Cancel</button>
        <button class="btn sm primary" id="btn-apply-network-skills">Apply Skills</button>
      </div>
    </div>
  `}function so(){const e=B?.groups??[];return`
    <header class="app-header">
      ${oe()}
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
                  <article class="group-card" data-open-group="${l(t.id)}">
                    <div class="acc-top">
                      <div class="avatar" style="background:linear-gradient(135deg,#6366f1,#8b5cf6)">G</div>
                      <div class="acc-meta">
                        <div class="acc-name-row">
                          <span class="acc-name">${l(t.name)}</span>
                          <span class="badge">${t.members.length} members</span>
                        </div>
                        <div class="acc-email">${l(t.lastPreview||`${t.messageCount} messages`)}</div>
                      </div>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                    </div>
                  </article>
                `).join("")}
            </div>`}
    </main>
    ${de()}
    ${ue()}
  `}function no(e){const t=Wt.get(e)||B?.groups.find(a=>a.id===e),s=Vn(t);Kt=s.fp;const n=t?.members??[];return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-groups" aria-label="Back to group list">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${l(t?.name||"Group Chat")}</div>
            <div class="header-sub">${n.length} members · ${l(t?.workflowMode||"parallel")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn" id="btn-refresh-group" aria-label="Refresh group chat">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <div class="chat-messages" id="chat-messages-scroll">${s.html}</div>
    <div class="quick-chips">
      <button class="chip" data-mention="@Muse ">@Muse Auto-Route</button>
      ${n.map(a=>`<button class="chip" data-mention="@${l(a.name)} ">@${l(a.name)}</button>`).join("")}
    </div>
    <div class="composer-bar">
      ${Yn()}
      <div class="composer-pill">
        <button class="composer-inline-btn voice-wave-btn ${Jt==="group-input"?"listening":""}" id="btn-voice-group" type="button" title="Voice to text" aria-label="Voice input">
          ${rn}
        </button>
        <textarea id="group-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message the group; @mention members or @Muse…"></textarea>
        <button id="btn-send-group" class="send-btn" ${Ke?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${de()}
    ${ue()}
  `}function ao(){const e=m?B?.accounts.find(r=>r.id===m):null,t=e?.quotaDetail,s=e?Xt(e):null,n=Xs.get(`${m||""}:settings`),a=n?.tabs??[],o=n?.items??[],i=n?.actions??[];return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l($e(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${Ze(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${l(e?.alias||"Muse")} · Account Settings</span>
              <svg class="header-chevron ${H?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${l(e?.email||"Per-account Muse web settings and quota sync")}</div>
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
              <h2>${l(e.alias)} · Quota & Quick Controls</h2>
              ${e.email?`<div class="kv-row"><span>Linked Email</span><span>${l(e.email)}</span></div>`:""}
              <div class="kv-row"><span>${l(t?.planLabel||"Base Quota")}</span><span>${l(t?.planValue||s?.label||"-")}</span></div>
              ${t?.planSubtext?`<div class="kv-row"><span>Reset Time</span><span>${l(t.planSubtext)}</span></div>`:""}
              ${t?.extraLabel?`<div class="kv-row"><span>${l(t.extraLabel)}</span><span>${l(t.extraValue||`${t.extraUsedPercent??0}%`)}</span></div>`:""}
              <div class="settings-quick-grid">
                <button class="settings-quick-btn" id="btn-set-refresh-quota">⚡ Sync Quota</button>
                <button class="settings-quick-btn" id="btn-set-reload-web">🔄 Reload Page</button>
                <button class="settings-quick-btn" id="btn-set-focus-desktop">🖥️ Show on Computer</button>
                <button class="settings-quick-btn" id="btn-set-go-chat">💬 Back to Chat</button>
              </div>
            </div>`:""}
      <div class="card">
        <h2>${l(e?.alias||"Current Account")} · Muse Web Settings</h2>
        <p>${l(n?.url?n.url.replace(/^https?:\/\//,""):"Syncing this account's Muse web settings from your computer…")}</p>
        ${a.length>0?`<div class="sub-tabs">
                ${a.map(r=>`<button class="sub-tab ${r.active?"active":""}" data-open-settings-href="${l(r.href||"")}" data-open-settings-label="${l(r.label)}">${l(r.label)}</button>`).join("")}
              </div>`:""}
        ${i.length>0?`<div class="action-pills">
                ${i.slice(0,6).map(r=>`<button class="chip" data-open-settings-label="${l(r.label)}">${l(r.label)}</button>`).join("")}
              </div>`:""}
        ${we&&!n?`<div class="skeleton-wrap">
                <div class="skel-bubble" style="width:100%;height:54px"></div>
                <div class="skel-bubble" style="width:100%;height:54px"></div>
              </div>`:o.length>0?`<div class="spaces-list">
                  ${o.slice(0,20).map(r=>`
                    <button class="space-card" data-open-settings-href="${l(r.href||"")}" data-open-settings-label="${l(r.title)}">
                      <div class="space-card-meta">
                        <div class="space-card-title">${l(r.title)}</div>
                        ${r.subtitle?`<div class="space-card-sub">${l(r.subtitle)}</div>`:""}
                      </div>
                      ${r.isToggle?`<span class="badge ${r.checked?"ok":""}">${r.checked?"On":"Off"}</span>`:'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>'}
                    </button>
                  `).join("")}
                </div>`:n?.summaryText?`<div class="summary-pre">${l(n.summaryText)}</div>`:`<p style="margin-bottom:0">Could not read this account's web settings yet; tap ↻ at the top-right to retry or Show on Computer above to view directly.</p>`}
      </div>
    </main>
    ${de()}
    ${ue()}
  `}function io(){const e=y?.config;return`
    <header class="app-header">
      ${oe()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-from-relay" aria-label="Back">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div>
            <div class="header-title">Muse Relay Settings</div>
            <div class="header-sub">${l(K.hostOnline?"Computer online":K.error||"Waiting to connect")}</div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      <div class="card">
        <h2>Mobile Relay Connection Status</h2>
        <div class="kv-row"><span>Connection Method</span><span>${e?.mode==="relay"?"Public E2EE Relay":"LAN / Tailscale Direct"}</span></div>
        <div class="kv-row"><span>Target Address</span><span>${l(e?.mode==="relay"?e.relayUrl:e?.hostUrl||"-")}</span></div>
        <div class="kv-row"><span>Computer Host</span><span>${l(B?.hostName||"-")} (${l(B?.platform||"-")})</span></div>
        <div class="kv-row"><span>Desktop Version</span><span>${B?.appVersion?`v${l(B.appVersion)}`:"-"}</span></div>
        <div class="kv-row"><span>Round-Trip Latency</span><span>${K.latencyMs!=null?`${K.latencyMs} ms`:"-"}</span></div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button id="btn-copy-pair-url" class="btn" style="flex:1">Copy Pairing Link</button>
          <button id="btn-reconnect" class="btn primary" style="flex:1">Reconnect</button>
          <button id="btn-unpair" class="btn danger" style="flex:1">Unpair</button>
        </div>
      </div>
      <div class="card">
        <h2>About Muse Manager</h2>
        <p style="margin-bottom:0">• <strong>iPhone Safari</strong>: Tap Share at the bottom, then Add to Home Screen, for full-screen instant access with pairing remembered.<br/>• <strong>Open source</strong>: <a href="${Wn}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);font-weight:600">github.com/shantoaitools/muse-manager</a></p>
      </div>
    </main>
    ${de()}
    ${ue()}
  `}function on(e){if(w!=="account_chat"||m!==e)return!1;const t=B?.accounts.find(f=>f.id===e),s=document.getElementById("chat-messages-scroll");if(!t||!s)return!1;const n=Gn(t);if(n.fp===fe||Array.from(s.querySelectorAll("audio, video")).some(f=>!f.paused&&!f.ended))return!0;const o=s.scrollHeight-s.scrollTop-s.clientHeight<120;fe=n.fp,s.innerHTML=n.html,ga(),o&&(s.scrollTop=s.scrollHeight);const i=document.getElementById("chat-header-sub");if(i){const f=Xt(t);i.textContent=n.isWorking?"Muse is replying…":`${f.label}${K.latencyMs!=null?` · ${K.latencyMs}ms`:""}`}const r=document.getElementById("approval-banner-slot");return r&&(r.innerHTML=zn(n.needsApproval,n.approvalDetail),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void ys("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void ys("deny"))),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void ha()),fa(s),ma(s),!0}function oo(e){if(w!=="group_chat"||ae!==e)return!1;const t=document.getElementById("chat-messages-scroll");if(!t)return!1;const s=Wt.get(e)||B?.groups.find(o=>o.id===e),n=Vn(s);if(n.fp===Kt)return!0;const a=t.scrollHeight-t.scrollTop-t.clientHeight<120;return Kt=n.fp,t.innerHTML=n.html,a&&(t.scrollTop=t.scrollHeight),!0}let Mn="";function k(e=!1){const t=document.getElementById("app");if(!t)return;const n=document.activeElement?.id||"",a=["chat-input","group-input","pair-url-input","skill-picker-search"],o=new Map;for(const f of a){const c=document.getElementById(f);c&&c.value&&o.set(f,c.value)}let i="";if(y?w==="group_chat"&&ae?i=no(ae):w==="groups"?i=so():w==="network"?i=ki():w==="network_project"?i=Zi():w==="spaces"?(lt(),i=vi()):w==="account_settings"?(lt(),i=ao()):w==="relay_settings"?i=io():(lt(),i=gi(m)):i=mi(),i===Mn){if(e){const f=document.getElementById("chat-messages-scroll");f&&(f.scrollTop=f.scrollHeight)}return}Mn=i,t.innerHTML=i;for(const[f,c]of o){const h=document.getElementById(f);h&&(h.value=c,h instanceof HTMLTextAreaElement&&We(h),f===n&&h.focus())}const r=document.getElementById("chat-messages-scroll");r&&e&&(r.scrollTop=r.scrollHeight),No()}async function ce(e=!0){if(y)try{const t=m,s=await y.rpc("relay.snapshot"),n=JSON.stringify({a:s.accounts.map(i=>[i.id,i.alias,i.authState,i.botState,i.quotaPercent,i.quotaText]),g:s.groups.map(i=>[i.id,i.messageCount])});B=s,lt();const a=!t&&!!m,o=w==="network"||w==="network_project";a&&!o&&!Ut()||!H&&!se&&!ne&&!Ut()&&n!==it&&w!=="account_chat"&&!o?(it=n,k(a)):n!==it&&(it=n,m&&!on(m)&&!H&&!se&&!ne&&!Ut()&&!o&&k(!1)),w==="account_chat"&&m&&(!he.has(m)||m!==t)&&ie(m,!0)}catch(t){e||b(t instanceof Error?t.message:"Refresh failed")}}async function ie(e,t=!0){if(y)try{const s=he.has(e),n=await y.rpc("relay.getChat",{accountId:e});if(he.set(e,n),w==="account_chat"&&m===e){if(!on(e))k(!s);else if(!s){const a=document.getElementById("chat-messages-scroll");a&&(a.scrollTop=a.scrollHeight)}}}catch(s){t||b(s instanceof Error?s.message:"Failed to load conversation")}}async function ds(e,t=!0){if(y)try{const s=Wt.has(e),n=await y.rpc("relay.getGroup",{groupId:e});Wt.set(e,n),w==="group_chat"&&ae===e&&(oo(e)||k(!s))}catch(s){t||b(s instanceof Error?s.message:"Failed to load group chat")}}function ro(){Os&&window.clearInterval(Os);let e=0;Os=window.setInterval(()=>{!y||document.hidden||(e+=1,w==="account_chat"&&m?(ie(m,!0),e%4===0&&ce(!0)):w==="spaces"&&m&&Et!==!1&&!Nt&&!Tt?e%2===0&&Te(m,"refresh",void 0,!0):w==="group_chat"&&ae?ds(ae,!0):w==="network"||w==="network_project"?e%4===0&&ce(!0):ce(!0))},2400)}async function zs(e){Nn(),y?.destroy(),y=new Ra(e,t=>{K=t;const s=document.getElementById("brand-status-text"),n=document.getElementById("btn-open-relay-settings");if(s&&n){const a=t.hostOnline?`${e.mode==="relay"?"E2EE":"LAN"}${t.latencyMs!=null?` · ${t.latencyMs}ms`:""}`:t.error?"Reconnecting":"Connecting";s.textContent=a;const o=n.querySelector(".conn-dot");o&&(o.className=`conn-dot ${St()}`)}else{const a=document.querySelector(".conn-dot");a&&(a.className=`conn-dot ${St()}`)}}),k(!1),await y.connect(),e.mode==="relay"?window.setTimeout(()=>void ce(!0),450):await ce(!1),ro()}function us(e){if(Ne(),m=e,di(e),H=!1,V=!1,se=!1,ne=!1,et(),ln(),rt=!1,Le=[],Ve=null,fs(),w==="spaces"){k(!1),Et!==!1?Te(e,"openSpaces"):Yt(e,!1);return}if(w==="account_settings"){k(!1),Ht(e,"settings",!1,{targetBucket:"settings"});return}w="account_chat",fe="",k(!0),ie(e,!1)}async function Te(e,t,s,n=!1){if(!y||n&&(Nt||Tt))return;At&&(window.clearTimeout(At),At=null);const a=++gt,o=i=>{Nt=i;const r=document.getElementById("mobile-mirror-busy");r&&(r.style.display=i?"block":"none")};Tt=!0,n||o(!0);try{const i=is.get(e),r=t==="openSpaces"||t==="reload"?18e3:11e3,f=await y.rpc("relay.mobileMirror",{accountId:e,action:t,rx:s?.rx,ry:s?.ry,deltaY:s?.deltaY,lastHash:t==="refresh"?i?.frameHash:void 0},r);if(Et=!0,n&&a<gt)return;if(f.unchanged&&i){is.set(e,{...i,title:f.title||i.title,url:f.url||i.url});return}const c=!!i?.snapshotDataUrl,h=f.snapshotDataUrl?f:{...f,snapshotDataUrl:i?.snapshotDataUrl,frameHash:f.frameHash||i?.frameHash};if(is.set(e,h),!n&&a===gt&&o(!1),w==="spaces"&&m===e){const g=document.getElementById("mobile-mirror-img"),v=vs(h.snapshotDataUrl);g&&c&&v?(g.style.transition="",g.style.transform="",g.src=v):k(!1)}(t==="tap"||t==="openSpaces"||t==="back")&&(At=window.setTimeout(()=>{At=null,w==="spaces"&&m===e&&!Nt&&!Tt&&Te(e,"refresh",void 0,!0)},950))}catch(i){const r=i instanceof Error?i.message:String(i);/Unknown Relay command|unknown/i.test(r)?(Et=!1,w==="spaces"&&m===e&&(a===gt&&o(!1),k(!1),Yt(e,!1))):!n&&a===gt&&b(r||"Space sync timed out; please retry")}finally{a===gt&&(Tt=!1,n||o(!1))}}async function An(e,t=!0){if(y){Fs=!0,V&&k(!1);try{const s=await y.rpc("relay.listThreads",{accountId:e},18e3);It.set(e,s),Array.isArray(s.spaces)&&s.spaces.length>0&&Es.set(e,{accountId:e,title:"Spaces",url:s.url,spaces:s.spaces,navTabs:s.navTabs,newSpaceLabel:s.newSpaceLabel})}catch(s){t||b(s instanceof Error?s.message:"Failed to sync side chat list")}finally{Fs=!1,(V||w==="account_chat")&&k(!1)}}}async function Yt(e,t=!0){if(y){we=!0,w==="spaces"&&k(!1);try{const s=await y.rpc("relay.listSpaces",{accountId:e},2e4);Es.set(e,s)}catch(s){t||b(s instanceof Error?s.message:"Failed to sync Spaces list")}finally{we=!1,w==="spaces"&&k(!1)}}}async function bt(e,t){if(!y||!m)return;const s=m,n=++Ct;vt+=1,je=!1,we=!0,jt="native",b(t?`Opening "${t}"…`:"Syncing current Space…",1600),F&&k(!1);try{const a=await y.rpc("relay.openSpace",{accountId:s,href:e||void 0,label:t||void 0,wantSnapshot:!1},3e4);if(n!==Ct||m!==s||w!=="spaces")return;F=a,a.messages&&a.messages.length>0&&he.set(s,{accountId:s,title:a.title,url:a.url,isGenerating:!!a.isGenerating,hasPendingApproval:!1,messages:a.messages})}catch(a){n===Ct&&b(a instanceof Error?a.message:"Failed to open Space")}finally{n===Ct&&(we=!1,k(!1))}}async function at(e,t){if(!y||!m||!F||je)return;const s=m,n=++vt,a=F.title,o=F.cropRect||void 0;je=!0,k(!1);try{const i=await y.rpc("relay.interactSpace",{accountId:s,action:e,title:a,cropRect:o,rx:t?.rx,ry:t?.ry,deltaY:t?.deltaY,actId:t?.actId,label:t?.label,wantSnapshot:t?.wantSnapshot??(jt==="snapshot"||e==="snapshot")},26e3);if(n!==vt||m!==s||w!=="spaces")return;F=i,i.messages&&i.messages.length>0&&he.set(s,{accountId:s,title:i.title,url:i.url,isGenerating:!!i.isGenerating,hasPendingApproval:!1,messages:i.messages})}catch(i){n===vt&&b(i instanceof Error?i.message:"Failed to sync web action")}finally{n===vt&&(je=!1,k(!1))}}async function _s(e,t){if(!y||!m)return;const s=m;V=!1,w="account_chat",b(`Switching to "${t||"Conversation"}"…`,1400),k(!1);try{const n=await y.rpc("relay.selectThread",{accountId:s,href:e||void 0,label:t||void 0},22e3);he.set(s,n),fe="",m===s&&w==="account_chat"&&k(!0)}catch(n){b(n instanceof Error?n.message:"Failed to switch side chat")}}async function Ht(e,t,s=!0,n){if(y){we=!0,(w==="spaces"||w==="account_settings")&&k(!1);try{const a=await y.rpc("relay.navigateSection",{accountId:e,section:t,url:n?.url,clickLabel:n?.clickLabel},22e3),o=n?.targetBucket??(t==="settings"||w==="account_settings"?"settings":"spaces");Xs.set(`${e}:${o}`,a)}catch(a){s||b(a instanceof Error?a.message:"Failed to load page")}finally{we=!1,k(!1)}}}function Ae(e){if(Ne(),H=!1,V=!1,se=!1,ne=!1,rt=!1,Ve=null,e!=="network_project"&&(et(),ln()),e==="network"){w="network",k(!1),qe(!0),ce(!0);return}if(e==="groups"){w="groups",ae=null,k(!1),ce(!0);return}if(e==="spaces"){lt(),fs(),w="spaces",k(!1),m&&(Et!==!1?Te(m,"openSpaces"):Yt(m,!1));return}if(e==="account_settings"){lt(),w="account_settings",k(!1),m&&Ht(m,"settings",!1,{targetBucket:"settings"});return}if(e==="relay_settings"){w="relay_settings",k(!1);return}if(lt(),w="account_chat",fe="",k(!0),m){const t=m;y?.rpc("relay.navigateSection",{accountId:t,section:"chat"}).catch(()=>{}),ie(t,!0)}}const rn='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><circle cx="8.2" cy="12" r="0.9" fill="currentColor" stroke="none"/><path d="M11 9.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13.8 7.6a6.2 6.2 0 0 1 0 8.8"/></svg>';let ot=null,Jt=null;function Ne(){if(ot){const e=ot;ot=null;try{e.onresult=null,e.onerror=null,e.onend=null,e.stop()}catch{}}Jt=null,document.querySelectorAll(".voice-wave-btn.listening").forEach(e=>e.classList.remove("listening"))}function Ln(e,t){if(Jt===e){Ne();return}Ne();const s=window.SpeechRecognition||window.webkitSpeechRecognition;if(!s){b("Voice recognition is not supported in this browser — use your keyboard's voice key instead",2600);return}const n=document.getElementById(e);if(!n)return;const a=n.value;try{const o=new s;o.lang=navigator.language||"en-US",o.interimResults=!0,o.continuous=!1,ot=o,Jt=e,t.classList.add("listening"),b("Listening — please speak…",1800),o.onresult=i=>{if(ot!==o)return;let r="";for(let c=0;c<i.results.length;c++)r+=i.results[c][0]?.transcript||"";const f=document.getElementById(e);f&&r&&(f.value=a?`${a}${a.endsWith(" ")?"":" "}${r}`:r,f.style.height="auto",f.style.height=`${Math.min(f.scrollHeight,118)}px`)},o.onerror=i=>{ot===o&&(Ne(),i?.error&&i.error!=="aborted"&&i.error!=="no-speech"&&b("Voice recognition was denied or failed — check microphone permission",2400))},o.onend=()=>{ot===o&&Ne()},o.start()}catch{Ne(),b("Could not start voice input — check browser microphone permission",2400)}}function ma(e){e.querySelectorAll("[data-relay-option]").forEach(t=>{t.dataset.optBound!=="1"&&(t.dataset.optBound="1",t.addEventListener("click",()=>{const s=(t.dataset.relayOption||"").trim();if(!s||!m||!y)return;const n=Array.from((t.closest(".msg-options")||t.parentElement||document).querySelectorAll("[data-relay-option]"));n.forEach(o=>{o.disabled=!0}),t.classList.add("picked");const a=m;(async()=>{try{await y.rpc("relay.clickOption",{accountId:a,label:s}),b(`Selected: ${s}`),window.setTimeout(()=>m===a&&void ie(a,!0),850)}catch(o){n.forEach(i=>{i.disabled=!1}),t.classList.remove("picked"),b(o instanceof Error?o.message:"Option click failed",2400)}})()}))}),e.querySelectorAll("[data-relay-open-space-title]").forEach(t=>{t.dataset.spBound!=="1"&&(t.dataset.spBound="1",t.addEventListener("click",()=>{const s=(t.dataset.relayOpenSpaceHref||"").trim(),n=(t.dataset.relayOpenSpaceTitle||"Space").trim();m&&(w="spaces",k(),bt(s,n))}))})}function fa(e){e.querySelectorAll(".msg-img").forEach(t=>{t.addEventListener("click",()=>{const s=Ws(t.getAttribute("src"));s&&(Ve=s,k(!1))})})}async function ys(e="allow"){if(!(!m||!y))try{const t=await y.rpc("relay.approvePending",{accountId:m,decision:e});b(e==="deny"?t?.denied?"Approval denied":"Deny command sent":t?.approved?"Approval allowed":"Allow command sent"),window.setTimeout(()=>m&&void ie(m,!0),900)}catch(t){b(t instanceof Error?t.message:"Approval action failed")}}async function ha(){if(!m||!y)return;const e=m;try{await y.rpc("relay.stopGeneration",{accountId:e}),b("Stop command sent"),window.setTimeout(()=>m===e&&void ie(e,!0),600)}catch(t){b(t instanceof Error?t.message:"Failed to stop")}}async function lo(){if(!m||!y)return;const e=m,t=document.getElementById("btn-load-earlier");t&&(t.disabled=!0,t.textContent="Loading earlier history…");try{const s=await y.rpc("relay.loadEarlierChat",{accountId:e},2e4);he.set(e,s),w==="account_chat"&&m===e&&(fe="",on(e))}catch(s){b(s instanceof Error?s.message:"Failed to load earlier history"),t&&(t.disabled=!1,t.textContent="↑ Load Earlier History")}}function ga(){document.getElementById("btn-load-earlier")?.addEventListener("click",()=>void lo()),document.getElementById("btn-sync-history-empty")?.addEventListener("click",()=>{m&&(b("Syncing this account's history…",1600),fe="",ie(m,!1))})}function Ge(){const e=document.getElementById("transfer-banner-slot");e&&(e.innerHTML=Jn(),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{ee&&(Ss=ee.transferId),Ge()}));const t=document.getElementById("btn-transfer-chat");if(t){const s=ee?.status==="running"&&Ye!==null;t.disabled=s,t.textContent=s?"⇄ Transferring…":"⇄ Transfer"}}function Rs(){Ye!==null&&(window.clearInterval(Ye),Ye=null),os=!1,rs=0}function ba(e){const t=ee;if(ee=e,e.status==="running"){Ua(t,e)&&b(e.message,4500),Ge();return}if(!Oa(e.status)){Ge();return}if(Rs(),e.status==="succeeded"){b(e.message||`Chat transferred${e.targetAlias?` to “${e.targetAlias}”`:""} — the export was imported into a new chat there.`,6500),Ge();const n=e.targetAccountId;n&&B?.accounts.some(a=>a.id===n)?(he.delete(n),It.delete(n),Pt.delete(n),se=!1,w="account_chat",us(n),ce(!0)):(k(!1),ce(!0));return}const s=e.message||"Transfer failed on your computer. Nothing was switched.";b(e.exportPath&&!s.includes(e.exportPath)?`${s} Saved export file: ${e.exportPath}`:s,9e3),Ge(),document.getElementById("transfer-banner-slot")||k(!1)}function va(){Rs(),Kn=Date.now(),Ye=window.setInterval(()=>{co()},Pa),Ge()}async function co(){if(!(!y||os)){if(qa(Kn,Date.now())){Rs(),Ge(),b("Transfer is taking longer than expected; it may still be running on your computer. Tap Transfer to check its status.",8e3);return}os=!0;try{const e=await y.rpc("relay.transferStatus",{},15e3);rs=0,ba(Ys(e))}catch{rs+=1,rs===3&&b("Lost contact with your computer while checking Transfer; it keeps running there and this page will keep checking.",6e3)}finally{os=!1}}}async function ya(){if(!y)return!1;try{const e=await y.rpc("relay.transferStatus",{},15e3),t=Ys(e);return t.status!=="running"?!1:(ee=t,se=!1,k(!1),b(t.message||"A chat transfer is already in progress on your computer.",5e3),va(),!0)}catch(e){const t=e instanceof Error?e.message:"";return/unknown relay command/i.test(t)?(b("Update Muse Manager on your computer to use Transfer and Skills from mobile.",6e3),!0):!1}}async function uo(){if(!y||!m)return;if(ee?.status==="running"&&Ye!==null){b(ee.message||"A chat transfer is already in progress.",4500);return}if(await ya())return;if(Pn(B?.accounts??[],m).length===0){b("No other signed-in account is available for Transfer. Sign in to another account on your computer first.",5500);return}H=!1,V=!1,ne=!1,se=!0,k(!1)}async function po(e){if(!y||!m)return;const t=m,s=B?.accounts.find(n=>n.id===e)?.alias||"the target account";se=!1,k(!1),b(`Transferring this chat to “${s}”: exporting this chat first, then importing it into a new chat there. This can take a while.`,5500);try{const n=await y.rpc("relay.transferChat",{sourceAccountId:t,targetAccountId:e},25e3),a=Ys(n);ee=a,Ss="",k(!1),a.status==="running"?(a.message&&b(a.message,4500),va()):ba(a)}catch(n){const a=n instanceof Error?n.message:"Transfer failed to start.";if(/already in progress/i.test(a)&&await ya())return;b(a,8e3),k(!1)}}function Qt(){const e=document.getElementById("skill-picker-list");e&&(e.innerHTML=Qn());const t=Xe(O,te).length,s=document.getElementById("skill-picker-count");s&&(s.textContent=`${t} selected (max ${dt})`);const n=document.getElementById("btn-attach-skills");n&&(n.disabled=t===0||Pe||zt||Je);const a=document.getElementById("btn-import-skill");a&&(a.disabled=Pe,a.textContent=Pe?"Importing…":"Import skill file"),ka()}function ka(){document.querySelectorAll("[data-skill-attach-id]").forEach(e=>{e.addEventListener("change",()=>{const t=O.find(s=>s.id===e.dataset.skillAttachId);t&&(te=ja(Xe(O,te),t),Qt())})})}async function mo(){if(!(!y||!m)){if(Je){b("Skills are already being attached to the chat. Please wait for it to finish.");return}H=!1,V=!1,se=!1,ne=!0,xs="",te=[],zt=!0,k(!1);try{const e=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(e?.skills)?e.skills:[],te=Xe(O,te)}catch(e){const t=e instanceof Error?e.message:"Failed to load skills from your computer.";b(/unknown relay command/i.test(t)?"Update Muse Manager on your computer to use Transfer and Skills from mobile.":t,6500)}finally{zt=!1,ne&&Qt()}}}async function fo(e){if(!y||Pe)return;let t="";try{t=await e.text()}catch{b("That skill file could not be read on this device.",5e3);return}const s=Wa(e.name,t);if(!s.ok){b(s.error,5500);return}Pe=!0,Qt();try{const n=await y.rpc("relay.importSkill",{filename:e.name,content:t},6e4);O=Array.isArray(n?.skills)?n.skills:O;const a=n?.skill;if(a&&a.enabled){const o=Xe(O,te);!o.includes(a.id)&&o.length<dt?te=[...o,a.id]:te=o}else te=Xe(O,te);b(a?.name?`Imported skill “${a.name}” into your library on your computer.`:"Imported the skill file into your library on your computer.",5e3)}catch(n){b(n instanceof Error?n.message:"Skill import failed.",7e3)}finally{Pe=!1,ne&&Qt()}}async function ho(){if(!y||!m||Je)return;const e=Xe(O,te);if(e.length===0){b("Select at least one enabled skill to attach.",4500);return}const t=m;Je=!0,ne=!1,k(!1),b("Attaching skill(s) to this chat on your computer…",4500);try{const s=await y.rpc("relay.attachSkills",{accountId:t,skillIds:e},12e4),n=(s?.skillNames??[]).filter(Boolean).join(", ");s?.method==="content"?b(`File attach unavailable — sent skill content into the chat instead${n?`: ${n}`:""}.`,6500):b(`Attached skill file(s) to the chat${n?`: ${n}`:""}.`,6500),window.setTimeout(()=>{m===t&&ie(t,!0)},900)}catch(s){const n=s instanceof Error?s.message:"Could not attach the selected skill(s).";b(/timed out/i.test(n)?"Attaching skills timed out waiting for your computer; check the chat before retrying so skills are not sent twice.":n,8e3)}finally{Je=!1,k(!1)}}const go=3e3,bo=900*1e3;let ss=0,ns=0,Gs=!1;function Ns(e){return JSON.parse(JSON.stringify(e))}function G(){try{if(typeof crypto<"u"&&typeof crypto.randomUUID=="function")return crypto.randomUUID()}catch{}return`net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`}function wa(e){const t=String(e||"draft");return["draft","ready","running","paused","done","failed","cancelled"].includes(t)?t:"draft"}function vo(e){const t=String(e||"pending");return["pending","running","done","failed","blocked"].includes(t)?t:"pending"}function Us(e){return Array.isArray(e)?e.map(t=>String(t)).filter(Boolean):[]}function _e(e){const t=e?.project??e;if(!t||typeof t!="object")return null;const s=t;if(!s.id)return null;const n=Array.isArray(s.members)?s.members:[],a=Array.isArray(s.tasks)?s.tasks:[],o=Array.isArray(s.activityLog)?s.activityLog:[];return{id:String(s.id),name:String(s.name||""),goal:String(s.goal||""),status:wa(s.status),members:n.filter(i=>i&&typeof i=="object").map(i=>{const r=i,f=String(r.role||"worker");return{accountId:String(r.accountId||""),alias:String(r.alias||""),responsibility:String(r.responsibility||""),role:["worker","integrator","coordinator"].includes(f)?f:"worker",skillIds:Us(r.skillIds)}}).filter(i=>i.accountId),tasks:a.filter(i=>i&&typeof i=="object").map(i=>{const r=i;return{id:String(r.id||G()),title:String(r.title||""),instructions:String(r.instructions||""),assigneeAccountId:String(r.assigneeAccountId||""),dependsOn:Us(r.dependsOn),status:vo(r.status),result:String(r.result||""),error:String(r.error||""),skillIds:Us(r.skillIds)}}),finalResult:String(s.finalResult||""),activityLog:o.filter(i=>i&&typeof i=="object").map(i=>{const r=i;return{atMs:Number(r.atMs)||0,message:String(r.message||"")}}).filter(i=>i.message),createdAtMs:Number(s.createdAtMs)||0,updatedAtMs:Number(s.updatedAtMs)||0}}function yo(e){if(!e||typeof e!="object")return null;const t=e;if(!t.id)return null;const s={};if(t.taskCounts&&typeof t.taskCounts=="object")for(const[n,a]of Object.entries(t.taskCounts)){const o=Number(a);Number.isFinite(o)&&(s[n]=o)}return{id:String(t.id),name:String(t.name||""),goal:String(t.goal||""),status:wa(t.status),memberCount:Number(t.memberCount)||0,taskCounts:s,updatedAtMs:Number(t.updatedAtMs)||0}}function js(e){return/unknown relay command|unknown command|not implemented|unsupported.*command/i.test(e)}function $a(e,t){const s=e instanceof Error?e.message:String(e||"");return js(s)?"Update Muse Manager on your computer to use Muse Network from mobile. Your desktop version does not support it yet.":s||t}function Ce(e,t){b($a(e,t),7e3)}function W(){(w==="network"||w==="network_project")&&k(!1)}function $t(){const t=document.querySelector(".main-scroll")?.scrollTop??0;k(!1);const s=document.querySelector(".main-scroll");s&&t>0&&(s.scrollTop=t)}function Ue(e){const t=T;T=e;const s={id:e.id,name:e.name,goal:e.goal,status:e.status,memberCount:e.members.length,taskCounts:{total:e.tasks.length,pending:e.tasks.filter(a=>a.status==="pending").length,running:e.tasks.filter(a=>a.status==="running").length,done:e.tasks.filter(a=>a.status==="done").length,failed:e.tasks.filter(a=>a.status==="failed").length,blocked:e.tasks.filter(a=>a.status==="blocked").length},updatedAtMs:e.updatedAtMs},n=Y.findIndex(a=>a.id===e.id);n>=0?Y[n]=s:Y=[s,...Y],t&&t.id===e.id&&t.status==="running"&&(e.status==="done"||e.status==="failed"||e.status==="cancelled")&&b(e.status==="done"?`Muse Network project “${e.name}” is done. The final result is on the board.`:e.status==="failed"?`Muse Network project “${e.name}” failed. Check the task board for errors and Retry.`:`Muse Network project “${e.name}” was cancelled.`,7e3),re()}function et(){_t!==null&&(window.clearInterval(_t),_t=null),ls=!1,cs=0}function Ea(){return!!(w==="network_project"&&T&&(q||T.status==="running"))}function re(){if(!Ea()){et();return}_t===null&&(_t=window.setInterval(()=>{ko()},go))}async function ko(){if(!y||ls||document.hidden)return;const e=T?.id;if(!e||w!=="network_project"){et();return}if(!(q&&bs&&Date.now()>bs&&(q=!1,S==="plan"&&(S=""),b("Auto-plan is taking longer than expected; it may still be running on your computer. Refresh the project to check for proposed tasks.",8e3),W(),re(),!Ea()))){ls=!0;try{const t=await y.rpc("relay.networkGet",{projectId:e},15e3);cs=0;const s=_e(t);if(!s||s.id!==e||w!=="network_project")return;Ue(s),q&&S!=="plan"&&(s.tasks.length>0||s.status==="ready"||s.status==="done"||s.status==="failed"||s.status==="cancelled")&&(q=!1,b("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500),re()),Ut()||$t(),re()}catch(t){const s=t instanceof Error?t.message:"";if(js(s)){q=!1,et(),Ce(t,"Muse Network is unavailable.");return}cs+=1,cs===3&&b("Lost contact with your computer while checking Muse Network; the project keeps running there and this page will keep checking.",6e3)}finally{ls=!1}}}async function ts(e=!1){if(!(!y||yt)&&!(Gs&&!e)){yt=!0;try{const t=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(t?.skills)?t.skills:O,Gs=!0}catch{}finally{yt=!1}}}async function qe(e=!0){if(!y)return;const t=++ns;gs=!0,w==="network"&&k(!1);try{const s=await y.rpc("relay.networkList",{},2e4);if(t!==ns)return;Y=(Array.isArray(s?.projects)?s.projects:[]).map(yo).filter(n=>!!n).sort((n,a)=>a.updatedAtMs-n.updatedAtMs),Hs=!0,Dt=""}catch(s){if(t!==ns)return;Hs=!0,Dt=$a(s,"Failed to load Muse Network projects."),e&&b(Dt,7e3)}finally{t===ns&&(gs=!1,w==="network"&&k(!1))}}async function ks(e,t=!0){if(!y)return;const s=++ss;Ot=!0,w==="network_project"&&!T&&k(!1);try{const n=await y.rpc("relay.networkGet",{projectId:e},2e4);if(s!==ss)return;const a=_e(n);if(!a)throw new Error("Your computer returned an unreadable Muse Network project.");Ue(a),ts(!1).then(()=>{w==="network_project"&&!Ut()&&$t()})}catch(n){if(s!==ss)return;t&&Ce(n,"Failed to load the Muse Network project.")}finally{s===ss&&(Ot=!1,W(),re())}}function wo(e){H=!1,V=!1,se=!1,ne=!1,T?.id!==e&&(T=null,q=!1,et()),_=null,D=null,ye="",ge=null,w="network_project",k(!1),re(),ks(e,!0)}function $o(){et(),_=null,D=null,ye="",ge=null,w="network",k(!1),qe(!1)}function ln(){_=null,D=null,ye="",ge=null}function Bn(){const e=Date.now();_={id:G(),name:"",goal:"",status:"draft",members:[],tasks:[],finalResult:"",activityLog:[],createdAtMs:e,updatedAtMs:e},ts(!1),k(!1)}function Eo(){T&&(_=Ns(T),ts(!1),k(!1))}function Rt(){const e=_;if(!e)return;const t=document.getElementById("network-project-name");t&&(e.name=t.value);const s=document.getElementById("network-project-goal");s&&(e.goal=s.value),document.querySelectorAll("[data-network-member-responsibility]").forEach(n=>{const a=e.members.find(o=>o.accountId===n.dataset.networkMemberResponsibility);a&&(a.responsibility=n.value)}),document.querySelectorAll("[data-network-member-role]").forEach(n=>{const a=e.members.find(o=>o.accountId===n.dataset.networkMemberRole);a&&(a.role=n.value)})}async function So(){if(!y||!_||S)return;Rt();const e=Ns(_);if(e.name=e.name.trim(),e.goal=e.goal.trim(),!e.name){b("Give the project a name first.",4500);return}if(!e.goal){b("Describe the project goal so the team knows what to deliver.",4500);return}if(e.members.length===0){b("Pick at least one signed-in account for the team.",4500);return}e.members=e.members.map(s=>({...s,alias:B?.accounts.find(n=>n.id===s.accountId)?.alias||s.alias,responsibility:s.responsibility.trim()}));const t=new Set(e.members.map(s=>s.accountId));e.tasks=e.tasks.map(s=>({...s,assigneeAccountId:t.has(s.assigneeAccountId)?s.assigneeAccountId:""})),e.updatedAtMs=Date.now(),S="save",k(!1);try{const s=await y.rpc("relay.networkSave",{project:e},3e4),n=_e(s)||e;_=null,Ue(n),w="network_project",b(`Saved Muse Network project “${n.name}”.`,4500),k(!1),re(),qe(!1)}catch(s){Ce(s,"Failed to save the Muse Network project."),W()}finally{S==="save"&&(S=""),W()}}async function Sa(e,t){if(!y||S)return!1;e.updatedAtMs=Date.now(),S="save",W();try{const s=await y.rpc("relay.networkSave",{project:e},3e4),n=_e(s)||e;return Ue(n),t&&b(t,4500),!0}catch(s){return Ce(s,"Failed to save the Muse Network project."),!1}finally{S==="save"&&(S=""),W(),re()}}function xo(){T&&(D={id:G(),title:"",instructions:"",assigneeAccountId:T.members[0]?.accountId||"",dependsOn:[],status:"pending",result:"",error:"",skillIds:[]},ts(!1),k(!1))}function Io(e){const t=T?.tasks.find(s=>s.id===e);t&&(D=JSON.parse(JSON.stringify(t)),ts(!1),k(!1))}function ps(){const e=D;if(!e)return;const t=document.getElementById("network-task-title");t&&(e.title=t.value);const s=document.getElementById("network-task-instructions");s&&(e.instructions=s.value);const n=document.getElementById("network-task-assignee");n&&(e.assigneeAccountId=n.value);const a=document.querySelectorAll("[data-network-task-dep]");a.length>0&&(e.dependsOn=Array.from(a).filter(o=>o.checked).map(o=>o.dataset.networkTaskDep||"").filter(Boolean))}async function Mo(){if(!T||!D)return;ps();const e={...D,title:D.title.trim(),instructions:D.instructions.trim(),dependsOn:D.dependsOn.filter(a=>a!==D?.id)};if(!e.title){b("Give the task a title first.",4500);return}const t=Ns(T),s=t.tasks.findIndex(a=>a.id===e.id);s>=0?t.tasks[s]=e:t.tasks.push(e),await Sa(t,s>=0?`Saved task “${e.title}”.`:`Added task “${e.title}”.`)&&(D=null,W())}async function Ao(e){if(!T||S)return;const t=T.tasks.find(n=>n.id===e);if(!t||!window.confirm(`Delete task “${t.title||"Untitled task"}”?`))return;const s=Ns(T);s.tasks=s.tasks.filter(n=>n.id!==e).map(n=>({...n,dependsOn:n.dependsOn.filter(a=>a!==e)})),await Sa(s,`Deleted task “${t.title||"Untitled task"}”.`)}async function Lo(){if(!y||!T||S||q)return;const e=T;if(!(e.tasks.length>0&&!window.confirm("Auto-plan will ask the coordinator/integrator on your computer to propose tasks from the goal and member responsibilities. Existing tasks may be replaced. Continue?"))){q=!0,gn=Date.now(),bs=gn+bo,S="plan",W(),re(),b("Auto-planning on your computer… proposed tasks will appear on the board.",5e3);try{const t=await y.rpc("relay.networkPlan",{projectId:e.id},18e4);S==="plan"&&(S="");const s=_e(t);s&&Ue(s),s&&s.tasks.length===0&&s.status!=="failed"?(q=!0,bs=Date.now()+12e4,b("Auto-planning on your computer… proposed tasks will appear on the board.",6e3)):(q=!1,b("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500)),W()}catch(t){const s=t instanceof Error?t.message:"";if(/timed out|timeout|aborted/i.test(s)&&!js(s)){S==="plan"&&(S=""),b("Auto-plan is taking a while; it may still be running on your computer. This board will keep checking for proposed tasks.",8e3),W(),re();return}q=!1,S==="plan"&&(S=""),Ce(t,"Auto-plan failed on your computer."),W()}finally{re()}}}async function Bo(){if(!y||!T||S||q)return;const e=T.id;S="run",W();try{const t=await y.rpc("relay.networkRun",{projectId:e},6e4),s=_e(t);s&&Ue(s),b("Muse Network project is running on your computer.",5e3),s&&s.status!=="running"&&window.setTimeout(()=>{w==="network_project"&&T?.id===e&&ks(e,!1)},3e3)}catch(t){const s=t instanceof Error?t.message:"";/timed out|timeout|aborted/i.test(s)&&!js(s)?(b("Starting the run timed out waiting for your computer; checking the board for its status.",7e3),ks(e,!1)):Ce(t,"Failed to run the Muse Network project.")}finally{S==="run"&&(S=""),W(),re()}}async function Lt(e,t,s){if(!y||!T||S)return;const n=T.id;if(!(e==="cancel"&&!window.confirm("Cancel this Muse Network run? Tasks that already finished keep their results."))){S=e,W();try{const a={projectId:n,action:e};t&&(a.taskId=t),s&&(a.accountId=s);const o=await y.rpc("relay.networkControl",a,6e4),i=_e(o);i&&Ue(i),e==="reassignTask"&&(ye=""),b(e==="pause"?"Project paused.":e==="resume"?"Project resumed on your computer.":e==="cancel"?"Project run cancelled.":e==="retryTask"?"Retrying the task on your computer.":"Task reassigned.",4500)}catch(a){Ce(a,"That Muse Network action failed on your computer.")}finally{S===e&&(S=""),W(),re()}}}async function To(){if(!y||!T||S)return;const e=T;if(window.confirm(`Delete Muse Network project “${e.name||"Untitled project"}”? This cannot be undone.`)){S="delete",W();try{await y.rpc("relay.networkDelete",{projectId:e.id},3e4),et(),q=!1,Y=Y.filter(t=>t.id!==e.id),T=null,ln(),w="network",b(`Deleted Muse Network project “${e.name}”.`,4500),k(!1),qe(!1)}catch(t){Ce(t,"Failed to delete the Muse Network project."),W()}finally{S==="delete"&&(S=""),W()}}}function ws(){const e=document.getElementById("network-skill-list");e&&(e.innerHTML=pa());const t=document.getElementById("network-skill-count");t&&(t.textContent=`${De.length} selected`),xa()}function xa(){document.querySelectorAll("[data-network-skill-id]").forEach(e=>{e.addEventListener("change",()=>{const t=e.dataset.networkSkillId;t&&(De=e.checked?Array.from(new Set([...De,t])):De.filter(s=>s!==t),ws())})})}async function Tn(e,t){ge=e,De=[...t],Is="",k(!1),yt=!0,ws();try{if(!y)return;const s=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(s?.skills)?s.skills:O,Gs=!0}catch(s){Ce(s,"Failed to load skills from your computer.")}finally{yt=!1,ge&&ws()}}function Co(){const e=ge;if(e){if(e.kind==="task"&&D)D.skillIds=[...De];else if(e.kind==="member"&&_&&e.accountId){const t=_.members.find(s=>s.accountId===e.accountId);t&&(t.skillIds=[...De])}ge=null,k(!1)}}function Ro(){Qi(),document.getElementById("btn-network-new")?.addEventListener("click",Bn),document.getElementById("btn-network-new-empty")?.addEventListener("click",Bn),document.getElementById("btn-network-refresh")?.addEventListener("click",()=>{qe(!0)}),document.getElementById("btn-network-retry-list")?.addEventListener("click",()=>{qe(!0)}),document.querySelectorAll("[data-open-network-project]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.openNetworkProject;o&&wo(o)})}),document.getElementById("btn-back-network")?.addEventListener("click",$o),document.getElementById("btn-network-refresh-project")?.addEventListener("click",()=>{T&&ks(T.id,!0)}),document.getElementById("btn-network-edit-project")?.addEventListener("click",Eo),document.getElementById("btn-network-plan")?.addEventListener("click",()=>{Lo()}),document.getElementById("btn-network-run")?.addEventListener("click",()=>{Bo()}),document.getElementById("btn-network-pause")?.addEventListener("click",()=>{Lt("pause")}),document.getElementById("btn-network-resume")?.addEventListener("click",()=>{Lt("resume")}),document.getElementById("btn-network-cancel")?.addEventListener("click",()=>{Lt("cancel")}),document.getElementById("btn-network-delete-project")?.addEventListener("click",()=>{To()}),document.getElementById("btn-network-add-task")?.addEventListener("click",xo),document.querySelectorAll("[data-network-edit-task]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkEditTask;o&&Io(o)})}),document.querySelectorAll("[data-network-delete-task]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkDeleteTask;o&&Ao(o)})}),document.querySelectorAll("[data-network-retry-task]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkRetryTask;o&&Lt("retryTask",o)})}),document.querySelectorAll("[data-network-reassign-task]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkReassignTask;o&&(ye=o,k(!1))})}),document.querySelectorAll("[data-network-reassign-to]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkReassignTo;o&&ye&&Lt("reassignTask",ye,o)})});const e=()=>{ye="",k(!1)};document.getElementById("network-reassign-backdrop")?.addEventListener("click",e),document.getElementById("btn-close-network-reassign")?.addEventListener("click",e),document.getElementById("btn-cancel-network-reassign")?.addEventListener("click",e);const t=()=>{S!=="save"&&(_=null,k(!1))};document.getElementById("network-editor-backdrop")?.addEventListener("click",t),document.getElementById("btn-close-network-editor")?.addEventListener("click",t),document.getElementById("btn-cancel-network-editor")?.addEventListener("click",t),document.getElementById("btn-save-network-project")?.addEventListener("click",()=>{So()}),document.getElementById("network-project-name")?.addEventListener("input",a=>{_&&(_.name=a.target.value)}),document.getElementById("network-project-goal")?.addEventListener("input",a=>{_&&(_.goal=a.target.value)}),document.querySelectorAll("[data-network-member-toggle]").forEach(a=>{a.addEventListener("change",()=>{const o=_,i=a.dataset.networkMemberToggle;!o||!i||(Rt(),a.checked?o.members.some(r=>r.accountId===i)||o.members.push({accountId:i,alias:a.dataset.networkMemberAlias||i,responsibility:"",role:o.members.length===0?"coordinator":"worker",skillIds:[]}):o.members=o.members.filter(r=>r.accountId!==i),k(!1))})}),document.querySelectorAll("[data-network-member-responsibility]").forEach(a=>{a.addEventListener("input",()=>Rt())}),document.querySelectorAll("[data-network-member-role]").forEach(a=>{a.addEventListener("change",()=>Rt())}),document.querySelectorAll("[data-network-member-skills]").forEach(a=>{a.addEventListener("click",()=>{const o=a.dataset.networkMemberSkills;if(!o||!_)return;Rt();const i=_.members.find(r=>r.accountId===o);Tn({kind:"member",accountId:o},i?.skillIds??[])})});const s=()=>{S!=="save"&&(D=null,k(!1))};document.getElementById("network-task-backdrop")?.addEventListener("click",s),document.getElementById("btn-close-network-task")?.addEventListener("click",s),document.getElementById("btn-cancel-network-task")?.addEventListener("click",s),document.getElementById("btn-save-network-task")?.addEventListener("click",()=>{Mo()}),document.getElementById("network-task-title")?.addEventListener("input",a=>{D&&(D.title=a.target.value)}),document.getElementById("network-task-instructions")?.addEventListener("input",a=>{D&&(D.instructions=a.target.value)}),document.getElementById("network-task-assignee")?.addEventListener("change",()=>{ps()}),document.querySelectorAll("[data-network-task-dep]").forEach(a=>{a.addEventListener("change",()=>ps())}),document.getElementById("btn-network-task-skills")?.addEventListener("click",()=>{D&&(ps(),Tn({kind:"task"},D.skillIds))});const n=()=>{ge=null,k(!1)};document.getElementById("network-skill-backdrop")?.addEventListener("click",n),document.getElementById("btn-close-network-skills")?.addEventListener("click",n),document.getElementById("btn-cancel-network-skills")?.addEventListener("click",n),document.getElementById("btn-apply-network-skills")?.addEventListener("click",Co),document.getElementById("network-skill-search")?.addEventListener("input",a=>{Is=a.target.value,ws()}),xa()}function No(){Ro(),ga(),document.getElementById("btn-pair-submit")?.addEventListener("click",()=>{const c=document.getElementById("pair-url-input")?.value||"",h=Rn(c,window.location.origin);if(!h){/^wss?:\/\//i.test(c.trim())||c.includes(".workers.dev")?b("This is a bare relay URL; go back to your computer, click Copy Public Pairing Link (includes room and key), then paste it",4e3):b("Could not recognize the pairing link; click Copy Pairing Link on your computer and paste the full link",3200);return}jn(h),zs(h),b("Paired successfully; connecting to your computer…")}),document.querySelectorAll("[data-open-switcher]").forEach(c=>{c.addEventListener("click",()=>{V=!1,H=!H,k(!1)})}),document.getElementById("btn-open-threads")?.addEventListener("click",()=>{H=!1,V=!V,k(!1),V&&m&&An(m,!1)}),document.getElementById("threads-backdrop")?.addEventListener("click",()=>{V=!1,k(!1)}),document.getElementById("btn-close-threads")?.addEventListener("click",()=>{V=!1,k(!1)}),document.getElementById("btn-drawer-refresh-threads")?.addEventListener("click",()=>{m&&An(m,!1)}),document.getElementById("btn-open-relay-settings")?.addEventListener("click",()=>{Ae("relay_settings")}),document.getElementById("btn-back-from-relay")?.addEventListener("click",()=>{Ae("account_chat")}),document.getElementById("btn-drawer-new-chat")?.addEventListener("click",async c=>{if(!m||!y)return;const h=c.currentTarget?.dataset.newSideLabel||"";V=!1;try{h?(await _s("",h),b("New side chat started")):(await y.rpc("relay.newChat",{accountId:m}),he.delete(m),Pt.delete(m),fe="",b("New chat started"),k(!0),window.setTimeout(()=>m&&void ie(m,!0),1200))}catch(g){b(g instanceof Error?g.message:"Failed to start new chat")}}),document.querySelectorAll("[data-select-thread-idx]").forEach(c=>{c.addEventListener("click",()=>{_s(c.dataset.threadHref||"",c.dataset.threadLabel||"")})}),document.querySelectorAll("[data-open-muse-nav-label]").forEach(c=>{c.addEventListener("click",async()=>{if(!m)return;const h=c.dataset.openMuseNavHref||"",g=c.dataset.openMuseNavLabel||"";V=!1,/spaces/i.test(h+" "+g)?Ae("spaces"):/settings/i.test(h+" "+g)?Ae("account_settings"):(w="spaces",k(!1),await Ht(m,"openItem",!1,{url:h,clickLabel:g,targetBucket:"spaces"}))})}),document.getElementById("btn-drawer-go-main")?.addEventListener("click",()=>{_s("https://muse.ai/","Main Chat")}),document.getElementById("btn-drawer-go-spaces")?.addEventListener("click",()=>Ae("spaces")),document.getElementById("btn-drawer-go-acc-settings")?.addEventListener("click",()=>Ae("account_settings")),document.querySelectorAll("[data-nav-tab]").forEach(c=>{c.addEventListener("click",()=>{const h=c.dataset.navTab;h&&Ae(h)})}),document.getElementById("btn-refresh-spaces")?.addEventListener("click",()=>{m&&Yt(m,!1)}),document.getElementById("btn-spaces-reload")?.addEventListener("click",()=>{m&&Yt(m,!1)}),document.getElementById("btn-spaces-live-current")?.addEventListener("click",()=>{bt("","")}),document.getElementById("btn-new-space")?.addEventListener("click",c=>{const h=c.currentTarget?.dataset.newSpaceLabel||"New Space";bt("",h)}),document.getElementById("btn-back-spaces-list")?.addEventListener("click",()=>{fs(),k(!1)}),document.getElementById("btn-refresh-space-detail")?.addEventListener("click",()=>{F&&at("refresh")}),document.getElementById("btn-refresh-space-empty")?.addEventListener("click",()=>{F&&bt(F.url||"",F.title||"")}),document.getElementById("btn-toggle-space-view")?.addEventListener("click",()=>{F&&(jt==="snapshot"?(jt="native",k(!1)):(jt="snapshot",F.snapshotDataUrl?k(!1):at("snapshot",{wantSnapshot:!0})))}),document.getElementById("btn-mirror-back")?.addEventListener("click",()=>{m&&Te(m,"back")}),document.getElementById("btn-mirror-refresh")?.addEventListener("click",()=>{m&&Te(m,"reload")});const e=document.getElementById("mobile-mirror-stage");if(e){let c=0,h=0,g=!1,v=0;const p=($,u)=>{const N=(document.getElementById("mobile-mirror-img")||e).getBoundingClientRect();return N.width<20||N.height<20?null:{rx:Math.max(0,Math.min(1,($-N.left)/N.width)),ry:Math.max(0,Math.min(1,(u-N.top)/N.height)),rect:N}},E=($,u)=>{const M=e.getBoundingClientRect(),N=document.createElement("span");N.className="space-tap-dot",N.style.left=`${$-M.left}px`,N.style.top=`${u-M.top}px`,e.appendChild(N),window.setTimeout(()=>N.remove(),420)};e.addEventListener("touchstart",$=>{if($.touches.length!==1)return;g=!0,c=$.touches[0].clientX,h=$.touches[0].clientY;const u=document.getElementById("mobile-mirror-img");u&&(u.style.transition="none")},{passive:!0}),e.addEventListener("touchmove",$=>{if(!g||$.touches.length!==1)return;$.preventDefault();const u=$.touches[0].clientY-h,M=$.touches[0].clientX-c;if(Math.abs(u)>8&&Math.abs(u)>=Math.abs(M)){const N=document.getElementById("mobile-mirror-img");if(N){const be=Math.max(-68,Math.min(68,Math.round(u*.35)));N.style.transform=`translateY(${be}px)`}}},{passive:!1}),e.addEventListener("touchend",$=>{if(!g||!m)return;g=!1,v=Date.now();const u=document.getElementById("mobile-mirror-img"),M=$.changedTouches[0];if(!M){u&&(u.style.transition="transform 160ms ease",u.style.transform="");return}const N=M.clientX-c,be=M.clientY-h,Se=p(M.clientX,M.clientY);if(!Se){u&&(u.style.transition="transform 160ms ease",u.style.transform="");return}if(Math.abs(be)>=20&&Math.abs(be)>=Math.abs(N)){const pt=Math.round(-be*1.8);u&&(u.style.transition="transform 180ms ease",u.style.transform=""),Te(m,"scroll",{rx:Se.rx,ry:Se.ry,deltaY:pt})}else u&&(u.style.transition="transform 120ms ease",u.style.transform=""),Math.hypot(N,be)<18&&(E(M.clientX,M.clientY),Te(m,"tap",{rx:Se.rx,ry:Se.ry}))}),e.addEventListener("click",$=>{if(Date.now()-v<500||!m)return;const u=p($.clientX,$.clientY);u&&(E($.clientX,$.clientY),Te(m,"tap",{rx:u.rx,ry:u.ry}))});let C=null,j=0;e.addEventListener("wheel",$=>{if($.preventDefault(),!m)return;j+=$.deltaY;const u=p($.clientX,$.clientY)||{rx:.5,ry:.5};C&&window.clearTimeout(C),C=window.setTimeout(()=>{const M=Math.round(j);j=0,m&&Math.abs(M)>=10&&Te(m,"scroll",{rx:u.rx,ry:u.ry,deltaY:M})},120)},{passive:!1})}const t=document.getElementById("space-live-iframe");t&&F&&F.spaceHtml&&(t.srcdoc=bi(F)),document.getElementById("btn-space-snap-refresh")?.addEventListener("click",()=>{at("snapshot",{wantSnapshot:!0})}),document.getElementById("btn-space-scroll-up")?.addEventListener("click",()=>{at("scroll",{deltaY:-440,wantSnapshot:!0})}),document.getElementById("btn-space-scroll-down")?.addEventListener("click",()=>{at("scroll",{deltaY:440,wantSnapshot:!0})}),document.getElementById("space-mirror-stage")?.addEventListener("click",c=>{if(je)return;const h=c.currentTarget,g=document.getElementById("space-mirror-img");if(!h||!g)return;const v=g.getBoundingClientRect();if(v.width<20||v.height<20)return;const p=Math.max(0,Math.min(1,(c.clientX-v.left)/v.width)),E=Math.max(0,Math.min(1,(c.clientY-v.top)/v.height)),C=document.createElement("span");C.className="space-tap-dot",C.style.left=`${p*100}%`,C.style.top=`${E*100}%`,h.appendChild(C),window.setTimeout(()=>C.remove(),480),at("tap",{rx:p,ry:E,wantSnapshot:!0})}),document.getElementById("btn-space-open-chat")?.addEventListener("click",()=>{w="account_chat",fe="",k(!0),m&&ie(m,!0)}),document.getElementById("btn-spaces-focus-desktop")?.addEventListener("click",async()=>{if(!(!m||!y))try{await y.rpc("relay.navigateSection",{accountId:m,section:"focusDesktop"}),b("Brought this account to the foreground on your computer")}catch(c){b(c instanceof Error?c.message:"Failed to bring account to foreground on computer")}}),document.querySelectorAll("[data-open-space-label]").forEach(c=>{c.addEventListener("click",()=>{bt(c.dataset.openSpaceHref||"",c.dataset.openSpaceLabel||"")})}),document.querySelectorAll("[data-space-action]").forEach(c=>{c.addEventListener("click",()=>{bt("",c.dataset.spaceAction||"")})}),document.getElementById("btn-set-refresh-quota")?.addEventListener("click",async()=>{b("Syncing quota for all accounts…",1400);try{await y?.rpc("relay.refreshQuota",{})}catch{}it="",await ce(!1),k(!1)}),document.getElementById("btn-set-reload-web")?.addEventListener("click",async()=>{if(!(!m||!y)){b("Refreshing this account's Muse page…",1500);try{await y.rpc("relay.navigateSection",{accountId:m,section:"reload"}),b("Page refreshed")}catch(c){b(c instanceof Error?c.message:"Failed to refresh page")}}}),document.getElementById("btn-set-open-muse-settings")?.addEventListener("click",()=>{m&&(b("Syncing this account's Muse web settings…",1500),Ht(m,"settings",!1,{targetBucket:"settings"}))}),document.getElementById("btn-set-focus-desktop")?.addEventListener("click",async()=>{if(!(!m||!y))try{await y.rpc("relay.navigateSection",{accountId:m,section:"focusDesktop"}),b("Brought this account to the foreground on your computer")}catch(c){b(c instanceof Error?c.message:"Failed to bring account to foreground on computer")}}),document.getElementById("btn-set-go-chat")?.addEventListener("click",()=>Ae("account_chat")),document.querySelectorAll("[data-open-settings-label]").forEach(c=>{c.addEventListener("click",async()=>{if(!m)return;const h=c.dataset.openSettingsHref||"",g=c.dataset.openSettingsLabel||"";b(`Syncing "${g}"…`,1400),await Ht(m,"openItem",!1,{url:h,clickLabel:g,targetBucket:"settings"})})}),document.getElementById("switcher-backdrop")?.addEventListener("click",()=>{H=!1,k(!1)}),document.getElementById("btn-close-sheet")?.addEventListener("click",()=>{H=!1,k(!1)}),document.querySelectorAll("[data-switch-account]").forEach(c=>{c.addEventListener("click",()=>{const h=c.dataset.switchAccount;h&&us(h)})}),document.getElementById("btn-sw-refresh")?.addEventListener("click",async()=>{b("Syncing status for all accounts…",1200);try{await y?.rpc("relay.refreshQuota",{})}catch{}it="",await ce(!1),k(!1)}),document.getElementById("btn-sw-best")?.addEventListener("click",async()=>{if(y){H=!1,k(!1);try{const c=await y.rpc("relay.switchBest",{handoff:!1});c?.accountId&&(b(`Switched to best-quota account: ${c.alias||""}`),us(c.accountId))}catch(c){b(c instanceof Error?c.message:"Failed to switch"),k(!1)}}}),document.getElementById("btn-sw-acc-settings")?.addEventListener("click",()=>Ae("account_settings")),document.getElementById("btn-sw-relay-conn")?.addEventListener("click",()=>Ae("relay_settings")),document.getElementById("btn-refresh-snapshot")?.addEventListener("click",async()=>{b("Syncing computer status…",1200),it="",await ce(!1),k(!1)}),document.querySelectorAll("[data-open-group]").forEach(c=>{c.addEventListener("click",()=>{const h=c.dataset.openGroup;h&&(ae=h,w="group_chat",Kt="",k(!0),ds(h,!1))})}),document.getElementById("btn-back-groups")?.addEventListener("click",()=>{ae=null,w="groups",k(!1),ce(!0)}),document.getElementById("btn-refresh-chat")?.addEventListener("click",()=>{m&&(fe="",ie(m,!1))}),document.getElementById("btn-refresh-group")?.addEventListener("click",()=>{ae&&(Kt="",ds(ae,!1))}),document.getElementById("btn-new-chat")?.addEventListener("click",async()=>{if(!(!m||!y))try{await y.rpc("relay.newChat",{accountId:m}),he.delete(m),Pt.delete(m),fe="",b("New chat started"),k(!0),window.setTimeout(()=>m&&void ie(m,!0),1200)}catch(c){b(c instanceof Error?c.message:"Failed to start new chat")}}),document.getElementById("btn-handoff-chat")?.addEventListener("click",async()=>{if(!(!m||!y)){b("Extracting context and switching to best-quota account…");try{const c=await y.rpc("relay.switchBest",{currentAccountId:m,handoff:!0});c?.accountId&&(b(`Handoff switched to  ${c.alias||"Best-Quota Account"}`),us(c.accountId))}catch(c){b(c instanceof Error?c.message:"Cross-account handoff failed")}}}),document.getElementById("btn-transfer-chat")?.addEventListener("click",()=>{uo()}),document.getElementById("transfer-picker-backdrop")?.addEventListener("click",()=>{se=!1,k(!1)}),document.getElementById("btn-close-transfer-picker")?.addEventListener("click",()=>{se=!1,k(!1)}),document.getElementById("btn-cancel-transfer-picker")?.addEventListener("click",()=>{se=!1,k(!1)}),document.querySelectorAll("[data-transfer-target]").forEach(c=>{c.addEventListener("click",()=>{const h=c.dataset.transferTarget;h&&po(h)})}),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{ee&&(Ss=ee.transferId),Ge()}),document.getElementById("btn-open-skill-picker")?.addEventListener("click",()=>{mo()}),document.getElementById("skill-picker-backdrop")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("btn-close-skill-picker")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("btn-cancel-skill-picker")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("skill-picker-search")?.addEventListener("input",c=>{xs=c.target.value,Qt()}),ka(),document.getElementById("btn-import-skill")?.addEventListener("click",()=>{document.getElementById("skill-import-input")?.click()}),document.getElementById("skill-import-input")?.addEventListener("change",c=>{const h=c.target,g=h.files?.[0];h.value="",g&&fo(g)}),document.getElementById("btn-attach-skills")?.addEventListener("click",()=>{ho()}),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void ys("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void ys("deny")),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void ha()),document.getElementById("btn-voice-chat")?.addEventListener("click",c=>{Ln("chat-input",c.currentTarget)}),document.getElementById("btn-voice-group")?.addEventListener("click",c=>{Ln("group-input",c.currentTarget)});const s=document.getElementById("chat-messages-scroll");s&&(fa(s),ma(s)),document.getElementById("btn-close-lightbox")?.addEventListener("click",()=>{Ve=null,k(!1)}),document.getElementById("img-lightbox")?.addEventListener("click",c=>{c.target===c.currentTarget&&(Ve=null,k(!1))}),document.getElementById("btn-pick-photo")?.addEventListener("click",()=>{document.getElementById("chat-photo-input")?.click()}),document.getElementById("chat-photo-input")?.addEventListener("change",async c=>{const h=c.target,g=Array.from(h.files||[]).slice(0,2);h.value="";for(const v of g){if(Le.length>=2)break;const p=await ci(v);p&&Le.push(p)}k(!1)}),document.querySelectorAll("[data-remove-photo]").forEach(c=>{c.addEventListener("click",()=>{const h=Number(c.dataset.removePhoto);Number.isInteger(h)&&h>=0&&h<Le.length&&(Le.splice(h,1),k(!1))})}),document.getElementById("btn-toggle-prompts")?.addEventListener("click",()=>{rt=!rt,k(!1)}),document.querySelectorAll("[data-quick-prompt]").forEach(c=>{c.addEventListener("click",()=>{const h=document.getElementById("chat-input");if(!h)return;h.value=c.dataset.quickPrompt||"",We(h),rt=!1,k(!1);const g=document.getElementById("chat-input");g&&(g.value=c.dataset.quickPrompt||"",We(g),g.focus())})}),document.querySelectorAll("[data-mention]").forEach(c=>{c.addEventListener("click",()=>{const h=document.getElementById("group-input");if(!h)return;const g=c.dataset.mention||"";h.value=h.value?`${h.value.trimEnd()} ${g}`:g,We(h),h.focus()})});const n=document.getElementById("chat-input");n?.addEventListener("input",()=>We(n));const a=document.getElementById("group-input");a?.addEventListener("input",()=>We(a));const o=document.getElementById("app"),i=c=>{o?.classList.toggle("kb-open",c)};n?.addEventListener("focus",()=>i(!0)),n?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120)),a?.addEventListener("focus",()=>i(!0)),a?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120));const r=async()=>{Ne();const c=document.getElementById("chat-input");if(!c||!m||!y||Ke)return;const h=c.value.trim(),g=Le.slice(0,2);if(!h&&g.length===0)return;const v=m;Ke=!0,c.value="",Le=[],We(c),Pt.set(v,{text:h||"[Image]",atMs:Date.now()}),k(!0);const p=document.getElementById("btn-send-chat");p&&(p.disabled=!0);try{await y.rpc("relay.sendChat",g.length>0?{accountId:v,text:h,attachments:g}:{accountId:v,text:h},35e3),window.setTimeout(()=>m===v&&void ie(v,!0),900)}catch(E){b(E instanceof Error?E.message:"Failed to send")}finally{Ke=!1;const E=document.getElementById("btn-send-chat");E&&(E.disabled=!1)}};document.getElementById("btn-send-chat")?.addEventListener("click",()=>void r()),n?.addEventListener("keydown",c=>{c.key==="Enter"&&!c.shiftKey&&!c.isComposing&&(c.preventDefault(),r())});const f=async()=>{Ne();const c=document.getElementById("group-input");if(!c||!ae||!y||Ke)return;const h=c.value.trim();if(!h)return;const g=ae;Ke=!0,c.value="",We(c);const v=document.getElementById("btn-send-group");v&&(v.disabled=!0);try{await y.rpc("relay.sendGroup",{groupId:g,text:h},35e3),await ds(g,!0)}catch(p){b(p instanceof Error?p.message:"Failed to send group message")}finally{Ke=!1;const p=document.getElementById("btn-send-group");p&&(p.disabled=!1)}};document.getElementById("btn-send-group")?.addEventListener("click",()=>void f()),a?.addEventListener("keydown",c=>{c.key==="Enter"&&!c.shiftKey&&!c.isComposing&&(c.preventDefault(),f())}),document.getElementById("btn-copy-pair-url")?.addEventListener("click",async()=>{if(!y)return;const c=Ba(y.config);try{await navigator.clipboard.writeText(c),b("Full pairing link copied; open it directly in Safari")}catch{b("Just copy the link from the browser address bar",2800)}}),document.getElementById("btn-reconnect")?.addEventListener("click",()=>{y&&(zs(y.config),b("Reconnecting…"))}),document.getElementById("btn-unpair")?.addEventListener("click",()=>{y?.destroy(),y=null,B=null,he.clear(),It.clear(),Es.clear(),fs(),Xs.clear(),Wt.clear(),m=null,ae=null,H=!1,V=!1,se=!1,ne=!1,Rs(),ee=null,O=[],te=[],Le=[],Ve=null,Ta(),b("Unpaired"),k(!1)})}window.addEventListener("message",e=>{const t=document.getElementById("space-live-iframe");if(!t||!t.contentWindow||e.source!==t.contentWindow)return;const s=e.data;!s||s.type!=="__muse_phone_space_act__"||!ms||s.nonce!==ms||w!=="spaces"||!F||je||at("clickAct",{actId:typeof s.actId=="string"?s.actId:"",label:typeof s.label=="string"?s.label:"",wantSnapshot:!1})});if("serviceWorker"in navigator&&window.location.protocol!=="file:"){let e=!1;navigator.serviceWorker.addEventListener("controllerchange",()=>{e||(e=!0,window.location.reload())}),window.addEventListener("load",()=>{navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(t=>{t.update().catch(()=>{}),document.addEventListener("visibilitychange",()=>{document.hidden||t.update().catch(()=>{})})}).catch(()=>{})})}const jo=Ca(),Cn=jo||Aa();Cn?zs(Cn):k(!1);

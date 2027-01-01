(function(){const t=document.createElement("link").relList;if(t&&t.supports&&t.supports("modulepreload"))return;for(const a of document.querySelectorAll('link[rel="modulepreload"]'))n(a);new MutationObserver(a=>{for(const r of a)if(r.type==="childList")for(const i of r.addedNodes)i.tagName==="LINK"&&i.rel==="modulepreload"&&n(i)}).observe(document,{childList:!0,subtree:!0});function s(a){const r={};return a.integrity&&(r.integrity=a.integrity),a.referrerPolicy&&(r.referrerPolicy=a.referrerPolicy),a.crossOrigin==="use-credentials"?r.credentials="include":a.crossOrigin==="anonymous"?r.credentials="omit":r.credentials="same-origin",r}function n(a){if(a.ep)return;a.ep=!0;const r=s(a);fetch(a.href,r)}})();const Vs="muse_mobile_relay_conn_v1";function Aa(e){const t=e.length%4===0?"":"=".repeat(4-e.length%4),s=(e+t).replace(/-/g,"+").replace(/_/g,"/"),n=atob(s),a=new Uint8Array(n.length);for(let r=0;r<n.length;r++)a[r]=n.charCodeAt(r);return a}function un(e){let t="";for(let s=0;s<e.length;s++)t+=String.fromCharCode(e[s]);return btoa(t)}function pn(e){const t=atob(e),s=new Uint8Array(t.length);for(let n=0;n<t.length;n++)s[n]=t.charCodeAt(n);return s}function Nn(e,t){const s=(e||"").trim();if(!s)return null;let n="",a=t||"";if(s.includes("#")){const g=s.indexOf("#"),v=s.slice(0,g);if(n=s.slice(g+1),/^https?:\/\//i.test(v))try{a=new URL(v).origin}catch{}}else if(s.includes("?")){const g=s.indexOf("?"),v=s.slice(0,g);if(n=s.slice(g+1),/^https?:\/\//i.test(v))try{a=new URL(v).origin}catch{}}else if(s.includes("="))n=s;else return null;const r=new URLSearchParams(n),i=(r.get("relay")||"").trim(),o=(r.get("room")||"").trim(),p=(r.get("key")||"").trim();if(i&&o&&p&&/^(?:https?|wss?):\/\//i.test(i))return{mode:"relay",relayUrl:i.replace(/\/+$/,""),roomId:o,e2eeKey:p};const c=(r.get("pair")||r.get("token")||"").trim(),m=(r.get("host")||a||"").trim().replace(/\/+$/,"");return c&&m&&/^https?:\/\//i.test(m)?{mode:"lan",hostUrl:m,token:c}:null}function La(){try{const e=localStorage.getItem(Vs);if(!e)return null;const t=JSON.parse(e);if(t&&t.mode==="lan"&&t.hostUrl&&t.token||t&&t.mode==="relay"&&t.relayUrl&&t.roomId&&t.e2eeKey)return t}catch{}return null}function Ba(e){return e.mode==="relay"?`#relay=${encodeURIComponent(e.relayUrl)}&room=${encodeURIComponent(e.roomId)}&key=${encodeURIComponent(e.e2eeKey)}`:typeof window<"u"&&window.location.origin===e.hostUrl?`#pair=${encodeURIComponent(e.token)}`:`#host=${encodeURIComponent(e.hostUrl)}&pair=${encodeURIComponent(e.token)}`}function Ta(e){return`${typeof window<"u"?`${window.location.origin}${window.location.pathname}`:"https://museswitcher.org/mobile/"}${Ba(e)}`}function jn(e){try{window.location.hash&&window.history.replaceState(null,"",`${window.location.pathname}${window.location.search}`)}catch{}}function Pn(e){try{localStorage.setItem(Vs,JSON.stringify(e))}catch{}jn()}function Ca(){try{localStorage.removeItem(Vs)}catch{}try{window.history.replaceState(null,"",window.location.pathname+window.location.search)}catch{}}function Ra(){const e=window.location.hash||"";if(!e||e.length<4)return null;const t=Nn(window.location.href,window.location.origin);return t&&Pn(t),t}class Na{constructor(t,s){this.ws=null,this.cryptoKey=null,this.pending=new Map,this.reconnectTimer=null,this.pingTimer=null,this.lastRxAt=0,this.onWakeBound=null,this.destroyed=!1,this.status={connected:!1,hostOnline:!1,latencyMs:null,error:null},this.cfg=t,this.onStatusChange=s}get config(){return this.cfg}emitStatus(t){this.status={...this.status,...t},this.onStatusChange(this.status)}async connect(){if(this.cfg.mode==="lan"){this.emitStatus({connected:!0,hostOnline:!0,error:null});return}if(!this.cryptoKey){let t;try{t=Aa(this.cfg.e2eeKey)}catch{this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format; please scan the QR code again"});return}if(t.length!==32){this.emitStatus({connected:!1,hostOnline:!1,error:"Invalid pairing key format (32 bytes required)"});return}const s=t.buffer.slice(t.byteOffset,t.byteOffset+t.byteLength);this.cryptoKey=await crypto.subtle.importKey("raw",s,"AES-GCM",!1,["encrypt","decrypt"])}this.attachWakeListeners(),this.openWebSocket()}attachWakeListeners(){this.onWakeBound||typeof window>"u"||(this.onWakeBound=()=>{if(this.destroyed||this.cfg.mode!=="relay"||typeof document<"u"&&document.visibilityState==="hidden")return;const t=this.lastRxAt>0&&Date.now()-this.lastRxAt>2e4;if(!this.ws||this.ws.readyState!==WebSocket.OPEN||t)this.forceReconnect();else try{this.ws.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}},window.addEventListener("online",this.onWakeBound),window.addEventListener("focus",this.onWakeBound),typeof document<"u"&&document.addEventListener("visibilitychange",this.onWakeBound))}forceReconnect(){if(this.destroyed||this.cfg.mode!=="relay")return;this.reconnectTimer&&(window.clearTimeout(this.reconnectTimer),this.reconnectTimer=null),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null);const t=this.ws;if(this.ws=null,t){t.onclose=null,t.onerror=null,t.onmessage=null;try{t.close()}catch{}}this.openWebSocket()}openWebSocket(){if(this.destroyed||this.cfg.mode!=="relay"||this.ws&&(this.ws.readyState===WebSocket.OPEN||this.ws.readyState===WebSocket.CONNECTING))return;const s=`${this.cfg.relayUrl.replace(/^http:\/\//i,"ws://").replace(/^https:\/\//i,"wss://")}/ws?room=${encodeURIComponent(this.cfg.roomId)}&role=client`;try{const n=new WebSocket(s);this.ws=n,this.lastRxAt=Date.now(),n.onopen=()=>{this.ws===n&&(this.lastRxAt=Date.now(),this.emitStatus({connected:!0,error:null}),this.pingTimer&&window.clearInterval(this.pingTimer),this.pingTimer=window.setInterval(()=>{if(!(this.ws!==n||n.readyState!==WebSocket.OPEN)){if(Date.now()-this.lastRxAt>34e3){this.forceReconnect();return}try{n.send(JSON.stringify({type:"ping",ts:Date.now()}))}catch{this.forceReconnect()}}},15e3))},n.onmessage=a=>{this.ws===n&&(this.lastRxAt=Date.now(),this.handleWsMessage(String(a.data||"")))},n.onerror=()=>{this.ws===n&&this.emitStatus({error:"Relay connection error; retrying…"})},n.onclose=()=>{this.ws===n&&(this.ws=null,this.emitStatus({connected:!1,hostOnline:!1}),this.pingTimer&&(window.clearInterval(this.pingTimer),this.pingTimer=null),this.destroyed||(this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.reconnectTimer=window.setTimeout(()=>this.openWebSocket(),2200)))}}catch(n){this.emitStatus({connected:!1,hostOnline:!1,error:n instanceof Error?n.message:"Could not establish a WebSocket connection"})}}async handleWsMessage(t){let s;try{s=JSON.parse(t)}catch{return}if(s.type==="presence"||s.type==="pong"){this.emitStatus({connected:!0,hostOnline:!!s.hostOnline,error:s.hostOnline?null:"Muse Manager on your computer is not online yet"});return}if(s.type==="error"){const n=typeof s.id=="string"?s.id:"",a=s.message==="host_offline"?"Muse Manager on your computer is offline; make sure the app is open and Mobile Relay is enabled":String(s.message||"Relay returned an error");if(n&&this.pending.has(n)){const r=this.pending.get(n);window.clearTimeout(r.timer),this.pending.delete(n),r.reject(new Error(a))}else this.emitStatus({hostOnline:s.message!=="host_offline",error:a});return}if(s.type==="e2ee"&&typeof s.iv=="string"&&typeof s.ct=="string"&&this.cryptoKey)try{const n=pn(s.iv),a=pn(s.ct),r=n.buffer.slice(n.byteOffset,n.byteOffset+n.byteLength),i=a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength),o=await crypto.subtle.decrypt({name:"AES-GCM",iv:r},this.cryptoKey,i),p=new TextDecoder().decode(o),c=JSON.parse(p);if(c.dir&&c.dir!=="h2c"||c.roomId&&this.cfg.mode==="relay"&&c.roomId!==this.cfg.roomId)return;if(c.id&&this.pending.has(c.id)){const m=this.pending.get(c.id);window.clearTimeout(m.timer),this.pending.delete(c.id),c.ok?m.resolve(c.data):m.reject(new Error(c.error||"Desktop execution failed"))}}catch{}}async rpc(t,s={},n=25e3){const a=performance.now();if(this.cfg.mode==="lan"){const m=new AbortController,g=window.setTimeout(()=>m.abort(),n);try{const v=await fetch(`${this.cfg.hostUrl}/api/rpc`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${this.cfg.token}`},body:JSON.stringify({method:t,params:s}),signal:m.signal});if(window.clearTimeout(g),v.status===401)throw new Error("Pairing token has expired; scan the QR code again on your computer");const f=await v.json(),E=Math.round(performance.now()-a);if(!f.ok)throw new Error(f.error||`Request failed (${v.status})`);return this.emitStatus({connected:!0,hostOnline:!0,latencyMs:E,error:null}),f.data}catch(v){window.clearTimeout(g);const f=v instanceof Error&&v.name==="AbortError"?"Request timed out; check that your phone and computer are on the same network":v instanceof Error?v.message:"Failed to connect to your computer";throw this.emitStatus({connected:!1,hostOnline:!1,error:f}),new Error(f)}}if(this.cryptoKey||await this.connect(),!this.ws||this.ws.readyState!==WebSocket.OPEN)throw this.openWebSocket(),new Error("Connecting to the public encrypted relay; please retry shortly…");const r=`m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`,i=new TextEncoder().encode(JSON.stringify({id:r,method:t,params:s,ts:Date.now(),dir:"c2h",roomId:this.cfg.roomId})),o=crypto.getRandomValues(new Uint8Array(12)),p=await crypto.subtle.encrypt({name:"AES-GCM",iv:o},this.cryptoKey,i),c={v:1,type:"e2ee",id:r,iv:un(o),ct:un(new Uint8Array(p))};return new Promise((m,g)=>{const v=window.setTimeout(()=>{this.pending.delete(r),g(new Error("Remote response timed out; make sure your computer is online"))},n);this.pending.set(r,{resolve:f=>{this.emitStatus({connected:!0,hostOnline:!0,latencyMs:Math.round(performance.now()-a),error:null}),m(f)},reject:g,timer:v}),this.ws.send(JSON.stringify(c))})}destroy(){this.destroyed=!0,this.onWakeBound&&typeof window<"u"&&(window.removeEventListener("online",this.onWakeBound),window.removeEventListener("focus",this.onWakeBound),typeof document<"u"&&document.removeEventListener("visibilitychange",this.onWakeBound),this.onWakeBound=null),this.reconnectTimer&&window.clearTimeout(this.reconnectTimer),this.pingTimer&&window.clearInterval(this.pingTimer);for(const t of this.pending.values())window.clearTimeout(t.timer),t.reject(new Error("Connection closed"));this.pending.clear();try{this.ws?.close()}catch{}this.ws=null}}function ja(e,t){return!e||!e.id||t&&e.id===t?!1:e.authState!=="logged_out"}function Dn(e,t){return e?e.filter(s=>ja(s,t)):[]}const ut=8;function $s(e){return!!(e&&e.id&&e.enabled)}function On(e,t){if(!e)return[];const s=(t??"").trim().toLowerCase();return s?e.filter(n=>[n.name,n.description,n.category,n.slug].some(a=>(a??"").toLowerCase().includes(s))):[...e]}function et(e,t){if(!e||!t)return[];const s=new Set(e.filter($s).map(a=>a.id)),n=[];for(const a of t)if(!(!s.has(a)||n.includes(a))&&(n.push(a),n.length>=ut))break;return n}function Pa(e,t){return!t||!t.id?[...e]:e.includes(t.id)?e.filter(s=>s!==t.id):$s(t)?e.length>=ut?[...e]:[...e,t.id]:[...e]}const Da=2500,Oa=1200*1e3;function Ua(e){return e==="succeeded"||e==="failed"}function Ys(e){const t=e&&typeof e=="object"?e:{},s=o=>typeof o=="string"&&o.trim()?o.trim():null,n=o=>typeof o=="number"&&Number.isFinite(o)&&o>0?o:null,a=typeof t.status=="string"?t.status:"",r=a==="running"||a==="succeeded"||a==="failed"?a:"idle",i=s(t.message)??s(t.stage)??s(t.error)??"";return{transferId:s(t.transferId)??s(t.id)??"",status:r,message:i,sourceAccountId:s(t.sourceAccountId),targetAccountId:s(t.targetAccountId),targetAlias:s(t.targetAlias),exportPath:s(t.exportPath)??_a(i),exportFilename:s(t.exportFilename),startedAtMs:n(t.startedAtMs),updatedAtMs:n(t.updatedAtMs),finishedAtMs:n(t.finishedAtMs)}}function _a(e){const s=String(e??"").match(/saved at\s+((?:[A-Za-z]:[\\/]|\/)[^\s;]+?\.(?:zip|md))(?:\s|;|\.|$)/i);return s?s[1]:null}function qa(e,t){return t.message?e?e.transferId!==t.transferId||e.status!==t.status||e.message!==t.message:!0:!1}function Fa(e,t){return t-e>=Oa}const Ha=256*1024;function Wa(e){const s=(String(e??"").split(/[\\/]/).pop()?.trim()??"").replace(/\.(?:md|markdown|txt)$/i,"").trim();return!s||/^skill$/i.test(s)?"Imported skill":s.slice(0,48)}function Ka(e,t){const s=Wa(e),n=String(e??"").trim();if(!/\.(?:md|markdown|txt)$/i.test(n))return{ok:!1,error:"Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.",fallbackName:s};const a=String(t??"");return a.trim()?a.length>Ha?{ok:!1,error:"That skill file is larger than 256 KB; trim it before importing.",fallbackName:s}:{ok:!0,error:"",fallbackName:s}:{ok:!1,error:"That skill file is empty.",fallbackName:s}}const le={businesses:50,experts:200,schedules:200,decisions:500,records:2e3,kpis:200,updates:500,workflows:200,triggers:200,audit:1e3};let mn=0;function Js(e="ops"){const t=globalThis.crypto;return t?.randomUUID?`${e}-${t.randomUUID()}`:(mn+=1,`${e}-${Date.now().toString(36)}-${mn.toString(36)}-${Math.floor(Math.random()*1e9).toString(36)}`)}function Un(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||""}catch{return""}}function Qs(){return{autonomy:"manual",killSwitch:!1,notifications:!0,timezone:Un(),missedPolicy:"skip",heartbeatMinutes:30,qualityMaxRework:2}}function za(e=Date.now()){return{version:1,businesses:[],experts:[],schedules:[],decisions:[],records:[],kpis:[],updates:[],workflows:[],triggers:[],audit:[],settings:Qs()}}function me(e){return e&&typeof e=="object"&&!Array.isArray(e)?e:{}}function ye(e){return Array.isArray(e)?e:[]}function Tt(e,t){return typeof e=="string"?e.slice(0,t):""}function I(e,t){return Tt(e,t).trim()}function ft(e,t){return typeof e=="boolean"?e:t}function Re(e,t){return typeof e=="number"&&Number.isFinite(e)&&e>0?Math.floor(e):t}function ht(e){return typeof e=="number"&&Number.isFinite(e)&&e>0?Math.floor(e):null}function At(e,t){return typeof e=="number"&&Number.isFinite(e)?e:t}function gt(e,t,s=512){const n=[];for(const a of ye(e)){const r=I(a,s);if(r&&!n.includes(r)&&n.push(r),n.length>=t)break}return n}function Ie(e,t){return I(e,128)||Js(t)}function Me(e,t,s=!1){const n=new Set,a=[];for(const r of e)n.has(r.id)||(n.add(r.id),a.push(r));return s?a.slice(-t):a.slice(0,t)}function qs(e){const t=I(e,64);if(!t)return"";try{return new Intl.DateTimeFormat("en-US",{timeZone:t}),t}catch{return""}}function _n(e){const t=I(e,8).match(/^(\d{1,2}):(\d{2})$/);if(!t)return"09:00";const s=Number(t[1]),n=Number(t[2]);return s>23||n>59?"09:00":`${String(s).padStart(2,"0")}:${String(n).padStart(2,"0")}`}function fn(e,t){return e==="run"||e==="skip"?e:t}function Ga(e){switch(e){case"pending":case"running":case"done":case"failed":case"blocked":case"cancelled":return e;case"completed":case"complete":case"success":return"done";case"canceled":return"cancelled";default:return"pending"}}function Va(e){switch(e){case"low":case"normal":case"high":case"urgent":return e;case"medium":return"normal";case"critical":return"urgent";default:return"normal"}}function Ya(e,t=Date.now()){const s=me(e),n=Re(t,Date.now()),a=me(s.settings),r=Qs(),i={autonomy:a.autonomy==="off"||a.autonomy==="manual"||a.autonomy==="autopilot"?a.autonomy:r.autonomy,killSwitch:ft(a.killSwitch,r.killSwitch),notifications:ft(a.notifications,r.notifications),timezone:qs(a.timezone)||r.timezone,missedPolicy:fn(a.missedPolicy,r.missedPolicy),heartbeatMinutes:Math.min(1440,Math.max(5,Math.round(At(a.heartbeatMinutes,r.heartbeatMinutes)))),qualityMaxRework:Math.min(10,Math.max(0,Math.round(At(a.qualityMaxRework,r.qualityMaxRework))))},o=Me(ye(s.businesses).map($=>{const u=me($);return{id:Ie(u.id,"business"),name:I(u.name,200)||"Untitled business",logo:Tt(u.logo,1e5),createdAtMs:Re(u.createdAtMs,n)}}),le.businesses),p=Me(ye(s.experts).map($=>{const u=me($),M=ft(u.paused,!1),N=I(u.title,200);return{id:Ie(u.id,"expert"),name:I(u.name,200)||N||"Untitled expert",title:N,icon:I(u.icon,32),accountId:I(u.accountId,128),responsibility:I(u.responsibility,2e3),skillIds:gt(u.skillIds,32,128),department:I(u.department,120),businessIds:gt(u.businessIds,le.businesses,128),shared:ft(u.shared,!1),paused:M,pauseReason:M?I(u.pauseReason,1e3):"",pausedAtMs:M?Re(u.pausedAtMs,n):null,memory:Tt(u.memory,2e4),permissions:gt(u.permissions,32,128),role:u.role==="integrator"||u.role==="coordinator"?u.role:"worker",createdAtMs:Re(u.createdAtMs,n)}}),le.experts),c=Me(ye(s.schedules).map($=>{const u=me($),M=u.cadence==="weekly"||u.cadence==="once"?u.cadence:"daily",N=At(u.weekday,-1);return{id:Ie(u.id,"schedule"),title:I(u.title,300)||"Untitled schedule",instructions:I(u.instructions,2e4),expertId:I(u.expertId,128),businessId:I(u.businessId,128),cadence:M,time:_n(u.time),weekday:M==="weekly"&&N>=0&&N<=6?Math.floor(N):null,timezone:qs(u.timezone),enabled:ft(u.enabled,!0),lastRunMs:ht(u.lastRunMs),nextRunMs:ht(u.nextRunMs),lastResult:Tt(u.lastResult,4e3),missedPolicy:fn(u.missedPolicy,i.missedPolicy)}}),le.schedules),m=Me(ye(s.decisions).map($=>{const u=me($),M=u.status==="approved"||u.status==="rejected"?u.status:"pending";return{id:Ie(u.id,"decision"),title:I(u.title,300)||"Untitled decision",detail:I(u.detail,1e4),options:gt(u.options,12,1e3),recommendation:I(u.recommendation,2e3),expertId:I(u.expertId,128),businessId:I(u.businessId,128),status:M,exactPreview:Tt(u.exactPreview,2e4),createdAtMs:Re(u.createdAtMs,n),decidedAtMs:M==="pending"?null:ht(u.decidedAtMs),expiresAtMs:ht(u.expiresAtMs)}}),le.decisions,!0),g=Me(ye(s.records).map($=>{const u=me($),M=Ga(u.status);return{id:Ie(u.id,"record"),taskId:I(u.taskId,128),projectId:I(u.projectId,128),title:I(u.title,300)||"Untitled task",expertId:I(u.expertId,128),accountId:I(u.accountId,128),businessId:I(u.businessId,128),status:M,createdAtMs:Re(u.createdAtMs,n),completedAtMs:ht(u.completedAtMs),priority:Va(u.priority),dueAtMs:ht(u.dueAtMs),acceptance:I(u.acceptance,4e3),attachments:gt(u.attachments,32,1e3),resultFile:I(u.resultFile,1e3)}}),le.records,!0),v=Me(ye(s.kpis).map($=>{const u=me($);return{id:Ie(u.id,"kpi"),name:I(u.name,200)||"Untitled KPI",target:At(u.target,0),current:At(u.current,0),unit:I(u.unit,32),businessId:I(u.businessId,128)}}),le.kpis),f=Me(ye(s.updates).map($=>{const u=me($);return{id:Ie(u.id,"update"),title:I(u.title,300)||"Untitled update",body:I(u.body,2e4),atMs:Re(u.atMs,n)}}),le.updates,!0),E=Me(ye(s.workflows).map($=>{const u=me($);return{id:Ie(u.id,"workflow"),name:I(u.name,200)||"Untitled workflow",description:I(u.description,2e3),steps:gt(u.steps,50,1e3)}}),le.workflows),C=Me(ye(s.triggers).map($=>{const u=me($);return{id:Ie(u.id,"trigger"),name:I(u.name,200)||"Untitled trigger",event:I(u.event,200),action:I(u.action,2e3),enabled:ft(u.enabled,!0)}}),le.triggers),j=Me(ye(s.audit).map($=>{const u=me($),M=I(u.action,200);return M?{id:Ie(u.id,"audit"),atMs:Re(u.atMs,n),actor:I(u.actor,200)||"system",action:M,detail:I(u.detail,2e3)}:null}).filter($=>$!==null),le.audit,!0);return{version:1,businesses:o,experts:p,schedules:c,decisions:m,records:g,kpis:v,updates:f,workflows:E,triggers:C,audit:j,settings:i}}const Ja=[{id:"chief-of-staff",name:"Chief of Staff",title:"Chief of Staff",responsibility:"Coordinates the expert team, breaks goals into tasks, tracks progress, and integrates everyone's work into one final result.",department:"Leadership",icon:"🧭",role:"coordinator"},{id:"operations-manager",name:"Operations Manager",title:"Operations Manager",responsibility:"Runs day-to-day operations: schedules, checklists, follow-ups, and making sure nothing falls through the cracks.",department:"Operations",icon:"⚙️",role:"worker"},{id:"marketing-strategist",name:"Marketing Strategist",title:"Marketing Strategist",responsibility:"Plans campaigns and positioning, chooses channels, and turns business goals into measurable marketing actions.",department:"Marketing",icon:"📣",role:"worker"},{id:"content-writer",name:"Content Writer",title:"Content Writer",responsibility:"Writes posts, scripts, emails, and landing-page copy in the brand voice, ready to publish.",department:"Marketing",icon:"✍️",role:"worker"},{id:"social-media-manager",name:"Social Media Manager",title:"Social Media Manager",responsibility:"Plans the content calendar, drafts captions and hooks, and reports what is working on each platform.",department:"Marketing",icon:"📱",role:"worker"},{id:"seo-specialist",name:"SEO Specialist",title:"SEO Specialist",responsibility:"Researches keywords, audits pages, and improves titles, structure, and internal links for search visibility.",department:"Marketing",icon:"🔍",role:"worker"},{id:"sales-lead",name:"Sales Lead",title:"Sales Lead",responsibility:"Qualifies leads, drafts outreach and follow-ups, prepares proposals, and keeps the pipeline moving.",department:"Sales",icon:"💼",role:"worker"},{id:"customer-support-lead",name:"Customer Support Lead",title:"Customer Support Lead",responsibility:"Drafts replies to customer questions, spots recurring issues, and keeps help content up to date.",department:"Support",icon:"🎧",role:"worker"},{id:"finance-analyst",name:"Finance Analyst",title:"Finance Analyst",responsibility:"Tracks income, expenses, and KPIs, flags unusual numbers, and prepares clear financial summaries.",department:"Finance",icon:"📊",role:"worker"},{id:"product-manager",name:"Product Manager",title:"Product Manager",responsibility:"Turns user needs into prioritized features, writes specs, and checks releases against acceptance criteria.",department:"Product",icon:"🧩",role:"worker"},{id:"research-analyst",name:"Research Analyst",title:"Research Analyst",responsibility:"Researches markets, competitors, and topics, then returns sourced summaries with clear conclusions.",department:"Research",icon:"🔬",role:"worker"},{id:"data-analyst",name:"Data Analyst",title:"Data Analyst",responsibility:"Analyzes numbers and trends, builds simple reports, and explains what the data means for decisions.",department:"Data",icon:"📈",role:"worker"},{id:"designer",name:"Designer",title:"Designer",responsibility:"Creates visual concepts, layouts, and brand assets, and reviews designs for consistency and clarity.",department:"Design",icon:"🎨",role:"worker"},{id:"engineering-lead",name:"Engineering Lead",title:"Engineering Lead",responsibility:"Plans technical work, reviews code and architecture, and breaks builds into safe, testable steps.",department:"Engineering",icon:"🛠️",role:"worker"},{id:"quality-reviewer",name:"Quality Reviewer",title:"Quality Reviewer",responsibility:"Checks finished work against the brief and acceptance criteria, and sends back specific fixes when it falls short.",department:"Operations",icon:"✅",role:"integrator"}],qn=[{id:"sales-offer-expert",name:"Sales & Offer Expert",title:"Sales & Offer Expert",department:"Sales",icon:"🏷️",role:"worker",responsibility:"Owns offers, pricing promotions and sales pushes: plans campaigns, checks margins, and reports what each offer actually sold."},{id:"pa-personal-assistant",name:"PA (Personal Assistant)",title:"PA (Personal Assistant)",department:"Leadership",icon:"🗂️",role:"coordinator",responsibility:"Personal assistant to the owner: daily briefings, reminders, inbox and calendar follow-ups, and chasing open items until they close."},{id:"pos-expert",name:"POS Expert",title:"POS Expert",department:"Operations",icon:"🧾",role:"worker",responsibility:"Keeps point-of-sale data clean: checks orders, payments and stock entries for mismatches and reports fixes needed."},{id:"seo-expert",name:"SEO Expert",title:"SEO Expert",department:"Marketing",icon:"🔍",role:"worker",responsibility:"Owns search visibility: keyword research, product and collection page optimisation, titles, structure and internal links."},{id:"ads-expert",name:"Ads Expert",title:"Ads Expert",department:"Marketing",icon:"📣",role:"worker",responsibility:"Runs paid ads: campaign setup, budgets, creative testing, and reporting cost per result with clear next actions."},{id:"tracking-expert",name:"Tracking Expert",title:"Tracking Expert",department:"Data",icon:"🎯",role:"worker",responsibility:"Owns analytics and conversion tracking: pixels, events and server-side tracking, verifying every key event fires correctly."},{id:"daily-audit-expert",name:"Daily Audit Expert",title:"Daily Audit Expert",department:"Operations",icon:"✅",role:"integrator",responsibility:"Runs the daily audit: yesterday's sales, orders, ads and issues in one short report with anything abnormal flagged first."},{id:"customer-care-expert",name:"Customer Care Expert",title:"Customer Care Expert",department:"Support",icon:"🎧",role:"worker",responsibility:"Handles customer questions and comments: drafts replies, spots recurring complaints, and escalates urgent cases fast."},{id:"hr-expert",name:"HR Expert",title:"HR Expert",department:"People",icon:"👥",role:"worker",responsibility:"Supports hiring and people operations: job posts, candidate screening summaries, attendance and team follow-ups."},{id:"shopify-store-expert",name:"Shopify Store Expert",title:"Shopify Store Expert",department:"Store",icon:"🛍️",role:"worker",responsibility:"Owns the Shopify store: product uploads, stock and price checks, collections, and keeping listings complete and accurate."},{id:"creative-expert",name:"Creative Expert",title:"Creative Expert",department:"Design",icon:"🎨",role:"worker",responsibility:"Produces ad and product creative: concepts, copy, image briefs and variations, then reviews what performs best."},{id:"ui-ux-expert",name:"UI/UX Expert",title:"UI/UX Expert",department:"Design",icon:"🧩",role:"worker",responsibility:"Improves store and page experience: layout, clarity, mobile usability and checkout friction, with concrete fix lists."},{id:"automation-expert",name:"Automation Expert",title:"Automation Expert",department:"Engineering",icon:"🤖",role:"worker",responsibility:"Builds and maintains automations: order flows, notifications, reports and repetitive tasks turned into reliable systems."},{id:"website-hosting-expert",name:"Website & Hosting Expert",title:"Website & Hosting Expert",department:"Engineering",icon:"🌐",role:"worker",responsibility:"Keeps websites and hosting healthy: uptime, speed, domains, SSL and backups, with issues reported before customers notice."},{id:"cro-expert",name:"CRO Expert",title:"CRO Expert",department:"Marketing",icon:"📈",role:"integrator",responsibility:"Owns conversion rate optimisation: funnel analysis, A/B test ideas, landing page improvements and measured results."}];function Qa(e){const t=new Set;for(const s of e)s.name?.trim()&&t.add(s.name.trim().toLowerCase()),s.title?.trim()&&t.add(s.title.trim().toLowerCase());return qn.filter(s=>!t.has(s.name.toLowerCase())&&!t.has(s.title.toLowerCase()))}const Xa=[{id:"daily-operations-brief",name:"Daily operations brief",description:"Start the day with priorities, blockers, and yesterday's results in one brief.",steps:["Collect yesterday's completed and failed task records","List today's due tasks and pending decisions","Flag overdue items and paused experts","Summarize into one short brief with the top 3 priorities"]},{id:"content-production",name:"Content production",description:"Take one content idea from research to a publish-ready draft.",steps:["Research the topic and competing content","Draft an outline and get it approved","Write the full draft in the brand voice","Review for quality, facts, and SEO","Prepare the publish pack: title, description, and tags"]},{id:"lead-follow-up",name:"Lead follow-up",description:"Keep every new lead answered and moving through the pipeline.",steps:["Qualify the lead and note their need and budget signals","Draft a personalized first reply for approval","Schedule follow-ups until they reply or opt out","Summarize the outcome and next step in the record"]},{id:"product-launch",name:"Product launch",description:"Coordinate marketing, content, and support around a launch date.",steps:["Define the launch goal, audience, and date","Prepare announcement copy and visuals","Draft support answers for expected questions","Publish and monitor responses on launch day","Report results against the launch KPIs"]},{id:"weekly-review",name:"Weekly review",description:"Review the week: completion, KPIs, decisions, and next week's plan.",steps:["Compute task completion per expert for the week","Compare KPIs against their targets","List decisions still pending and why","Propose next week's priorities and schedule changes"]},{id:"customer-support-triage",name:"Customer support triage",description:"Sort incoming questions and draft replies for approval.",steps:["Group new questions by topic and urgency","Draft a reply for each group using past answers","Escalate anything sensitive as a pending decision","Note recurring issues for the product team"]}];function as(e,t,s){return!(t!==void 0&&e<t||s!==void 0&&e>s)}function Fn(e,t,s,n,a){let r,i,o;typeof s=="number"?(i=s,o=n):(r=s,i=n,o=a);const p=typeof t=="string"?t:t.id,c=typeof t=="string"?e.experts.find(f=>f.id===p)?.accountId??"":t.accountId;let m=0,g=0;const v=new Set;for(const f of e.records)(f.expertId===p||!f.expertId&&c!==""&&f.accountId===c)&&(f.taskId&&v.add(f.taskId),as(f.completedAtMs??f.createdAtMs,i,o)&&(g+=1,f.status==="done"&&(m+=1)));if(r&&c)for(const f of r)for(const E of f.tasks)E.assigneeAccountId===c&&(v.has(E.id)||(g+=1,E.status==="done"&&(m+=1)));return{done:m,total:g,percent:g===0?null:Math.round(m/g*100)}}function Za(e,t,s){const n=typeof t=="string"?t:t.id,a=typeof t=="string"?e.experts.find(c=>c.id===n)?.accountId??"":t.accountId,r=[],i=new Set;for(const c of e.records)(c.expertId===n||!c.expertId&&a!==""&&c.accountId===a)&&(c.taskId&&i.add(c.taskId),(c.status==="running"||c.status==="pending")&&r.push({title:c.title||"Untitled task",status:c.status,atMs:c.createdAtMs}));if(s&&a)for(const c of s)for(const m of c.tasks)m.assigneeAccountId===a&&(i.has(m.id)||(m.status==="running"||m.status==="pending")&&r.push({title:m.title||"Untitled task",status:m.status,atMs:c.updatedAtMs??c.createdAtMs??0}));if(!r.length)return null;r.sort((c,m)=>c.status===m.status?m.atMs-c.atMs:c.status==="running"?-1:1);const{title:o,status:p}=r[0];return{title:o,status:p}}function ei(e,t=Date.now()){const s=new Date(t),n=new Date(s.getFullYear(),s.getMonth(),s.getDate()).getTime(),a=1440*60*1e3;switch(e){case"today":return{fromMs:n,toMs:t,label:"Today"};case"yesterday":return{fromMs:n-a,toMs:n-1,label:"Yesterday"};case"last7":case"7d":return{fromMs:t-7*a,toMs:t,label:"Last 7 days"};case"last30":case"30d":return{fromMs:t-30*a,toMs:t,label:"Last 30 days"};case"last90":case"90d":return{fromMs:t-90*a,toMs:t,label:"Last 90 days"};case"thisWeek":case"week":{const r=(s.getDay()+6)%7;return{fromMs:n-r*a,toMs:t,label:"This week"}}case"thisMonth":case"month":return{fromMs:new Date(s.getFullYear(),s.getMonth(),1).getTime(),toMs:t,label:"This month"};case"thisYear":return{fromMs:new Date(s.getFullYear(),0,1).getTime(),toMs:t,label:"This year"};case"all":default:return{fromMs:0,toMs:t,label:"All time"}}}function Hn(e,t){const s=new Intl.DateTimeFormat("en-US",{timeZone:t,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(e)),n=o=>Number(s.find(p=>p.type===o)?.value??0),a=n("year"),r=n("month"),i=n("day");return{year:a,month:r,day:i,hour:n("hour")%24,minute:n("minute"),second:n("second"),weekday:new Date(Date.UTC(a,r-1,i)).getUTCDay()}}function hn(e,t){const s=Hn(e,t);return Date.UTC(s.year,s.month-1,s.day,s.hour,s.minute,s.second)-Math.floor(e/1e3)*1e3}function Ps(e,t,s,n,a,r){const i=Date.UTC(e,t-1,s,n,a);let o=i-hn(i,r);const p=i-hn(o,r);return p!==o&&(o=p),o}function gn(e,t,s,n){const a=new Date(Date.UTC(e,t-1,s+n));return{year:a.getUTCFullYear(),month:a.getUTCMonth()+1,day:a.getUTCDate()}}function ti(e,t=Date.now()){if(e.cadence==="once"&&e.nextRunMs!==null&&e.nextRunMs!==void 0&&e.nextRunMs>t)return e.nextRunMs;const s=qs(e.timezone)||Un()||"UTC",[n,a]=_n(e.time).split(":").map(Number),r=Hn(t,s);if(e.cadence==="weekly"){const p=e.weekday!==null&&e.weekday!==void 0&&e.weekday>=0&&e.weekday<=6?Math.floor(e.weekday):r.weekday;for(let c=0;c<=7;c+=1){if((r.weekday+c)%7!==p)continue;const m=gn(r.year,r.month,r.day,c),g=Ps(m.year,m.month,m.day,n,a,s);if(g>t)return g}return null}const i=Ps(r.year,r.month,r.day,n,a,s);if(i>t)return i;if(e.cadence==="once")return null;const o=gn(r.year,r.month,r.day,1);return Ps(o.year,o.month,o.day,n,a,s)}function Wn(e,t=Date.now()){return e.schedules.filter(s=>s.enabled&&s.nextRunMs!==null&&s.nextRunMs<=t).sort((s,n)=>(s.nextRunMs??0)-(n.nextRunMs??0))}function si(e,t,s,n,a=Date.now()){const r={id:Js("audit"),atMs:Re(a,Date.now()),actor:t.trim().slice(0,200)||"system",action:s.trim().slice(0,200)||"event",detail:n.trim().slice(0,2e3)};return{...e,audit:[...e.audit,r].slice(-le.audit)}}function ni(e,t={}){const s=(t.query??"").trim().toLowerCase(),n=(t.department??"").trim().toLowerCase(),a=e.experts.filter(i=>!(t.businessId&&!i.shared&&!i.businessIds.includes(t.businessId)||t.status==="active"&&i.paused||t.status==="paused"&&!i.paused||t.status==="shared"&&!i.shared||n&&i.department.toLowerCase()!==n||s&&!`${i.name} ${i.title} ${i.department} ${i.responsibility}`.toLowerCase().includes(s))),r=(i,o)=>i.localeCompare(o,"en");switch(t.sort??"name"){case"title":a.sort((i,o)=>r(i.title||i.name,o.title||o.name));break;case"department":a.sort((i,o)=>r(i.department,o.department)||r(i.name,o.name));break;case"newest":a.sort((i,o)=>o.createdAtMs-i.createdAtMs);break;case"oldest":a.sort((i,o)=>i.createdAtMs-o.createdAtMs);break;case"name":default:a.sort((i,o)=>r(i.name,o.name));break}return a}function ai(e,t){const s=t&&!Array.isArray(t)?t:void 0,n=Array.isArray(t)?t:s?.accounts,a=s?.nowMs??Date.now(),r=[],i=[];e.settings.killSwitch&&r.push("Kill switch is on; automated work is stopped."),e.experts.length===0&&i.push("No experts yet. Add an expert to start delegating work.");const o=n?new Map(n.map(f=>[f.id,f])):null;for(const f of e.experts){if(f.paused){i.push(`${f.name} is paused${f.pauseReason?`: ${f.pauseReason}`:"."}`);continue}if(!f.accountId){i.push(`${f.name} has no account assigned.`);continue}if(o){const E=o.get(f.accountId);E?E.authState==="logged_out"&&i.push(`${f.name}'s account is signed out.`):r.push(`${f.name}'s account no longer exists.`)}}const p=e.decisions.filter(f=>f.status==="pending");p.length>0&&i.push(`${p.length} decision${p.length===1?"":"s"} waiting for approval.`);const c=p.filter(f=>f.expiresAtMs!==null&&f.expiresAtMs<a);c.length>0&&i.push(`${c.length} pending decision(s) have expired.`);const m=e.records.filter(f=>f.dueAtMs!==null&&f.dueAtMs<a&&f.status!=="done"&&f.status!=="cancelled");m.length>0&&i.push(`${m.length} task(s) are overdue.`);const g=e.records.filter(f=>f.status==="failed");g.length>0&&i.push(`${g.length} task(s) failed and may need a retry.`);const v=Wn(e,a).filter(f=>f.nextRunMs!==null&&f.nextRunMs<a-6e4);return v.length>0&&!e.settings.killSwitch&&i.push(`${v.length} schedule(s) are due to run.`),r.length>0?{level:"critical",label:e.settings.killSwitch?"Paused by kill switch":"Critical",reasons:[...r,...i]}:i.length>0?{level:"warning",label:"Needs attention",reasons:i}:{level:"healthy",label:"Healthy",reasons:[]}}function at(e){return e===null?"":new Date(e).toISOString()}function fe(e){return e.replace(/\|/g,"\\|").replace(/\r?\n/g," ").trim()}function ii(e){return/[",\r\n]/.test(e)?`"${e.replace(/"/g,'""')}"`:e}function ri(e,t,s,n="md"){const a=f=>e.experts.find(E=>E.id===f)?.name??f,r=f=>e.businesses.find(E=>E.id===f)?.name??f,i=e.records.filter(f=>as(f.completedAtMs??f.createdAtMs,t,s)).sort((f,E)=>f.createdAtMs-E.createdAtMs);if(n==="csv"){const f=["created_at","completed_at","title","expert","business","status","priority","due_at","result_file"],E=i.map(C=>[at(C.createdAtMs),at(C.completedAtMs),C.title,C.expertId?a(C.expertId):C.accountId,C.businessId?r(C.businessId):"",C.status,C.priority,at(C.dueAtMs),C.resultFile].map(ii).join(","));return[f.join(","),...E].join(`
`)+`
`}const o=i.filter(f=>f.status==="done").length,p=i.filter(f=>f.status==="failed").length,c=e.decisions.filter(f=>as(f.createdAtMs,t,s)),m=e.decisions.filter(f=>f.status==="pending").length,g=e.updates.filter(f=>as(f.atMs,t,s)).sort((f,E)=>E.atMs-f.atMs),v=["# Muse Network operations report","",`Range: ${at(t)} to ${at(s)}`,"","## Summary","",`- Businesses: ${e.businesses.length}`,`- Experts: ${e.experts.length} (${e.experts.filter(f=>f.paused).length} paused)`,`- Tasks in range: ${i.length} (${o} done, ${p} failed)`,`- Decisions in range: ${c.length} (${m} pending overall)`,`- Autonomy: ${e.settings.autonomy}${e.settings.killSwitch?" (kill switch ON)":""}`,"","## Expert completion",""];if(e.experts.length===0)v.push("No experts yet.","");else{v.push("| Expert | Department | Done | Total | Completion |","| --- | --- | ---: | ---: | ---: |");for(const f of e.experts){const E=Fn(e,f,null,t,s);v.push(`| ${fe(f.name)} | ${fe(f.department)} | ${E.done} | ${E.total} | ${E.percent===null?"No data":`${E.percent}%`} |`)}v.push("")}if(v.push("## Tasks",""),i.length===0)v.push("No tasks in this range.","");else{v.push("| Created | Title | Expert | Business | Status | Priority |","| --- | --- | --- | --- | --- | --- |");for(const f of i)v.push(`| ${at(f.createdAtMs)} | ${fe(f.title)} | ${fe(f.expertId?a(f.expertId):f.accountId)} | ${fe(f.businessId?r(f.businessId):"")} | ${f.status} | ${f.priority} |`);v.push("")}if(v.push("## Decisions",""),c.length===0)v.push("No decisions in this range.","");else{for(const f of c)v.push(`- [${f.status}] ${fe(f.title)}${f.recommendation?` — recommended: ${fe(f.recommendation)}`:""}`);v.push("")}if(v.push("## KPIs",""),e.kpis.length===0)v.push("No KPIs yet.","");else{v.push("| KPI | Business | Current | Target | Unit |","| --- | --- | ---: | ---: | --- |");for(const f of e.kpis)v.push(`| ${fe(f.name)} | ${fe(f.businessId?r(f.businessId):"")} | ${f.current} | ${f.target} | ${fe(f.unit)} |`);v.push("")}if(v.push("## Schedules",""),e.schedules.length===0)v.push("No schedules yet.","");else{for(const f of e.schedules)v.push(`- ${fe(f.title)}: ${f.cadence} at ${f.time}${f.timezone?` (${f.timezone})`:""}, ${f.enabled?"enabled":"disabled"}, next run ${at(f.nextRunMs)||"not set"}`);v.push("")}if(v.push("## Updates",""),g.length===0)v.push("No updates in this range.","");else for(const f of g)v.push(`### ${fe(f.title)}`,"",f.body,"");return v.join(`
`)}const oi=Object.freeze(Object.defineProperty({__proto__:null,BUSINESS_TEAM_TEMPLATES:qn,EXPERT_TEMPLATES:Ja,NETWORK_OPS_CAPS:le,WORKFLOW_TEMPLATES:Xa,addAudit:si,completionForExpert:Fn,computeNextRun:ti,createNetworkOpsState:za,currentTaskForExpert:Za,dateRangePreset:ei,defaultOpsSettings:Qs,dueSchedules:Wn,exportOpsReport:ri,filterExperts:ni,missingBusinessTeamTemplates:Qa,newOpsId:Js,normalizeNetworkOpsState:Ya,opsHealth:ai},Symbol.toStringTag,{value:"Module"}));function Ee(e){const t=(e||"M").trim();return(Array.from(t)[0]??"").toUpperCase()}const li="Waiting for response…";function ci(e){return e.content?{text:e.content,isSystemText:!1}:e.error?{text:e.error,isSystemText:!0}:e.status==="pending"?{text:li,isSystemText:!0}:{text:"",isSystemText:!1}}const Kn="muse_mobile_last_account_v1",zn="https://github.com/shantoaitools/muse-manager",di='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13v3.16c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>';let y=null,Y={connected:!1,hostOnline:!1,latencyMs:null,error:null},B=null,w="account_chat",h=null,ae=null,W=!1,J=!1,Fs=!1,$e=!1,lt=!1,ge=new Map,Mt=new Map,Es=new Map,is=new Map,St=null,jt=!1,Ct=!1,bt=0,Lt=null,H=null,Pt="native",je=!1,Rt=0,yt=0,ms="";function fs(){Rt+=1,yt+=1,H=null,$e=!1,je=!1}let Xs=new Map,Dt=new Map,Kt=new Map,ze=!1,hs=null,Ds=null,Os=null,he="",zt="",rt="",Le=[],Ye=null,se=!1,ee=null,Je=null,rs=!1,Gn=0,os=0,Ss="",ne=!1,Gt=!1,Pe=!1,Qe=!1,O=[],xs="",te=[],Q=[],gs=!1,Hs=!1,Ot="",T=null,Ut=!1,S="",q=!1,bn=0,bs=0,_t=null,ls=!1,cs=0,U=null,D=null,ke="",be=null,De=[],Is="",kt=!1,Xe="projects",Ge=null,Z="",wt="all",$t="",Be="";function l(e){return String(e??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;")}function vs(e){const t=String(e||"").trim();return/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(t)?t:""}function Ws(e){const t=String(e||"").trim();return/^https?:\/\/[^\s"'<>]+$/i.test(t)?t:vs(t)}function vn(e){const t=String(e||"").trim();return!t||/[<>;{}()\\]|url\s*\(|expression\s*\(/i.test(t)?"":t.slice(0,64)}function yn(e,t){const s=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"");try{const a=new DOMParser().parseFromString(s,"text/html");return a.querySelectorAll("script, iframe, object, embed, applet, frame, frameset, meta[http-equiv], base").forEach(r=>r.remove()),a.querySelectorAll("*").forEach(r=>{for(const i of Array.from(r.attributes)){const o=i.name.toLowerCase(),p=i.value.trim();(o.startsWith("on")||o==="srcdoc"||(o==="href"||o==="src"||o==="action"||o==="formaction"||o==="xlink:href")&&/^(?:javascript|vbscript|data:text\/html):/i.test(p.replace(/[\s\u0000-\u001f]+/g,"")))&&r.removeAttribute(i.name)}}),t?`<!doctype html>
${a.documentElement.outerHTML}`:a.body.innerHTML}catch{return l(s)}}function ui(){const e=new Uint8Array(12);return typeof crypto<"u"&&crypto.getRandomValues&&crypto.getRandomValues(e),Array.from(e,t=>t.toString(16).padStart(2,"0")).join("")||String(Date.now())}function pt(e){const t=String(e||"").replace(/\[\[hatch_widget:[^\]]+\]\]/gi,"").trim(),s=[],n=r=>{const i=s.length;return s.push(r),`\0HOLD${i}\0`};let a=l(t);return a=a.replace(/```([\s\S]*?)```/g,(r,i)=>n(`<pre><code>${i.trim()}</code></pre>`)),a=a.replace(/`([^`\n]+)`/g,(r,i)=>n(`<code>${i}</code>`)),a=a.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s<>"')]+)\)/g,(r,i,o)=>n(`<a href="${o}" target="_blank" rel="noopener noreferrer">${i}</a>`)),a=a.replace(/\*\*([^*\n]+)\*\*/g,"<strong>$1</strong>"),a=a.replace(/(https?:\/\/[^\s<>"')]+)/g,'<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'),a.replace(/\u0000HOLD(\d+)\u0000/g,(r,i)=>s[Number(i)]??"")}function Vn(e,t){if(!e)return"";const s=String(t||"").trim().slice(0,220);return`<div class="approval-banner">
    <div class="approval-info">
      <div class="approval-title">⚠️ This account has a tool approval awaiting confirmation</div>
      ${s?`<div class="approval-detail">${l(s)}</div>`:""}
    </div>
    <div class="approval-actions">
      <button class="btn sm" id="btn-deny-pending">Deny</button>
      <button class="btn sm primary" id="btn-approve-pending">Allow</button>
    </div>
  </div>`}async function pi(e){return new Promise(t=>{const s=new FileReader;s.onerror=()=>t(null),s.onload=()=>{const n=new Image;n.onerror=()=>t(null),n.onload=()=>{try{const r=Math.min(1,1200/Math.max(n.width||1,n.height||1)),i=Math.max(1,Math.round((n.width||1)*r)),o=Math.max(1,Math.round((n.height||1)*r)),p=document.createElement("canvas");p.width=i,p.height=o;const c=p.getContext("2d");if(!c){t(null);return}c.drawImage(n,0,0,i,o);const m=p.toDataURL("image/jpeg",.8);if(!m||!m.startsWith("data:image/")){t(null);return}t({id:`mob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`,name:(e.name||"photo.jpg").replace(/\.[^.]+$/,"")+".jpg",mimeType:"image/jpeg",dataUrl:m})}catch{t(null)}},n.src=String(s.result||"")},s.readAsDataURL(e)})}function b(e,t=2200){hs=e,kn(),Ds&&window.clearTimeout(Ds),Ds=window.setTimeout(()=>{hs=null,kn()},t)}function kn(){let e=document.getElementById("muse-mobile-toast");if(!hs){e?.remove();return}e||(e=document.createElement("div"),e.id="muse-mobile-toast",e.className="toast",document.body.appendChild(e)),e.textContent=hs}function mi(e){try{localStorage.setItem(Kn,e)}catch{}}function fi(){try{return localStorage.getItem(Kn)}catch{return null}}function Ms(){return[...B?.accounts??[]].sort((t,s)=>+!!s.pinned-+!!t.pinned)}function ct(){const e=Ms();if(e.length===0){h=null;return}if(h&&e.some(s=>s.id===h))return;const t=fi();if(t&&e.some(s=>s.id===t)){h=t;return}if(B?.activeAccountId&&e.some(s=>s.id===B.activeAccountId)){h=B.activeAccountId;return}h=e[0].id}function xt(){return y?Y.connected&&Y.hostOnline?"ok":Y.connected?"warn":"err":""}function tt(e){return e.botState==="needs_auth"?"warn":e.botState==="working"?"working":e.authState==="authenticated"?"ok":e.authState==="logged_out"?"err":""}function Xt(e){const t=e.quotaDetail;if(t){const n=t.planUsedPercent??e.quotaPercent??0;return n>=99&&t.extraLabel?{pct:t.extraUsedPercent??0,label:`Base full · Extra ${t.extraUsedPercent??0}%`,isExtra:!0}:{pct:n,label:`${t.planLabel||"Base"} ${n}%`,isExtra:!1}}const s=e.quotaPercent??0;return{pct:s,label:e.quotaText||(e.quotaPercent!=null?`Used ${s}%`:"Online"),isExtra:!1}}function Ke(e){e.style.height="auto",e.style.height=`${Math.min(118,Math.max(32,e.scrollHeight))}px`}function Yn(e){const t=ge.get(e.id),s=Dt.get(e.id),n=[...t?.messages??[]];s&&Date.now()-s.atMs<45e3&&(n.some(v=>v.role==="user"&&v.content.trim()===s.text.trim())||n.push({role:"user",content:s.text}));const a=!!(t?.isGenerating||e.botState==="working"),r=!!(t?.hasPendingApproval||e.botState==="needs_auth"),i=String(t?.approvalDetail||"").trim(),o=n.map(g=>`${g.images?.length||0}:${g.videos?.length||0}:${g.audios?.length||0}/${g.audios?.filter(v=>!!v.url).length||0}:${g.cards?.length||0}:${g.options?.length||0}:${g.links?.length||0}`).join(","),p=`${e.id}|${a?1:0}|${r?1:0}|${i.slice(0,40)}|${n.length}|${o}|${n[n.length-1]?.content.slice(-80)||""}|${t?1:0}`;if(!t&&n.length===0)return{fp:p,isWorking:a,needsApproval:r,approvalDetail:i,html:`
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
          </div>`+n.map((g,v)=>{const E=(v>0?n[v-1].role:null)!==g.role,C=Array.isArray(g.images)&&g.images.length>0?`<div class="msg-imgs">${g.images.map(L=>Ws(L)).filter(Boolean).map(L=>`<img class="msg-img" src="${l(L)}" alt="" loading="lazy" />`).join("")}</div>`:"",j=Array.isArray(g.videos)&&g.videos.length>0?`<div class="msg-videos">${g.videos.map(L=>{const xe=Ws(L.poster),He=L.url&&/^https?:\/\/[^\s"'<>]+$/i.test(L.url)?L.url:"";return He?`<div class="msg-video-card"><video class="msg-video" controls playsinline preload="metadata"${xe?` poster="${l(xe)}"`:""} src="${l(He)}"></video></div>`:`<div class="msg-video-card">${xe?`<img class="msg-img" src="${l(xe)}" alt="" loading="lazy" />`:""}<div class="msg-video-badge">🎬 Video generated · view or download the original on your computer</div></div>`}).join("")}</div>`:"",$=Array.isArray(g.audios)&&g.audios.length>0?`<div class="msg-audios">${g.audios.map(L=>{const xe=L.url&&(/^https?:\/\/[^\s"'<>]+$/i.test(L.url)||/^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.=_-]+)*;base64,[A-Za-z0-9+/=]+$/i.test(L.url))?L.url:"",He=L.durationSec&&L.durationSec>0?`${L.durationSec}"`:"";return xe?`<div class="msg-audio-card"><audio class="msg-audio" controls preload="metadata" src="${l(xe)}"></audio></div>`:`<div class="msg-audio-card fallback"><span class="msg-audio-wave">${ln}</span><span>Voice message${He?` · ${He}`:""} · Listen on desktop</span></div>`}).join("")}</div>`:"",u=Array.isArray(g.links)&&g.links.length>0?`<div class="msg-links">${g.links.filter(L=>L&&typeof L.url=="string"&&/^https?:\/\/[^\s"'<>]+$/i.test(L.url)).map(L=>`<a class="msg-link-chip" href="${l(L.url)}" target="_blank" rel="noopener noreferrer">🔗 ${l(L.label||L.url)}</a>`).join("")}</div>`:"",M=Array.isArray(g.cards)&&g.cards.length>0?`<div class="msg-cards">${g.cards.map(L=>{const xe=L.kind==="space",He=l(L.badge||(xe?"Space":"FILE")),Ma=L.href&&/^https?:\/\/[^\s"'<>]+$/i.test(L.href)?L.href:"",dn=L.subtitle?`<div class="msg-card-sub">${l(L.subtitle)}</div>`:"";return xe?`<button type="button" class="msg-rich-card is-space" data-relay-open-space-href="${l(Ma)}" data-relay-open-space-title="${l(L.title)}"><span class="msg-card-badge space">${He}</span><span class="msg-card-body"><span class="msg-card-title">${l(L.title)}</span>${dn}</span><span class="msg-card-arrow">›</span></button>`:`<div class="msg-rich-card is-file"><span class="msg-card-badge file">${He}</span><span class="msg-card-body"><span class="msg-card-title">${l(L.title)}</span>${dn}</span></div>`}).join("")}</div>`:"",N=g.role==="assistant"&&Array.isArray(g.options)&&g.options.length>0?`<div class="msg-options">${g.options.map(L=>`<button type="button" class="msg-option-pill" data-relay-option="${l(L)}">${l(L)}</button>`).join("")}</div>`:"",ve=g.content?pt(g.content):"",Se=g.role==="user"?"user":"assistant",mt=E?Se==="assistant"?`<div class="msg-sender">
                    <span class="msg-mini-av">${e.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l(Ee(e.alias))}</span>
                    <span>${l(e.alias)}</span>
                  </div>`:'<div class="msg-sender user-side"><span>Me</span></div>':"";return`
            <div class="msg-row ${Se}">
              ${mt}
              <div class="bubble">${ve}${C}${j}${$}${M}${u}${N}</div>
            </div>
          `}).join("");return{fp:p,isWorking:a,needsApproval:r,approvalDetail:i,html:c+(a?`<div class="msg-row assistant">
        <div class="bubble" style="display:inline-flex;align-items:center;gap:9px;color:var(--text-muted)">
          <span class="typing-dots"><i></i><i></i><i></i></span>
          <span style="font-size:13.5px">Muse is thinking…</span>
          <button class="btn-stop-gen" id="btn-stop-generation" type="button">■ Stop</button>
        </div>
      </div>`:"")}}function Jn(e){const t=e?.messages??[],s=t[t.length-1],n=`${e?.id||""}|${t.length}|${s?.status||""}|${s?.content.slice(-80)||""}`;if(t.length===0)return{fp:n,html:'<div class="empty-state">No group messages yet; @mention a member below or just send</div>'};const a=t.map(r=>{const i=r.role==="user",o=r.status==="streaming"||r.status==="pending"?'<span class="badge working"><span class="pulse-dot"></span>Replying</span>':r.status==="error"||r.status==="needs_auth"?`<span class="badge err">${r.status==="needs_auth"?"Needs Approval":"Failed"}</span>`:"",p=ci(r);return`
        <div class="msg-row ${i?"user":"assistant"}">
          ${i?"":`<div class="msg-sender">${l(r.senderName)} ${o}</div>`}
          <div class="bubble">${pt(p.text)}</div>
        </div>
      `}).join("");return{fp:n,html:a}}function re(){const e=y?Y.hostOnline?`${y.config.mode==="relay"?"E2EE":"LAN"}${Y.latencyMs!=null?` · ${Y.latencyMs}ms`:""}`:Y.error?"Reconnecting":"Connecting":"Mobile Relay";return`
    <div class="brand-bar">
      <div class="brand-bar-left">
        <img class="brand-mini-ico" src="./icon-192.png" alt="" />
        <span class="brand-title">Muse Manager</span>
      </div>
      <div class="brand-bar-right">
        ${y?`<button class="brand-status-pill ${w==="relay_settings"?"active":""}" id="btn-open-relay-settings" title="Mobile Relay connection settings" aria-label="Relay connection settings">
                <span class="conn-dot ${xt()}"></span>
                <span id="brand-status-text">${l(e)}</span>
              </button>`:`<span class="brand-status-pill">
                <span class="conn-dot ${xt()}"></span>
                <span>${l(e)}</span>
              </span>`}
        <a class="brand-gh-link" href="${zn}" target="_blank" rel="noopener noreferrer" title="Muse Manager GitHub" aria-label="GitHub open-source repo">
          ${di}
        </a>
      </div>
    </div>
  `}function de(){if(!y)return"";const e=B?.groups.length??0,t=w==="account_chat",s=w==="spaces",n=w==="groups"||w==="group_chat",a=w==="network"||w==="network_project",r=Q.some(o=>o.status==="running"),i=w==="account_settings";return`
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
        ${r?'<span class="tabbar-badge">●</span>':""}
        <span>Muse Network</span>
      </button>
      <button class="tabbar-btn ${i?"active":""}" data-nav-tab="account_settings">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Account Settings</span>
      </button>
    </nav>
  `}function hi(){if(!J)return"";const e=h?B?.accounts.find(a=>a.id===h):null,t=h?Mt.get(h):null,s=t?.threads??[],n=t?.newSideChatLabel?`+ ${t.newSideChatLabel.replace(/^\+\s*/,"")}`:"+ New Chat";return`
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
                </div>`:s.map((a,r)=>`
                  <button class="thread-item ${a.active?"active":""}" data-select-thread-idx="${r}" data-thread-href="${l(a.href||"")}" data-thread-label="${l(a.title)}">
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
  `}function gi(){return`
    <header class="app-header">
      ${re()}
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
  `}function ue(){if(!W)return"";const e=Ms();return`
    <div class="switcher-backdrop" id="switcher-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Switch Muse Account">
      <div class="sheet-grabber-wrap" id="btn-close-sheet">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span class="conn-dot ${xt()}"></span>
          <span>Switch Muse Account (${e.length})</span>
        </div>
        <button class="icon-btn" id="btn-sw-refresh" style="width:30px;height:30px" title="Sync status and quota" aria-label="Sync status">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
      </div>
      ${e.length>0?`<div class="avatar-rail">
              ${e.map(t=>`
                    <button class="avatar-rail-btn ${w==="account_chat"&&h===t.id?"active":""}" data-switch-account="${l(t.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar lg">${t.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l(Ee(t.alias))}</div>
                        <span class="sw-status-dot ${tt(t)}"></span>
                      </div>
                      <span class="avatar-rail-name">${l(t.alias)}</span>
                    </button>
                  `).join("")}
            </div>`:""}
      <div class="switcher-list">
        ${e.length===0?'<div class="empty-state" style="padding:20px 10px">No accounts yet; add one on your computer first</div>':e.map(t=>{const s=w==="account_chat"&&h===t.id,n=Xt(t),a=t.botState==="needs_auth"?'<span class="badge warn">Needs Approval</span>':t.botState==="working"?'<span class="badge working"><span class="pulse-dot"></span>Working</span>':"";return`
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
  `}function Qn(){const e=Ms(),t=e.find(a=>a.id===h)||e[0]||null,s=e.some(a=>a.botState==="needs_auth"),n=e.length;return`
    <button class="composer-av-btn" data-open-switcher="1" aria-expanded="${W?"true":"false"}" aria-label="Switch Muse Account">
      <div class="composer-av-circle">
        ${t?.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l(Ee(t?.alias||"M"))}
      </div>
      ${s?'<span class="composer-av-badge warn">!</span>':n>1?`<span class="composer-av-badge">${n}</span>`:""}
    </button>
  `}function Xn(){const e=ee;if(!e||e.status==="idle"||e.status==="succeeded"||e.status==="failed"&&Ss===e.transferId)return"";const t=e.status==="failed",s=e.message||(t?"Transfer failed on your computer. Nothing was switched.":"Transfer is running on your computer…"),n=e.exportPath&&!s.includes(e.exportPath)?`<div class="transfer-banner-sub">Saved export file: ${l(e.exportPath)}</div>`:"";return`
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
  `}function bi(){if(!se)return"";const e=h?B?.accounts.find(s=>s.id===h):null,t=Dn(B?.accounts??[],h);return`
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
                        <div class="avatar sm">${s.avatarUrl?`<img src="${l(s.avatarUrl)}" alt="" />`:l(Ee(s.alias))}</div>
                        <span class="sw-status-dot ${tt(s)}"></span>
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
  `}function Zn(){if(Gt&&O.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=On(O,xs),t=et(O,te);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${O.length===0?"No skills in your library yet. Import a SKILL.md file to get started.":"No skills match your search."}</div>`:e.map(s=>{const n=$s(s),a=t.includes(s.id),r=!a&&t.length>=ut,i=[`/${s.slug}`,s.description].filter(Boolean).join(" · ");return`
        <label class="switcher-item skill-item ${n?"":"disabled"}">
          <input type="checkbox" class="skill-check" data-skill-attach-id="${l(s.id)}"
            ${a?"checked":""} ${n&&!r?"":"disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${l(s.name)}</span>
              ${s.category?`<span class="badge">${l(s.category)}</span>`:""}
              ${n?"":'<span class="badge warn">Disabled</span>'}
            </span>
            ${i?`<span class="skill-sub">${l(i)}</span>`:""}
          </span>
        </label>
      `}).join("")}function vi(){if(!ne)return"";const e=et(O,te).length;return`
    <div class="switcher-backdrop" id="skill-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Attach skills to chat">
      <div class="sheet-grabber-wrap" id="btn-close-skill-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Attach Skills to Chat</span></div>
      </div>
      <div class="picker-hint">
        Pick up to ${ut} skills from your library on your computer. Each selected
        skill is attached to this chat as a SKILL.md file with a training prompt, so Muse learns
        it and keeps applying it. Disabled skills are shown but cannot be selected; enable them
        in Skills &amp; Plugins on your computer first.
      </div>
      <div class="picker-search-wrap">
        <input id="skill-picker-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${l(xs)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="skill-picker-list">${Zn()}</div>
      <div class="picker-foot">
        <input type="file" id="skill-import-input" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden />
        <button class="btn sm" id="btn-import-skill" ${Pe?"disabled":""}>
          ${Pe?"Importing…":"Import skill file"}
        </button>
        <span class="picker-count" id="skill-picker-count">${e} selected (max ${ut})</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-skill-picker">Cancel</button>
        <button class="btn sm primary" id="btn-attach-skills"
          ${e===0||Pe||Gt||Qe?"disabled":""}>
          Attach to Chat
        </button>
      </div>
    </div>
  `}function yi(e){const t=e?B?.accounts.find(p=>p.id===e):null;if(!t)return`
      <header class="app-header">
        ${re()}
        <div class="header-main-row">
          <div class="header-left">
            <span class="conn-dot ${xt()}"></span>
            <div>
              <div class="header-title">Syncing Accounts</div>
              <div class="header-sub">${l(Y.error||"Connecting to your computer…")}</div>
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
    `;const s=Yn(t);he=s.fp;const n=B?.quickPrompts??[],a=Xt(t),i=!!Mt.get(t.id)?.threads?.some(p=>p.unread),o=s.isWorking?"Muse is replying…":Y.error?Y.error:a.label;return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <button class="icon-btn hamburger-btn" id="btn-open-threads" title="Side chats and conversations" aria-label="Side chat list">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="16" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          ${i?'<span class="unread-dot"></span>':""}
        </button>
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${t.avatarUrl?`<img src="${l(t.avatarUrl)}" alt="" />`:l(Ee(t.alias))}</div>
            <span class="sw-status-dot ${tt(t)}"></span>
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${l(t.alias)}</span>
              <svg class="header-chevron ${W?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub" id="chat-header-sub">${l(o)}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="btn sm" id="btn-handoff-chat" title="Continue on best-quota account with context">↪ Handoff</button>
          <button class="btn sm" id="btn-transfer-chat" ${ee?.status==="running"&&Je!==null?"disabled":""}
            title="${ee?.status==="running"?"Chat transfer in progress on your computer…":"Transfer this chat to another account: exports this chat in full, then imports it into a new chat in the account you choose"}">⇄ ${ee?.status==="running"&&Je!==null?"Transferring…":"Transfer"}</button>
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
      ${Vn(s.needsApproval,s.approvalDetail)}
    </div>
    <div id="transfer-banner-slot">${Xn()}</div>
    <div class="chat-messages" id="chat-messages-scroll">${s.html}</div>
    ${lt&&n.length?`<div class="quick-chips">
            ${n.map(p=>`<button class="chip" data-quick-prompt="${l(p.content)}">${l(p.label)}</button>`).join("")}
          </div>`:""}
    ${Le.length>0?`<div class="pending-photos-bar">
            ${Le.map((p,c)=>`<div class="pending-photo-item">
                  <img src="${l(p.dataUrl)}" alt="" />
                  <button type="button" class="pending-photo-del" data-remove-photo="${c}" aria-label="Remove image">✕</button>
                </div>`).join("")}
          </div>`:""}
    <div class="composer-bar">
      ${Qn()}
      <div class="composer-pill">
        <input type="file" id="chat-photo-input" accept="image/*" multiple hidden />
        <button class="composer-inline-btn voice-wave-btn ${Jt==="chat-input"?"listening":""}" id="btn-voice-chat" type="button" title="Voice to text" aria-label="Voice input">
          ${ln}
        </button>
        <button class="composer-inline-btn" id="btn-pick-photo" type="button" title="Send image" aria-label="Send image">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
        </button>
        <button class="composer-inline-btn composer-skills-btn" id="btn-open-skill-picker" type="button"
          ${Qe?"disabled":""}
          title="Attach skill file(s) from your Skill Library to this chat with a training prompt"
          aria-label="Attach skills to this chat">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>${Qe?"Attaching…":"Skills"}</span>
        </button>
        ${n.length?`<button class="composer-inline-btn ${lt?"active":""}" id="btn-toggle-prompts" title="Quick prompts" aria-label="Quick prompts">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              </button>`:""}
        <textarea id="chat-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message ${l(t.alias)} …"></textarea>
        <button id="btn-send-chat" class="send-btn" ${ze?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${Ye?`<div class="img-lightbox" id="img-lightbox">
            <button type="button" class="img-lightbox-close" id="btn-close-lightbox" aria-label="Close preview">✕</button>
            <img src="${l(Ye)}" alt="" />
          </div>`:""}
    ${de()}
    ${hi()}
    ${ue()}
    ${bi()}
    ${vi()}
  `}function ki(e){ms=ui();const s=`<script>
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
</style>`;if(e.spaceIsFullDoc&&e.spaceHtml){let j=yn(e.spaceHtml,!0);const $='<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />';return/<head[^>]*>/i.test(j)?j=j.replace(/<head([^>]*)>/i,`<head$1>${$}${n}`):j=`${$}${n}${j}`,/<\/body>/i.test(j)?j=j.replace(/<\/body>/i,`${s}</body>`):j+=s,j}const a=(e.spaceCss||"").replace(/<\/style/gi,"<\\/style"),r=yn(e.spaceHtml||"",!1),i=(e.spaceLinks??[]).filter(j=>/^https?:\/\//i.test(j)).slice(0,16).map(j=>`<link rel="stylesheet" href="${l(j)}" />`).join(`
`),o=/^https?:\/\//i.test(e.spaceBaseUrl||"")?e.spaceBaseUrl:/^https?:\/\//i.test(e.url||"")?e.url:"https://muse.ai/",p=e.spaceHtmlClass?` class="${l(e.spaceHtmlClass)}"`:"",c=e.spaceHtmlTheme?` data-theme="${l(e.spaceHtmlTheme)}"`:"",m=e.spaceHtmlStyle?` style="${l(e.spaceHtmlStyle)}"`:"",g=vn(e.spaceBg),v=vn(e.spaceColor),E=!g||g==="rgba(0, 0, 0, 0)"||g==="transparent"?"":`background:${g};`,C=v?`color:${v};`:"";return`<!doctype html>
<html${p}${c}${m}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />
<base href="${l(o)}" target="_blank" />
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
${r}
${s}
</body>
</html>`}function wi(){const e=h?B?.accounts.find(i=>i.id===h):null;if(St!==!1&&h){const i=is.get(h),o=vs(i?.snapshotDataUrl),p=!!o;return`
      <header class="app-header">
        ${re()}
        <div class="header-main-row">
          <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
            <div class="sw-av-wrap">
              <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l(Ee(e?.alias||"M"))}</div>
              ${e?`<span class="sw-status-dot ${tt(e)}"></span>`:""}
            </div>
            <div style="min-width:0;text-align:left">
              <div class="header-title-row">
                <span class="header-title">Spaces · ${l(e?.alias||"Muse")}</span>
                <svg class="header-chevron ${W?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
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
        ${p?`<div id="mobile-mirror-stage" style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none">
                <img id="mobile-mirror-img" src="${l(o)}" alt="Muse Spaces" draggable="false" style="max-width:100%;max-height:100%;width:auto;height:auto;display:block;pointer-events:none;background:#fff" />
              </div>`:`<div class="empty-state" style="padding:36px 20px">
                <div style="font-size:14px;font-weight:600;margin-bottom:6px">Loading ${l(e?.alias||"Muse")} mobile Space…</div>
                <div style="font-size:12px;color:var(--text-muted)">First open syncs this account's Muse mobile web page; takes about 2–3 seconds</div>
              </div>`}
        <div id="mobile-mirror-busy" class="space-mirror-progress" style="display:${jt?"block":"none"}">
          <div class="space-mirror-progress-bar"></div>
        </div>
      </div>
      ${de()}
      ${ue()}
    `}if(H&&H.accountId===h){const i=H,o=i.tabs??[],p=i.items??[],c=i.actions??[],m=i.messages??[],g=(i.spaceHtml||"").trim(),v=/<(?:img|svg|table|canvas|h1|h2|h3|article|section|button)/i.test(g),f=typeof i.visibleTextLen=="number"?i.visibleTextLen:g.replace(/<[^>]+>/g,"").trim().length,E=g.length>=40&&(f>=10||v||!!i.spaceIsFullDoc),C=vs(i.snapshotDataUrl),j=!!C,$=i.diag?`Source: ${i.diag.source||"main"} · Subframes: ${i.diag.childFrames??0}/${i.diag.iframeCount??0}`:"";return`
      <header class="app-header">
        ${re()}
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
            ${i.hasComposer||m.length>0?'<button class="btn sm primary" id="btn-space-open-chat">💬 Chat</button>':""}
            <button class="icon-btn" id="btn-refresh-space-detail" title="Refresh Space" aria-label="Refresh Space">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      ${E?`<div class="space-full-wrap">
              <iframe id="space-live-iframe" class="space-full-iframe" sandbox="allow-scripts"></iframe>
              ${je||$e?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
            </div>`:j?`<div class="space-full-wrap" style="overflow-y:auto;-webkit-overflow-scrolling:touch">
                <div class="space-snap-stage" id="space-mirror-stage" style="width:100%">
                  <img class="space-mirror-img" id="space-mirror-img" src="${l(C)}" alt="${l(i.title)}" draggable="false" />
                </div>
                ${je||$e?'<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>':""}
              </div>`:`<main class="main-scroll">
                ${o.length>0?`<div class="sub-tabs">
                        ${o.map(u=>`<button class="sub-tab ${u.active?"active":""}" data-open-space-href="${l(u.href||"")}" data-open-space-label="${l(u.label)}">${l(u.label)}</button>`).join("")}
                      </div>`:""}
                ${c.length>0?`<div class="action-pills">
                        ${c.slice(0,6).map(u=>`<button class="chip" data-space-action="${l(u.label)}">${l(u.label)}</button>`).join("")}
                      </div>`:""}
                ${p.length>0?`<div class="spaces-list" style="margin-bottom:12px">
                        ${p.map(u=>`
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
    `}const t=h?Es.get(h):null,s=h?Mt.get(h)?.spaces??[]:[],n=t?.items&&t.items.length>0?t.items.filter(i=>!i.isToggle&&i.title&&i.title.length>=2).slice(0,24).map((i,o)=>({id:i.href||`sp_item_${o}`,title:i.title,preview:i.subtitle||"",href:i.href||""})):[],a=(t?.spaces&&t.spaces.length>0?t.spaces:s.length>0?s:n)??[],r=t?.newSpaceLabel||"";return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l(Ee(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${tt(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">Spaces · ${l(e?.alias||"Muse")}</span>
              <svg class="header-chevron ${W?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${a.length>0?`Total ${a.length} Spaces · tap to sync web page`:"Sync this account's Muse Spaces"}</div>
          </div>
        </button>
        <div class="header-actions">
          ${r?`<button class="btn sm" id="btn-new-space" data-new-space-label="${l(r)}">+ New</button>`:""}
          <button class="icon-btn" id="btn-refresh-spaces" title="Refresh Spaces list" aria-label="Refresh Space">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${$e&&a.length===0?`<div class="skeleton-wrap">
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
  `}function ea(e){switch(e){case"draft":return"Draft";case"ready":return"Ready";case"running":return"Running";case"paused":return"Paused";case"done":return"Done";case"failed":return"Failed";case"cancelled":return"Cancelled";case"pending":return"Pending";case"blocked":return"Blocked";default:return e||"Unknown"}}function $i(e){return e==="done"?"ok":e==="running"?"working":e==="failed"||e==="cancelled"?"err":e==="paused"||e==="blocked"?"warn":""}function It(e){const t=e==="running"?'<span class="pulse-dot"></span>':"";return`<span class="badge ${$i(e)}">${t}${l(ea(e))}</span>`}function nt(e){if(!e||!Number.isFinite(e))return"";try{return new Date(e).toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}catch{return""}}function ta(e){const t=e||{},s=(t.pending||0)+(t.running||0)+(t.done||0)+(t.failed||0)+(t.blocked||0),n=typeof t.total=="number"&&t.total>0?t.total:s;if(n===0)return"No tasks yet";const a=[`${t.done||0}/${n} tasks done`];return t.running&&a.push(`${t.running} running`),t.failed&&a.push(`${t.failed} failed`),t.blocked&&a.push(`${t.blocked} blocked`),a.join(" · ")}function As(e){return(e||[]).map(t=>O.find(s=>s.id===t)?.name||t).filter(Boolean).join(", ")}function Zs(e,t){return t?e.members.find(s=>s.accountId===t)?.alias||B?.accounts.find(s=>s.id===t)?.alias||t:"Unassigned"}function qt(){return!!(U||D||ke||be)}function Ei(){if(Xe!=="projects")return Ii();const e=gs;return`
    <header class="app-header">
      ${re()}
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
      ${ra()}
      ${gs&&!Hs?'<div class="empty-state">Loading Muse Network projects from your computer…</div>':Ot&&Q.length===0?`<div class="card">
                <h2>Could not load Muse Network</h2>
                <p>${l(Ot)}</p>
                <button class="btn primary sm" id="btn-network-retry-list">Retry</button>
              </div>`:Q.length===0?`<div class="empty-state">
                  <div>No Muse Network projects yet. Create one, give each signed-in account a responsibility, then Auto-plan or add tasks and Run.</div>
                  <button class="btn primary sm" id="btn-network-new-empty" style="margin-top:14px">+ New Project</button>
                </div>`:`<div class="section-list">
                  ${Q.map(t=>`
                    <article class="group-card" data-open-network-project="${l(t.id)}">
                      <div class="acc-top">
                        <div class="avatar" style="background:linear-gradient(135deg,#0ea5e9,#6366f1)">N</div>
                        <div class="acc-meta">
                          <div class="acc-name-row">
                            <span class="acc-name">${l(t.name||"Untitled project")}</span>
                            ${It(t.status)}
                          </div>
                          <div class="acc-email">${l(t.goal||"No goal set")}</div>
                          <div class="network-card-meta">${t.memberCount} member${t.memberCount===1?"":"s"} · ${l(ta(t.taskCounts))}${t.updatedAtMs?` · Updated ${l(nt(t.updatedAtMs))}`:""}</div>
                        </div>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                      </div>
                    </article>
                  `).join("")}
                </div>`}
    </main>
    ${de()}
    ${ue()}
    ${an()}
    ${rn()}
  `}const en="muse.networkOps.v1",V=oi,sa=[{id:"projects",label:"Projects"},{id:"command",label:"Command"},{id:"team",label:"Team"},{id:"tasks",label:"Tasks"},{id:"decisions",label:"Decisions"},{id:"schedules",label:"Schedules"},{id:"chief",label:"Chief"},{id:"reports",label:"Reports"},{id:"updates",label:"Updates"},{id:"activity",label:"Activity"},{id:"status",label:"Status"},{id:"settings",label:"Settings"}],na=[{id:"chief-of-staff",name:"Chief of Staff",title:"Chief of Staff",department:"Leadership",icon:"",role:"coordinator",responsibility:"Coordinate the team, track priorities, surface blockers and prepare decision briefs."},{id:"marketing",name:"Marketing Expert",title:"Marketing Expert",department:"Marketing",icon:"",role:"worker",responsibility:"Plan campaigns, content calendars and growth experiments; report results."},{id:"sales",name:"Sales Expert",title:"Sales Expert",department:"Sales",icon:"",role:"worker",responsibility:"Qualify leads, draft outreach and follow-ups, and keep the pipeline moving."},{id:"support",name:"Support Expert",title:"Support Expert",department:"Support",icon:"",role:"worker",responsibility:"Draft customer replies, summarise recurring issues and escalate urgent cases."},{id:"finance",name:"Finance Expert",title:"Finance Expert",department:"Finance",icon:"",role:"worker",responsibility:"Track income and expenses, flag unusual spend and prepare simple summaries."},{id:"operations",name:"Operations Expert",title:"Operations Expert",department:"Operations",icon:"",role:"worker",responsibility:"Keep recurring processes on schedule and document standard operating procedures."},{id:"content",name:"Content Expert",title:"Content Expert",department:"Content",icon:"",role:"worker",responsibility:"Research, outline and draft articles, scripts and social posts."},{id:"research",name:"Research Expert",title:"Research Expert",department:"Research",icon:"",role:"worker",responsibility:"Gather sources, compare options and produce evidence-backed briefs."}];function pe(e){try{const t=e();return t===void 0?null:t}catch{return null}}function G(e){return Array.isArray(e)?e.filter(t=>t&&typeof t=="object"):e&&typeof e=="object"?Object.values(e).filter(t=>t&&typeof t=="object"):[]}function d(e){return e==null?"":String(e)}function P(e){if(typeof e=="number"&&Number.isFinite(e))return e;if(e instanceof Date)return e.getTime();if(typeof e=="string"&&e){const t=Date.parse(e);return Number.isFinite(t)?t:0}return 0}function F(e){return P(e.createdAtMs)||P(e.atMs)||P(e.updatedAtMs)||P(e.decidedAtMs)||P(e.createdAt)||P(e.at)||0}function aa(){const e=pe(()=>V.createNetworkOpsState?.()),t=e&&typeof e=="object"?{...e}:{};return Ls(t)}function Ls(e){const t={...e};for(const s of["businesses","experts","schedules","decisions","records","kpis","updates","workflows","triggers","audit"])t[s]=G(t[s]);return t.settings=t.settings&&typeof t.settings=="object"?{...t.settings}:{},t.settings.killSwitch===void 0&&(t.settings.killSwitch=!1),["off","manual","autopilot"].includes(d(t.settings.autonomy))||(t.settings.autonomy="manual"),t.businesses.length===0&&(t.businesses=[{id:"main",name:"Main Business",logo:"",createdAtMs:Date.now()}]),t}function x(){if(Ge)return Ge;let e=null;try{const t=localStorage.getItem(en);t&&(e=JSON.parse(t))}catch{e=null}if(e&&typeof e=="object"){const t=pe(()=>V.normalizeNetworkOpsState?.(e));Ge=Ls(t&&typeof t=="object"?{...e,...t}:e)}else Ge=aa();return Ge}function R(e,t=!0){const s=x();if(e){const n={id:K(),atMs:Date.now(),actor:"you",action:e,detail:""},a=G(s.audit).length,r=pe(()=>V.addAudit?.(s,"you",e,"",Date.now()));r&&typeof r=="object"&&Array.isArray(r.audit)?Ge=Ls({...s,...r}):G(x().audit).length<=a&&(x().audit=[...G(x().audit),n].slice(-1e3))}try{localStorage.setItem(en,JSON.stringify(x()))}catch{b("Could not save operations data on this device.",5e3)}t&&w==="network"&&Et()}function Zt(e){const t=x();return d(t.businesses.find(s=>d(s.id)===e)?.name)||"Main Business"}function Fe(){const e=x();return Z||d(e.businesses[0]?.id)||"main"}function Vt(e){if(!Z||e.shared===!0)return!0;if(Array.isArray(e.businessIds)){const s=e.businessIds.map(n=>d(n)).filter(Boolean);return s.length===0||s.includes(Z)}const t=d(e.businessId);return!t||t===Z}function Si(e){if(e.shared===!0)return"All businesses";const t=Array.isArray(e.businessIds)?e.businessIds.map(s=>d(s)).filter(Boolean):[];return t.length?t.map(Zt).join(", "):"Main Business"}function tn(){const e=Date.now(),t=pe(()=>V.dateRangePreset?.(wt,e)??V.dateRangePreset?.(wt));if(t&&typeof t=="object"){const n=P(t.fromMs)||P(t.startMs)||P(t.from)||P(t.start)||P(t.sinceMs),a=P(t.toMs)||P(t.endMs)||P(t.to)||P(t.end)||P(t.untilMs)||e;if(n>0&&a>=n)return{fromMs:n,toMs:a}}const s=1440*60*1e3;switch(wt){case"today":{const n=new Date;return n.setHours(0,0,0,0),{fromMs:n.getTime(),toMs:e}}case"7d":return{fromMs:e-7*s,toMs:e};case"30d":return{fromMs:e-30*s,toMs:e};case"90d":return{fromMs:e-90*s,toMs:e};default:return{fromMs:0,toMs:e}}}function ia(e){const t=F(e);if(!t)return!0;const{fromMs:s,toMs:n}=tn();return t>=s&&t<=n}function X(e,t=!0){return G(x()[e]).filter(s=>Vt(s)&&(!t||ia(s)))}function Oe(e){return e.paused===!0||d(e.status)==="paused"}function Bs(){const e=x(),t=G(e.experts),s=pe(()=>V.filterExperts?.(e,{businessId:Z||void 0,query:$t||void 0,search:$t||void 0})??V.filterExperts?.(t,{businessId:Z||void 0,query:$t||void 0}));if(Array.isArray(s)&&s.length<=t.length){const n=new Set(t.map(r=>d(r.id)));return G(s).filter(r=>n.has(d(r.id))).filter(r=>Vt(r)&&wn(r))}return t.filter(n=>Vt(n)&&wn(n))}function wn(e){const t=$t.trim().toLowerCase();return t?[e.name,e.role,e.responsibility,e.title,e.department].map(s=>d(s).toLowerCase()).some(s=>s.includes(t)):!0}function Ze(e){const t=x(),{fromMs:s,toMs:n}=tn(),a=pe(()=>V.completionForExpert?.(t,d(e.id),T?[T]:null,s,n));if(a&&typeof a=="object"&&a.percent!==null&&a.percent!==void 0){const o=Number(a.percent);if(Number.isFinite(o))return Math.max(0,Math.min(100,Math.round(o)))}const r=G(t.records).filter(o=>d(o.expertId)===d(e.id)&&ia(o));if(!r.length)return null;const i=r.filter(o=>d(o.status)==="done").length;return Math.round(i/r.length*100)}function xi(e){const t=x(),s=pe(()=>V.currentTaskForExpert?.(t,d(e.id),T?[T]:null));if(s&&typeof s=="object"&&d(s.title))return{title:d(s.title),status:d(s.status||"pending")};const n=G(t.records).filter(a=>(d(a.expertId)===d(e.id)||!d(a.expertId)&&d(e.accountId)&&d(a.accountId)===d(e.accountId))&&(d(a.status)==="running"||d(a.status)==="pending")).sort((a,r)=>d(a.status)===d(r.status)?F(r)-F(a):d(a.status)==="running"?-1:1);return n.length?{title:d(n[0].title||"Untitled task"),status:d(n[0].status)}:null}function dt(){const e=x(),t=pe(()=>V.opsHealth?.(e,B?.accounts||[]));if(t&&typeof t=="object"&&d(t.label))return{score:null,label:d(t.label),reasons:Array.isArray(t.reasons)?t.reasons.map(n=>d(n)).filter(Boolean):[]};const s=X("decisions").filter(n=>d(n.status)==="pending").length;return e.settings.killSwitch?{score:null,label:"Paused by kill switch",reasons:["Kill switch is on."]}:s?{score:null,label:"Needs attention",reasons:[`${s} decision(s) waiting.`]}:{score:null,label:"Healthy",reasons:[]}}function es(){const e={total:0,pending:0,running:0,done:0,failed:0,blocked:0};for(const t of Q)for(const s of Object.keys(e))e[s]+=t.taskCounts[s]||0;return e.total||(e.total=e.pending+e.running+e.done+e.failed+e.blocked),e}function sn(){const e=x(),t=Date.now(),s=pe(()=>V.dueSchedules?.(e,t)??V.dueSchedules?.(e));if(Array.isArray(s)){const n=new Set(G(s).map(a=>d(a.id)));return G(e.schedules).filter(a=>n.has(d(a.id))&&Vt(a))}return G(e.schedules).filter(n=>Vt(n)&&n.enabled!==!1&&P(n.nextRunMs)>0&&P(n.nextRunMs)<=t)}function Ts(e){const t=Date.now();if(typeof V.computeNextRun=="function"){const n=pe(()=>V.computeNextRun({cadence:d(e.cadence||"weekly"),time:d(e.time||"09:00"),weekday:typeof e.weekday=="number"?e.weekday:null,timezone:d(e.timezone),nextRunMs:typeof e.nextRunMs=="number"?e.nextRunMs:null},t));return P(n)}const s=1440*60*1e3;return t+(d(e.cadence)==="daily"?s:7*s)}function Ft(e){const t=G(e==="expert"?V.EXPERT_TEMPLATES:V.WORKFLOW_TEMPLATES);return t.length?t:e==="expert"?na:[]}function Cs(e){return d(e.name||e.title||e.role||"Template")}function A(e,t=""){const s=window.prompt(e,t);return s===null?null:s.trim()}function $n(e,t,s="text/plain"){try{const n=new Blob([t],{type:`${s};charset=utf-8`}),a=URL.createObjectURL(n),r=document.createElement("a");r.href=a,r.download=e,document.body.appendChild(r),r.click(),r.remove(),window.setTimeout(()=>URL.revokeObjectURL(a),4e3)}catch{b("Download is not available here; use Copy instead.",5e3)}}async function En(e,t){try{await navigator.clipboard.writeText(e),b(`${t} copied.`,4e3)}catch{b("Copy failed on this device; use Download instead.",5e3)}}function _(e,t,s=""){return`<div class="ops-stat"><div class="ops-stat-value">${l(t)}</div>
    <div class="ops-stat-label">${l(e)}</div>
    ${s?`<div class="ops-muted">${l(s)}</div>`:""}</div>`}function Ht(e){const t=Math.max(0,Math.min(100,Math.round(e)));return`<div class="ops-bar" role="progressbar" aria-valuenow="${t}" aria-valuemin="0" aria-valuemax="100">
    <div class="ops-bar-fill" style="width:${t}%"></div></div>`}function ra(){const e=x(),t=e.settings.killSwitch===!0;return`
    <div class="ops-nav" role="tablist" aria-label="Muse Network operations">
      ${sa.map(s=>`<button type="button" role="tab" aria-selected="${Xe===s.id}"
          class="ops-chip ${Xe===s.id?"active":""}" data-ops-tab="${s.id}">${l(s.label)}</button>`).join("")}
    </div>
    ${Xe!=="projects"?`<div class="ops-filters">
            <select id="ops-business-filter" class="network-select ops-filter-select" aria-label="Business filter">
              <option value="" ${Z===""?"selected":""}>All businesses</option>
              ${e.businesses.map(s=>`<option value="${l(d(s.id))}" ${Z===d(s.id)?"selected":""}>${l(d(s.name||"Business"))}</option>`).join("")}
            </select>
            <select id="ops-date-preset" class="network-select ops-filter-select" aria-label="Date range">
              ${[["all","All time"],["today","Today"],["7d","Last 7 days"],["30d","Last 30 days"],["90d","Last 90 days"]].map(([s,n])=>`<option value="${s}" ${wt===s?"selected":""}>${n}</option>`).join("")}
            </select>
            <button type="button" class="btn sm" id="btn-ops-add-business">+ Business</button>
          </div>
          ${t?'<div class="ops-kill-banner">Kill switch is ON — new instructions are blocked until you turn it off in Settings.</div>':""}`:""}`}function Ii(){return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Muse Network</div>
            <div class="header-sub">Operations — ${l(sa.find(e=>e.id===Xe)?.label||"")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="btn sm primary" id="btn-network-new">+ New Project</button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${ra()}
      ${Mi()}
    </main>
    ${de()}
    ${ue()}
    ${an()}
    ${rn()}
  `}function Mi(){switch(Xe){case"team":return Bi();case"tasks":return Ri();case"decisions":return Ti();case"schedules":return Ci();case"chief":return Ni();case"reports":return Di();case"updates":return Oi();case"activity":return Ui();case"status":return _i();case"settings":return qi();default:return Ai()}}function Ai(){const e=x(),t=dt(),s=es(),n=Bs(),a=X("decisions").filter(o=>d(o.status)==="pending"),r=sn(),i=[...X("audit")].sort((o,p)=>F(p)-F(o)).slice(0,6);return`
    <div class="ops-grid">
      ${_("Health",t.label,d(e.settings.autonomy||"manual")+" autonomy")}
      ${_("Experts active",`${n.filter(o=>!Oe(o)).length}/${n.length}`)}
      ${_("Tasks done",s.total?`${s.done}/${s.total}`:"0",s.running?`${s.running} running`:"")}
      ${_("Decisions pending",String(a.length))}
      ${_("Schedules due",String(r.length))}
      ${_("Projects",String(Q.length),Q.some(o=>o.status==="running")?"one running":"")}
    </div>
    <div class="card network-section">
      <h2>Command</h2>
      <p>Give an instruction to the Chief of Staff, clear pending decisions, or run due schedules. Operations data is saved on this device; instructions create a real Muse Network project on your computer when it is reachable.</p>
      ${dt().reasons.length?`<p>${dt().reasons.slice(0,4).map(o=>l(o)).join("<br>")}</p>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="chief">Chief of Staff</button>
        <button class="btn sm" data-ops-goto="team">Give Instruction</button>
        <button class="btn sm" data-ops-goto="decisions">Decisions (${a.length})</button>
        <button class="btn sm" data-ops-goto="schedules">Schedules (${r.length} due)</button>
        <button class="btn sm ${e.settings.killSwitch?"primary":"danger"}" id="btn-ops-kill-toggle">
          ${e.settings.killSwitch?"Turn kill switch off":"Kill switch"}
        </button>
      </div>
    </div>
    ${a.length?`<div class="card network-section"><h2>Needs your decision</h2>
            ${a.slice(0,5).map(o=>oa(o)).join("")}</div>`:""}
    ${r.length?`<div class="card network-section"><h2>Due schedules</h2>
            ${r.map(o=>la(o)).join("")}</div>`:""}
    <div class="card network-section">
      <h2>Recent activity</h2>
      ${i.length?i.map(o=>da(o)).join(""):'<p style="margin-bottom:0">No operations activity yet.</p>'}
    </div>`}function Li(e){const t=Oe(e),s=Ze(e),n=xi(e),a=B?.accounts.find(r=>r.id===d(e.accountId));return`
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.name||e.title||"Unnamed expert"))}</div>
        <span class="badge ${t?"warn":"ok"}">${t?"Paused":"Active"}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(d(e.title||e.role||"Expert"))}</span>
        ${e.department?`<span>${l(d(e.department))}</span>`:""}
        <span>${l(Si(e))}</span>
        <span>${a?`Account: ${l(a.alias)}`:"No account assigned"}</span>
        <span>${s===null?"No work record":`Recorded tasks completed ${s}%`}</span>
      </div>
      <div class="ops-muted">Current task: ${n?`${l(n.title)} (${l(n.status)})`:"No pending task on record"}</div>
      ${Ht(s??0)}
      ${e.responsibility?`<div class="network-task-instructions">${l(d(e.responsibility))}</div>`:""}
      ${t&&e.pauseReason?`<div class="ops-muted">Pause reason: ${l(d(e.pauseReason))}</div>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-instruct="${l(d(e.id))}" ${t?"disabled":""}>Give Instruction</button>
        <button class="btn sm" data-ops-expert-pause="${l(d(e.id))}">${t?"Resume":"Pause"}</button>
        <button class="btn sm" data-ops-expert-edit="${l(d(e.id))}">Edit</button>
        <button class="btn sm danger" data-ops-expert-delete="${l(d(e.id))}">Delete</button>
      </div>
    </article>`}function Bi(){const e=Bs(),t=Ft("expert");return`
    <div class="card network-section">
      <h2>Team — Experts</h2>
      <p>Add experts from templates or create your own, pause them, and give instructions that become Muse Network projects.</p>
      <input id="ops-expert-search" class="ops-input" type="search" placeholder="Search experts"
        value="${l($t)}" aria-label="Search experts" />
      <div class="ops-actions" style="margin-top:10px">
        <button class="btn sm primary" id="btn-ops-expert-new">+ Custom Expert</button>
        <button class="btn sm" id="btn-ops-team-create">Create 15-expert team</button>
      </div>
      <p class="ops-muted" style="margin-top:10px">15-expert business team: Sales &amp; Offer, PA, POS, SEO, Ads, Tracking, Daily Audit, Customer Care, HR, Shopify Store, Creative, UI/UX, Automation, Website &amp; Hosting, CRO.</p>
      <div class="network-editor-label" style="margin-top:12px">Expert templates</div>
      <div class="ops-actions">
        ${t.map((s,n)=>`<button class="btn sm" data-ops-expert-template="${n}">+ ${l(d(s.title||Cs(s)))}</button>`).join("")}
      </div>
    </div>
    ${e.length?`<div class="network-task-list" style="margin-top:12px">${e.map(Li).join("")}</div>`:'<div class="empty-state" style="margin-top:12px">No experts match this business filter or search. Add one from a template above.</div>'}`}function oa(e){const t=d(e.status||"pending");return`
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.title||"Untitled decision"))}</div>
        <span class="badge ${t==="approved"?"ok":t==="rejected"?"err":"warn"}">${l(t)}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(Zt(d(e.businessId)))}</span>
        ${F(e)?`<span>${l(nt(F(e)))}</span>`:""}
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
    </article>`}function Ti(){const e=[...X("decisions")].sort((s,n)=>F(n)-F(s));return`
    <div class="card network-section">
      <h2>Decisions</h2>
      <p>${e.filter(s=>d(s.status)==="pending").length} pending · ${e.filter(s=>d(s.status)==="approved").length} approved ·
        ${e.filter(s=>d(s.status)==="rejected").length} rejected in this view.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-decision-new">+ New Decision</button></div>
    </div>
    ${e.length?e.map(oa).join(""):'<div class="empty-state" style="margin-top:12px">No decisions in this business / date view.</div>'}`}function la(e){const t=e.enabled!==!1,s=P(e.nextRunMs),n=t&&s>0&&s<=Date.now(),a=x().experts.find(r=>d(r.id)===d(e.expertId));return`
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${l(d(e.title||e.name||"Untitled schedule"))}</div>
        <span class="badge ${n?"warn":t?"ok":""}">${n?"Due":t?"Active":"Paused"}</span>
      </div>
      <div class="network-task-meta">
        <span>${l(d(e.cadence||"weekly"))}${e.time?` at ${l(d(e.time))}`:""}</span>
        <span>${l(Zt(d(e.businessId)))}</span>
        ${a?`<span>${l(d(a.name))}</span>`:""}
        <span>Next: ${s?l(nt(s)):"not set"}</span>
      </div>
      ${e.instructions?`<div class="network-task-instructions">${l(d(e.instructions))}</div>`:""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-schedule-run="${l(d(e.id))}">Run Now</button>
        <button class="btn sm" data-ops-schedule-toggle="${l(d(e.id))}">${t?"Pause":"Enable"}</button>
        <button class="btn sm" data-ops-schedule-edit="${l(d(e.id))}">Edit</button>
        <button class="btn sm danger" data-ops-schedule-delete="${l(d(e.id))}">Delete</button>
      </div>
    </article>`}function Ci(){const e=[...X("schedules",!1)].sort((t,s)=>(P(t.nextRunMs)||1/0)-(P(s.nextRunMs)||1/0));return`
    <div class="card network-section">
      <h2>Schedules</h2>
      <p>Recurring operations work. “Run Now” records a run and advances the next run; schedules do not execute by themselves while the app is closed.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-schedule-new">+ New Schedule</button></div>
    </div>
    ${e.length?e.map(la).join(""):'<div class="empty-state" style="margin-top:12px">No schedules for this business yet.</div>'}`}function Ri(){const e=es(),t=[...X("records")].sort((n,a)=>F(a)-F(n)),s=e.total?Math.round(e.done/e.total*100):0;return`
    <div class="ops-grid">
      ${_("Pending",String(e.pending))}
      ${_("Running",String(e.running))}
      ${_("Done",String(e.done),`${s}% complete`)}
      ${_("Failed",String(e.failed))}
      ${_("Blocked",String(e.blocked))}
      ${_("Records",String(t.length))}
    </div>
    ${Ht(s)}
    <div class="card network-section">
      <h2>Task Board</h2>
      <p>Counts come from your Muse Network projects. Open Projects for the full board, or track standalone operations records here.</p>
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="projects">Open Projects</button>
        <button class="btn sm" id="btn-ops-record-new">+ Add Record</button>
      </div>
      ${Q.length?Q.map(n=>`
        <div class="ops-row">
          <span class="ops-row-main"><strong>${l(n.name||"Untitled project")}</strong>
            <span class="ops-muted"> · ${l(ta(n.taskCounts))}</span></span>
          ${It(n.status)}
        </div>`).join(""):'<p style="margin-bottom:0">No projects loaded yet. Open Projects and refresh.</p>'}
    </div>
    <div class="card network-section">
      <h2>Operations Records</h2>
      ${t.length?t.slice(0,40).map(n=>{const a=d(n.status||"open"),r=["done","completed","complete"].includes(a.toLowerCase());return`<div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(n.title||n.name||"Record"))}</strong>
            <span class="ops-muted"> · ${l(a)}${F(n)?` · ${l(nt(F(n)))}`:""}</span></span>
          ${r?"":`<button class="btn sm" data-ops-record-done="${l(d(n.id))}">Done</button>`}
          <button class="btn sm danger" data-ops-record-delete="${l(d(n.id))}">Delete</button>
        </div>`}).join(""):'<p style="margin-bottom:0">No records in this view. Instructions and schedule runs are recorded here.</p>'}
    </div>`}function ca(){return G(x().experts).find(t=>/chief/i.test(`${d(t.title)} ${d(t.name)}`))||null}function Ni(){const e=ca(),t=X("decisions").filter(i=>d(i.status)==="pending"),s=sn(),n=X("workflows",!1),a=X("triggers",!1),r=Ft("workflow");return`
    <div class="card network-section">
      <h2>Chief of Staff</h2>
      ${e?`
        <p><strong>${l(d(e.name))}</strong> · ${l(d(e.title||"Chief of Staff"))} ·
          ${Oe(e)?"paused":"active"} · ${Ze(e)===null?"no work record":`${Ze(e)}% complete`}</p>
        ${e.responsibility?`<p>${l(d(e.responsibility))}</p>`:""}
        <div class="ops-actions">
          <button class="btn sm primary" data-ops-instruct="${l(d(e.id))}" ${Oe(e)?"disabled":""}>Give Instruction</button>
          <button class="btn sm" data-ops-expert-pause="${l(d(e.id))}">${Oe(e)?"Resume":"Pause"}</button>
        </div>`:`
        <p>No Chief of Staff yet. Add one to coordinate the team and prepare decision briefs.</p>
        <div class="ops-actions"><button class="btn sm primary" id="btn-ops-chief-add">+ Add Chief of Staff</button></div>`}
      <p style="margin-top:12px">${t.length} decision(s) pending · ${s.length} schedule(s) due ·
        health ${l(dt().label)}.</p>
      <div class="ops-actions">
        <button class="btn sm" data-ops-goto="decisions">Review Decisions</button>
        <button class="btn sm" data-ops-goto="schedules">Review Schedules</button>
        <button class="btn sm" data-ops-goto="reports">Reports</button>
      </div>
    </div>
    <div class="card network-section">
      <h2>Workflows</h2>
      ${r.length?`
        <div class="network-editor-label">Workflow templates</div>
        <div class="ops-actions">${r.map((i,o)=>`<button class="btn sm" data-ops-workflow-template="${o}">+ ${l(Cs(i))}</button>`).join("")}</div>`:"<p>No workflow templates are available in this build.</p>"}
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
    </div>`}function ji(){const e=x(),t=es(),s=X("decisions"),n=s.filter(o=>d(o.status)!=="pending"),a=n.length?Math.round(n.filter(o=>d(o.status)==="approved").length/n.length*100):0,r=t.total?Math.round(t.done/t.total*100):0;return["# Muse Network operations report","",`Generated: ${new Date().toLocaleString()}`,`Business: ${Z?Zt(Z):"All businesses"}`,`Date range: ${wt}`,`Health: ${dt().label}`,`Kill switch: ${e.settings.killSwitch?"ON":"off"} · Autonomy: ${d(e.settings.autonomy)}`,"","## Tasks",`${t.done}/${t.total} done (${r}%) · ${t.running} running · ${t.failed} failed · ${t.blocked} blocked`,"","## Experts",...Bs().map(o=>`- ${d(o.name)} (${d(o.role)}) — ${Ze(o)===null?"no work record":`${Ze(o)}%`}${Oe(o)?" [paused]":""}`),"","## Decisions",`${s.filter(o=>d(o.status)==="pending").length} pending · approval ${a}%`,...s.map(o=>`- [${d(o.status)}] ${d(o.title)}`),"","## Schedules",...X("schedules",!1).map(o=>`- ${d(o.title)} (${d(o.cadence)}), next ${P(o.nextRunMs)?nt(P(o.nextRunMs)):"not set"}${o.enabled===!1?" [paused]":""}`),"","## KPIs",...X("kpis",!1).map(o=>`- ${d(o.name)}: ${d(o.current)}${o.target!==void 0&&o.target!==""?` / ${d(o.target)}`:""}${o.unit?` ${d(o.unit)}`:""}`)].join(`
`)}function Pi(){const e=x(),{fromMs:t,toMs:s}=tn(),n=pe(()=>V.exportOpsReport?.(e,t,s,"md"));return typeof n=="string"&&n.trim()?n:ji()}function Di(){const e=es(),t=e.total?Math.round(e.done/e.total*100):0,n=X("decisions").filter(o=>d(o.status)!=="pending"),a=n.length?Math.round(n.filter(o=>d(o.status)==="approved").length/n.length*100):0,r=X("kpis",!1),i=Bs();return`
    <div class="ops-grid">
      ${_("Task completion",`${t}%`,`${e.done}/${e.total} done`)}
      ${_("Decision approval",`${a}%`,`${n.length} decided`)}
      ${_("Health",dt().label)}
      ${_("Experts",String(i.length),`${i.filter(o=>Oe(o)).length} paused`)}
    </div>
    ${Ht(t)}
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
      ${r.length?r.map(o=>{const p=Number(o.current)||0,c=Number(o.target)||0,m=c>0?Math.round(p/c*100):0;return`<div class="ops-row">
          <span class="ops-row-main"><strong>${l(d(o.name||"KPI"))}</strong>
            <span class="ops-muted"> · ${l(d(o.current))}${c?` / ${l(d(o.target))} (${m}%)`:""}${o.unit?` ${l(d(o.unit))}`:""}</span></span>
          <button class="btn sm danger" data-ops-kpi-delete="${l(d(o.id))}">Delete</button>
        </div>${c?Ht(m):""}`}).join(""):'<p style="margin-bottom:0">No KPIs yet for this business.</p>'}
    </div>
    <div class="card network-section">
      <h2>Expert Completion</h2>
      ${i.length?i.map(o=>`
        <div class="ops-row"><span class="ops-row-main">${l(d(o.name))}</span>
          <span>${Ze(o)===null?"No work record":`${Ze(o)}%`}</span></div>
        ${Ht(Ze(o)??0)}`).join(""):'<p style="margin-bottom:0">No experts in this view.</p>'}
    </div>`}function Oi(){const e=[...X("updates")].sort((t,s)=>F(s)-F(t));return`
    <div class="card network-section">
      <h2>Updates</h2>
      <p>Business updates and announcements for the team.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-update-new">+ New Update</button></div>
    </div>
    ${e.length?e.map(t=>`
      <article class="network-task-card" style="margin-top:10px">
        <div class="network-task-head">
          <div class="network-task-title">${l(d(t.title||t.name||"Update"))}</div>
          <span class="ops-muted">${F(t)?l(nt(F(t))):""}</span>
        </div>
        ${t.body||t.detail?`<div class="network-task-instructions">${l(d(t.body||t.detail))}</div>`:""}
        <div class="ops-actions">
          <button class="btn sm danger" data-ops-update-delete="${l(d(t.id))}">Delete</button>
        </div>
      </article>`).join(""):'<div class="empty-state" style="margin-top:12px">No updates in this business / date view.</div>'}`}function da(e){return`<div class="network-activity-row">
    <span class="network-activity-time">${F(e)?l(nt(F(e))):""}</span>
    <span>${l(d(e.action||e.message||"Activity"))}${e.detail?` — ${l(d(e.detail))}`:""}${e.actor?` <span class="ops-muted">(${l(d(e.actor))})</span>`:""}</span>
  </div>`}function Ui(){const e=[...X("audit")].sort((t,s)=>F(s)-F(t));return`
    <div class="card network-section">
      <h2>Activity</h2>
      <p>Operations audit trail on this device, newest first.</p>
      <div class="ops-actions"><button class="btn sm danger" id="btn-ops-audit-clear">Clear Activity</button></div>
      <div class="network-activity-list" style="margin-top:12px">
        ${e.length?e.slice(0,100).map(da).join(""):'<p style="margin-bottom:0">No activity in this date view.</p>'}
      </div>
    </div>`}function _i(){const e=x(),t=B?.accounts||[],s=es();return`
    <div class="ops-grid">
      ${_("Health",dt().label)}
      ${_("Accounts signed in",`${t.filter(n=>n.authState==="authenticated").length}/${t.length}`)}
      ${_("Accounts working",String(t.filter(n=>n.botState==="working").length))}
      ${_("Projects running",String(Q.filter(n=>n.status==="running").length))}
      ${_("Tasks running",String(s.running))}
      ${_("Kill switch",e.settings.killSwitch?"ON":"Off",d(e.settings.autonomy))}
    </div>
    <div class="card network-section">
      <h2>Status</h2>
      <div class="ops-row"><span class="ops-row-main">Computer connection</span>
        <span>${Y.connected?Y.hostOnline?"Online":"Connected, host offline":"Not connected"}</span></div>
      <div class="ops-row"><span class="ops-row-main">Desktop</span>
        <span>${l(B?.hostName||"-")}${B?.appVersion?` · v${l(B.appVersion)}`:""}</span></div>
      <div class="ops-row"><span class="ops-row-main">Pending decisions</span>
        <span>${X("decisions").filter(n=>d(n.status)==="pending").length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Due schedules</span><span>${sn().length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Operations storage</span><span>This device (${l(en)})</span></div>
      <div class="ops-actions" style="margin-top:12px">
        <button class="btn sm" data-ops-goto="projects">Projects</button>
        <button class="btn sm" data-ops-goto="settings">Settings</button>
      </div>
    </div>`}function qi(){const e=x(),t=d(e.settings.autonomy||"manual");return`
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
    </div>`}function we(e,t){return G(x()[e]).find(s=>d(s.id)===t)||null}function We(e,t,s){const n=x();n[e]=G(n[e]).filter(a=>d(a.id)!==t),R(s)}function Sn(){const e=A("Business name");if(!e)return;const t=x(),s={id:K(),name:e,logo:"",createdAtMs:Date.now()};t.businesses=[...t.businesses,s],Z=d(s.id),R(`Business added: ${e}`),b(`Business “${e}” added.`,4e3)}function nn(){return(B?.accounts||[]).filter(e=>e.authState==="authenticated")}function Fi(e){const t=B?.accounts||[];if(!t.length)return e;const s=t.map((i,o)=>`${o+1}. ${i.alias}${i.authState==="authenticated"?"":" (signed out)"}`).join(`
`),n=A(`Assign account (number, 0 = unassign, blank = keep current):
${s}`,"");if(n===null||n==="")return e;const a=Number(n);if(a===0)return"";if(Number.isInteger(a)&&t[a-1])return t[a-1].id;const r=t.find(i=>i.alias.toLowerCase()===n.toLowerCase());return r?r.id:e}function Ks(e){const t=x(),s=nn(),n=new Set(t.experts.map(i=>d(i.accountId))),a=s.find(i=>!n.has(i.id))||s[0]||null,r={id:K(),name:d(e.name||e.title||"Expert"),title:d(e.title||e.name||"Expert"),icon:d(e.icon),accountId:a?.id||"",responsibility:d(e.responsibility||e.description),skillIds:[],department:d(e.department),businessIds:[Fe()],shared:!1,paused:!1,pauseReason:"",pausedAtMs:null,memory:"",permissions:[],role:["worker","integrator","coordinator"].includes(d(e.role))?d(e.role):"worker",createdAtMs:Date.now()};t.experts=[...t.experts,r],R(`Expert added: ${r.name}`),b(a?`${r.name} added and assigned to ${a.alias}.`:`${r.name} added. Assign an account with Edit.`,5e3)}function Hi(){const e=x(),t=G(V.BUSINESS_TEAM_TEMPLATES);if(!t.length){b("Team templates are not available in this build.",5e3);return}const s=pe(()=>V.missingBusinessTeamTemplates?.(e.experts)),n=Array.isArray(s)?G(s):t.filter(o=>!e.experts.some(p=>d(p.name).toLowerCase()===d(o.name).toLowerCase()||d(p.title).toLowerCase()===d(o.title).toLowerCase()));if(!n.length){b("The full 15-expert team already exists.");return}const a=nn();if(!window.confirm(`Create ${n.length} expert(s) for the 15-expert business team?

`+n.map(o=>d(o.name)).join(`
`)+(a.length?`

Accounts are assigned round-robin across ${a.length} signed-in account(s); reassign later with Edit.`:`

No signed-in account yet — experts are created unassigned.`)))return;const r=Date.now(),i=n.map((o,p)=>({id:K(),name:d(o.name||o.title||"Expert"),title:d(o.title||o.name||"Expert"),icon:d(o.icon),accountId:a.length?a[p%a.length].id:"",responsibility:d(o.responsibility),skillIds:[],department:d(o.department),businessIds:[Fe()],shared:!1,paused:!1,pauseReason:"",pausedAtMs:null,memory:"",permissions:[],role:["worker","integrator","coordinator"].includes(d(o.role))?d(o.role):"worker",createdAtMs:r}));e.experts=[...e.experts,...i],R(`15-expert team created: ${i.length} expert(s) added`),b(`${i.length} expert(s) created — the 15-expert team is ready.`,5e3)}function Wi(){const e=A("Expert name");if(!e)return;const t=A("Expert title / job",e);if(t===null)return;const s=A("Responsibility","");if(s===null)return;const n=A("Department (optional)","");n!==null&&Ks({name:e,title:t||e,responsibility:s,department:n,role:"worker"})}function Ki(e){const t=we("experts",e);if(!t)return;const s=A("Expert name",d(t.name));if(!s)return;const n=A("Expert title / job",d(t.title||t.name));if(n===null)return;const a=A("Responsibility",d(t.responsibility));if(a===null)return;const r=A("Department",d(t.department));if(r===null)return;const i=Fi(d(t.accountId));if(i===null)return;const o=window.confirm(`Make this expert shared across all businesses?
OK = shared, Cancel = only its current business.`);Object.assign(t,{name:s,title:n||s,responsibility:a,department:r,accountId:i,shared:o,businessIds:o?G(t.businessIds):[Fe()]}),R(`Expert updated: ${s}`)}function zi(e){const t=we("experts",e);if(t)if(Oe(t))t.paused=!1,t.pauseReason="",t.pausedAtMs=null,R(`Expert resumed: ${d(t.name)}`);else{const s=A(`Pause ${d(t.name)} — reason (optional)`,"");if(s===null)return;t.paused=!0,t.pauseReason=s,t.pausedAtMs=Date.now(),R(`Expert paused: ${d(t.name)}${s?` (${s})`:""}`)}}async function ua(e,t=""){const s=x(),n=we("experts",e);if(!n)return;if(s.settings.killSwitch){b("Kill switch is ON. Turn it off in Settings before giving instructions.",6e3);return}if(Oe(n)){b(`${d(n.name)} is paused. Resume them first.`,5e3);return}const a=t||A(`Instruction for ${d(n.name)}`);if(!a)return;const r=a.split(`
`)[0].slice(0,80),i=t?r:A("Project name",r);if(!i)return;const o=nn(),p=o.find(u=>u.id===d(n.accountId))||o[0]||null,c=(Array.isArray(n.businessIds)?d(n.businessIds[0]):"")||Fe(),m={id:K(),taskId:"",projectId:"",title:i,expertId:d(n.id),accountId:p?.id||d(n.accountId),businessId:c,status:"pending",createdAtMs:Date.now(),completedAtMs:null,priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""};if(s.records=[...s.records,m],!y||!p){R(`Instruction queued locally for ${d(n.name)}: ${i}`),b(y?"Saved locally. Sign in an account first, then give the instruction again to run it.":"Saved locally. Connect to your computer to create and run the project.",7e3);return}if(S){R(`Instruction queued locally for ${d(n.name)}: ${i}`),b("Another Network action is in progress; instruction saved locally.",6e3);return}const g=ca(),v=o.find(u=>u.id!==p.id&&g&&u.id===d(g.accountId))||o.find(u=>u.id!==p.id)||null,f=Date.now(),E=K(),C=[{accountId:p.id,alias:p.alias,responsibility:`${d(n.name)} (${d(n.title||"Expert")}): ${d(n.responsibility)}`,role:v?"worker":"coordinator",skillIds:Array.isArray(n.skillIds)?n.skillIds.map(String):[]}],j=[{id:E,title:i,instructions:`You are ${d(n.name)}, ${d(n.title||"expert")} for ${Zt(c)}.
Responsibility: ${d(n.responsibility)}

Instruction:
${a}`,assigneeAccountId:p.id,dependsOn:[],status:"pending",result:"",error:"",skillIds:[]}];v&&(C.push({accountId:v.id,alias:v.alias,responsibility:g&&v.id===d(g.accountId)?"Chief of Staff: integrate the expert's work into the final result.":"Integrator: combine the expert's work into the final result.",role:"integrator",skillIds:[]}),j.push({id:K(),title:`Integrate: ${i}`,instructions:"Review the expert's completed work, fix gaps, and produce the final, ready-to-use result.",assigneeAccountId:v.id,dependsOn:[E],status:"pending",result:"",error:"",skillIds:[]}));const $={id:K(),name:i,goal:a,status:"draft",members:C,tasks:j,finalResult:"",activityLog:[],createdAtMs:f,updatedAtMs:f};S="save",z();try{const u=await y.rpc("relay.networkSave",{project:$},3e4),M=Ue(u)||$;m.projectId=M.id,m.taskId=E,_e(M);const N=d(s.settings.autonomy||"manual");let ve=N==="autopilot";if(N==="manual"&&(ve=window.confirm(`Project “${M.name}” saved on your computer. Run it now?`)),ve){const Se=await y.rpc("relay.networkRun",{projectId:M.id},6e4),mt=Ue(Se);mt&&_e(mt),m.status="running",b(`Instruction sent — “${M.name}” is running on your computer.`,6e3)}else b(`Project “${M.name}” saved. Open it and tap Run when ready.`,6e3);R(`Instruction given to ${d(n.name)}: ${i}`,!1),w="network_project",k(!1),oe(),qe(!1)}catch(u){m.status="blocked",R(`Instruction failed to reach computer for ${d(n.name)}: ${i}`,!1),Ce(u,"Could not create the instruction project on your computer."),z()}finally{S==="save"&&(S="")}}function Gi(){const e=A("Decision title");if(!e)return;const t=A("Detail (optional)","");if(t===null)return;const s=A("Recommendation (optional)","");if(s===null)return;const n=x();n.decisions=[...n.decisions,{id:K(),title:e,detail:t,options:[],recommendation:s,expertId:"",businessId:Fe(),status:"pending",exactPreview:"",createdAtMs:Date.now(),decidedAtMs:null,expiresAtMs:null}],R(`Decision requested: ${e}`)}function xn(e,t){const s=we("decisions",e);s&&(s.status=t,s.decidedAtMs=Date.now(),R(`Decision ${t}: ${d(s.title)}`))}function pa(e="weekly"){const t=A("Cadence: daily, weekly, or once",e);if(t===null)return null;const s=t.toLowerCase();return["daily","weekly","once"].includes(s)?s:"weekly"}function Vi(){const e=A("Schedule title");if(!e)return;const t=A("Instructions (optional)","");if(t===null)return;const s=pa();if(!s)return;const n=A("Time of day (HH:MM, 24-hour)","09:00");if(n===null)return;let a=null;if(s==="weekly"){const c=A("Weekday (0=Sunday … 6=Saturday)",String(new Date().getDay()));if(c===null)return;const m=Number(c);a=Number.isInteger(m)&&m>=0&&m<=6?m:new Date().getDay()}const r=A("Expert name (optional, blank = none)","");if(r===null)return;const i=x(),o=i.experts.find(c=>d(c.name).toLowerCase()===r.toLowerCase()),p={id:K(),title:e,instructions:t,expertId:o?d(o.id):"",businessId:Fe(),cadence:s,time:/^\d{1,2}:\d{2}$/.test(n)?n:"09:00",weekday:a,timezone:"",enabled:!0,lastRunMs:null,nextRunMs:null,lastResult:"",missedPolicy:d(i.settings.missedPolicy||"skip")};p.nextRunMs=Ts(p)||null,i.schedules=[...i.schedules,p],R(`Schedule added: ${e} (${s})`)}function Yi(e){const t=we("schedules",e);if(!t)return;const s=A("Schedule title",d(t.title));if(!s)return;const n=A("Instructions",d(t.instructions));if(n===null)return;const a=pa(d(t.cadence||"weekly"));if(!a)return;const r=A("Time of day (HH:MM, 24-hour)",d(t.time||"09:00"));r!==null&&(Object.assign(t,{title:s,instructions:n,cadence:a,time:/^\d{1,2}:\d{2}$/.test(r)?r:"09:00",weekday:a==="weekly"?typeof t.weekday=="number"?t.weekday:new Date().getDay():null}),t.enabled!==!1&&(t.nextRunMs=Ts(t)||null),R(`Schedule updated: ${s}`))}function Ji(e){const t=we("schedules",e);t&&(t.enabled=t.enabled===!1,t.enabled&&(t.nextRunMs=Ts(t)||null),R(`Schedule ${t.enabled?"enabled":"paused"}: ${d(t.title)}`))}function Qi(e){const t=we("schedules",e);if(!t)return;const s=x();t.lastRunMs=Date.now();const n=Ts({...t,nextRunMs:null});t.nextRunMs=n>Date.now()?n:null,t.nextRunMs||(t.enabled=!1),s.records=[...s.records,{id:K(),taskId:"",projectId:"",title:d(t.title),expertId:d(t.expertId),accountId:"",businessId:d(t.businessId)||Fe(),status:"done",createdAtMs:Date.now(),completedAtMs:Date.now(),priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""}],R(`Schedule run recorded: ${d(t.title)}`);const a=d(t.expertId),r=d(t.instructions);a&&r&&window.confirm("Also give these schedule instructions to the assigned expert now?")?ua(a,r):b("Schedule run recorded and next run advanced.",4500)}function Xi(){const e=A("Record title");if(!e)return;const t=x();t.records=[...t.records,{id:K(),taskId:"",projectId:"",title:e,expertId:"",accountId:"",businessId:Fe(),status:"pending",createdAtMs:Date.now(),completedAtMs:null,priority:"normal",dueAtMs:null,acceptance:"",attachments:[],resultFile:""}],R(`Record added: ${e}`)}function Zi(){const e=A("KPI name");if(!e)return;const t=A("Current value","0");if(t===null)return;const s=A("Target value","100");if(s===null)return;const n=A("Unit (optional, e.g. %, orders)","");if(n===null)return;const a=x();a.kpis=[...a.kpis,{id:K(),name:e,current:Number(t)||0,target:Number(s)||0,unit:n,businessId:Fe()}],R(`KPI added: ${e}`)}function er(){const e=A("Update title");if(!e)return;const t=A("Update body","");if(t===null)return;const s=x();s.updates=[...s.updates,{id:K(),title:e,body:t,atMs:Date.now()}],R(`Update posted: ${e}`)}function In(e){let t;if(e)t={id:K(),name:Cs(e),description:d(e.description),steps:Array.isArray(e.steps)?e.steps.map(String):[]};else{const n=A("Workflow name");if(!n)return;const a=A("Description (optional)","");if(a===null)return;const r=A("Steps (separate with ; )","");if(r===null)return;t={id:K(),name:n,description:a,steps:r.split(";").map(i=>i.trim()).filter(Boolean)}}const s=x();s.workflows=[...s.workflows,t],R(`Workflow added: ${d(t.name)}`)}function tr(){const e=A("Trigger name");if(!e)return;const t=A("Event (e.g. task failed, decision pending)","");if(t===null)return;const s=A("Action (e.g. notify Chief of Staff)","");if(s===null)return;const n=x();n.triggers=[...n.triggers,{id:K(),name:e,event:t,action:s,enabled:!0}],R(`Trigger added: ${e}`)}function Mn(e){let t;try{t=JSON.parse(e)}catch{b("That backup is not valid JSON.",6e3);return}if(!window.confirm("Import this operations backup? It replaces the operations data on this device."))return;const s=pe(()=>V.normalizeNetworkOpsState?.(t));Ge=Ls(s&&typeof s=="object"?s:t),Z="",R("Operations backup imported"),b("Operations backup imported.",5e3)}function sr(){document.querySelectorAll("[data-ops-tab]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsTab;n&&(Xe=n,k(!1),n==="projects"&&qe(!1))})}),document.querySelectorAll("[data-ops-goto]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsGoto;n&&(Xe=n,k(!1),n==="projects"&&qe(!1))})}),document.getElementById("ops-business-filter")?.addEventListener("change",s=>{Z=s.target.value,Et()}),document.getElementById("ops-date-preset")?.addEventListener("change",s=>{wt=s.target.value,Et()}),document.getElementById("btn-ops-add-business")?.addEventListener("click",Sn),document.getElementById("btn-ops-add-business-2")?.addEventListener("click",Sn);const e=document.getElementById("ops-expert-search");e?.addEventListener("input",()=>{$t=e.value,Et();const s=document.getElementById("ops-expert-search");s&&(s.focus(),s.setSelectionRange(s.value.length,s.value.length))}),document.querySelectorAll("[data-ops-expert-template]").forEach(s=>{s.addEventListener("click",()=>{const n=Ft("expert")[Number(s.dataset.opsExpertTemplate)];n&&Ks(n)})}),document.getElementById("btn-ops-expert-new")?.addEventListener("click",Wi),document.getElementById("btn-ops-team-create")?.addEventListener("click",Hi),document.getElementById("btn-ops-chief-add")?.addEventListener("click",()=>{const s=Ft("expert").find(n=>/chief/i.test(Cs(n)))||na[0];Ks(s)}),document.querySelectorAll("[data-ops-instruct]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsInstruct;n&&ua(n)})}),document.querySelectorAll("[data-ops-expert-pause]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertPause;n&&zi(n)})}),document.querySelectorAll("[data-ops-expert-edit]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertEdit;n&&Ki(n)})}),document.querySelectorAll("[data-ops-expert-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsExpertDelete,a=n?we("experts",n):null;n&&a&&window.confirm(`Delete expert “${d(a.name)}”?`)&&We("experts",n,`Expert removed: ${d(a.name)}`)})}),document.getElementById("btn-ops-decision-new")?.addEventListener("click",Gi),document.querySelectorAll("[data-ops-decision-approve]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionApprove;n&&xn(n,"approved")})}),document.querySelectorAll("[data-ops-decision-reject]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionReject;n&&xn(n,"rejected")})}),document.querySelectorAll("[data-ops-decision-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsDecisionDelete;n&&We("decisions",n,"Decision deleted")})}),document.getElementById("btn-ops-schedule-new")?.addEventListener("click",Vi),document.querySelectorAll("[data-ops-schedule-run]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleRun;n&&Qi(n)})}),document.querySelectorAll("[data-ops-schedule-toggle]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleToggle;n&&Ji(n)})}),document.querySelectorAll("[data-ops-schedule-edit]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleEdit;n&&Yi(n)})}),document.querySelectorAll("[data-ops-schedule-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsScheduleDelete;n&&We("schedules",n,"Schedule deleted")})}),document.getElementById("btn-ops-record-new")?.addEventListener("click",Xi),document.querySelectorAll("[data-ops-record-done]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsRecordDone?we("records",s.dataset.opsRecordDone):null;n&&(n.status="done",n.completedAtMs=Date.now(),R(`Record completed: ${d(n.title)}`))})}),document.querySelectorAll("[data-ops-record-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsRecordDelete;n&&We("records",n,"Record deleted")})}),document.querySelectorAll("[data-ops-workflow-template]").forEach(s=>{s.addEventListener("click",()=>{const n=Ft("workflow")[Number(s.dataset.opsWorkflowTemplate)];n&&In(n)})}),document.getElementById("btn-ops-workflow-new")?.addEventListener("click",()=>In(null)),document.querySelectorAll("[data-ops-workflow-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsWorkflowDelete;n&&We("workflows",n,"Workflow deleted")})}),document.getElementById("btn-ops-trigger-new")?.addEventListener("click",tr),document.querySelectorAll("[data-ops-trigger-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsTriggerDelete;n&&We("triggers",n,"Trigger deleted")})}),document.getElementById("btn-ops-kpi-new")?.addEventListener("click",Zi),document.querySelectorAll("[data-ops-kpi-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsKpiDelete;n&&We("kpis",n,"KPI deleted")})}),document.getElementById("btn-ops-update-new")?.addEventListener("click",er),document.querySelectorAll("[data-ops-update-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsUpdateDelete;n&&We("updates",n,"Update deleted")})}),document.getElementById("btn-ops-report-generate")?.addEventListener("click",()=>{Be=Pi(),R("Operations report generated")}),document.getElementById("btn-ops-report-download")?.addEventListener("click",()=>{Be&&$n("muse-network-ops-report.md",Be,"text/markdown")}),document.getElementById("btn-ops-report-copy")?.addEventListener("click",()=>{Be&&En(Be,"Report")}),document.getElementById("btn-ops-audit-clear")?.addEventListener("click",()=>{window.confirm("Clear the operations activity trail?")&&(x().audit=[],R("Activity cleared"))}),document.getElementById("btn-ops-kill-toggle")?.addEventListener("click",()=>{const s=x();s.settings.killSwitch=!s.settings.killSwitch,R(s.settings.killSwitch?"Kill switch turned ON":"Kill switch turned off")}),document.querySelectorAll("[data-ops-autonomy]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsAutonomy;n&&(x().settings.autonomy=n,R(`Autonomy set to ${n}`))})}),document.getElementById("btn-ops-notifications")?.addEventListener("click",()=>{const s=x();s.settings.notifications=s.settings.notifications===!1,R(`Notifications ${s.settings.notifications?"on":"off"}`)}),document.querySelectorAll("[data-ops-missed]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsMissed;n&&(x().settings.missedPolicy=n,R(`Missed schedule policy set to ${n}`))})}),document.querySelectorAll("[data-ops-business-rename]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsBusinessRename?we("businesses",s.dataset.opsBusinessRename):null;if(!n)return;const a=A("Business name",d(n.name));a&&(n.name=a,R(`Business renamed: ${a}`))})}),document.querySelectorAll("[data-ops-business-delete]").forEach(s=>{s.addEventListener("click",()=>{const n=s.dataset.opsBusinessDelete,a=x(),r=n?we("businesses",n):null;if(!(!n||!r||a.businesses.length<=1)&&window.confirm(`Delete business “${d(r.name)}”? Experts and records are kept.`)){a.businesses=a.businesses.filter(i=>d(i.id)!==n);for(const i of a.experts)Array.isArray(i.businessIds)&&(i.businessIds=i.businessIds.filter(o=>d(o)!==n));for(const i of["schedules","decisions","records","kpis"])for(const o of G(a[i]))d(o.businessId)===n&&(o.businessId="");Z===n&&(Z=""),R(`Business deleted: ${d(r.name)}`)}})}),document.getElementById("btn-ops-backup-export")?.addEventListener("click",()=>{$n("muse-network-ops-backup.json",JSON.stringify(x(),null,2),"application/json"),R("Operations backup exported")}),document.getElementById("btn-ops-backup-copy")?.addEventListener("click",()=>{En(JSON.stringify(x(),null,2),"Backup")});const t=document.getElementById("ops-backup-file");document.getElementById("btn-ops-backup-import-file")?.addEventListener("click",()=>{t?.click()}),t?.addEventListener("change",()=>{const s=t.files?.[0];s&&(s.text().then(Mn).catch(()=>{b("Could not read that backup file.",6e3)}),t.value="")}),document.getElementById("btn-ops-backup-import-paste")?.addEventListener("click",()=>{const s=A("Paste operations backup JSON");s&&Mn(s)}),document.getElementById("btn-ops-reset")?.addEventListener("click",()=>{window.confirm("Reset all operations data on this device? This cannot be undone.")&&(Ge=aa(),Z="",Be="",R("Operations data reset"))})}function nr(e,t){const s=!!S||q,n=t.dependsOn.map(p=>e.tasks.find(c=>c.id===p)?.title||p).filter(Boolean),a=As(t.skillIds),r=t.status==="failed"||t.status==="blocked",i=t.status!=="running"&&t.status!=="done",o=e.status!=="running"&&!q;return`
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${l(t.title||"Untitled task")}</div>
        ${It(t.status)}
      </div>
      <div class="network-task-meta">
        <span>👤 ${l(Zs(e,t.assigneeAccountId))}</span>
        ${n.length?`<span>⛓ After: ${l(n.join(", "))}</span>`:""}
        ${a?`<span>✦ ${l(a)}</span>`:""}
      </div>
      ${t.instructions?`<div class="network-task-instructions">${l(t.instructions)}</div>`:""}
      ${t.error?`<details class="network-details" open>
              <summary>Error</summary>
              <div class="network-result error">${pt(t.error)}</div>
            </details>`:""}
      ${t.result?`<details class="network-details" ${t.status==="done"?"":"open"}>
              <summary>Result</summary>
              <div class="network-result">${pt(t.result)}</div>
            </details>`:""}
      <div class="network-task-actions">
        ${r?`<button class="btn sm primary" data-network-retry-task="${l(t.id)}" ${s?"disabled":""}>↻ Retry</button>`:""}
        ${i?`<button class="btn sm" data-network-reassign-task="${l(t.id)}" ${s?"disabled":""}>Reassign</button>`:""}
        <span class="picker-foot-spacer"></span>
        ${o?`<button class="btn sm" data-network-edit-task="${l(t.id)}" ${s?"disabled":""}>Edit</button>`:""}
        ${o?`<button class="btn sm danger" data-network-delete-task="${l(t.id)}" ${s?"disabled":""}>Delete</button>`:""}
      </div>
    </article>
  `}function ar(){const e=T;if(!e)return`
      <header class="app-header">
        ${re()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <div class="header-title">Muse Network</div>
              <div class="header-sub">${Ut?"Loading project from your computer…":"Project unavailable"}</div>
            </div>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${Ut?"Loading project…":"This project could not be loaded. Go back and try again."}</div>
      </main>
      ${de()}
      ${ue()}
    `;const t=!!S,s=e.status==="running",n=e.status==="paused",a=!s&&!q,r=!s&&!n&&!q&&e.tasks.length>0&&e.members.length>0,i=e.tasks.filter(p=>p.status==="done").length,o=`
    <div class="network-controls">
      ${q?'<button class="btn sm primary" disabled><span class="pulse-dot"></span> Auto-planning…</button>':s?`<button class="btn sm" id="btn-network-pause" ${t?"disabled":""}>⏸ Pause</button>
               <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:n?`<button class="btn sm primary" id="btn-network-resume" ${t?"disabled":""}>▶ Resume</button>
                 <button class="btn sm danger" id="btn-network-cancel" ${t?"disabled":""}>Cancel Run</button>`:`<button class="btn sm" id="btn-network-plan" ${t||e.members.length===0?"disabled":""} title="Ask the coordinator/integrator to propose tasks from the goal and member responsibilities">✦ Auto-plan</button>
                 <button class="btn sm primary" id="btn-network-run" ${t||!r?"disabled":""} title="${e.tasks.length===0?"Add tasks or Auto-plan first":e.members.length===0?"Add team members first":"Run this project on your computer"}">▶ ${e.status==="done"||e.status==="failed"||e.status==="cancelled"?"Run Again":"Run"}</button>`}
      <button class="btn sm" id="btn-network-edit-project" ${t||!a?"disabled":""} title="${s?"Pause the run before editing the project":"Edit name, goal, and team"}">Edit Project</button>
      <button class="btn sm danger" id="btn-network-delete-project" ${t||s||q?"disabled":""}>Delete</button>
    </div>
    ${q?'<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Auto-planning on your computer…</div><div class="transfer-banner-sub">Proposed tasks will appear below. Review and edit them before you Run.</div></div></div></div>':s?`<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Project is running on your computer (${i}/${e.tasks.length} tasks done).</div><div class="transfer-banner-sub">Keep Muse Manager open there. This board refreshes automatically.</div></div></div></div>`:""}
  `;return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${l(e.name||"Untitled project")}</div>
            <div class="header-sub">${l(ea(e.status))} · ${e.members.length} members · ${i}/${e.tasks.length} tasks done</div>
          </div>
        </div>
        <div class="header-actions">
          ${It(e.status)}
          <button class="icon-btn" id="btn-network-refresh-project" aria-label="Refresh project" ${Ut?"disabled":""}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${o}
      <div class="card network-section">
        <h2>Goal</h2>
        <p style="margin-bottom:0">${l(e.goal||"No goal set. Edit the project to add one.")}</p>
      </div>
      <div class="card network-section">
        <h2>Team</h2>
        ${e.members.length===0?'<p style="margin-bottom:0">No members yet. Edit the project and pick signed-in accounts.</p>':`<div class="network-member-list">
                ${e.members.map(p=>{const c=B?.accounts.find(g=>g.id===p.accountId),m=As(p.skillIds);return`
                    <div class="network-member-row">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${c?.avatarUrl?`<img src="${l(c.avatarUrl)}" alt="" />`:l(Ee(p.alias||c?.alias||"M"))}</div>
                        ${c?`<span class="sw-status-dot ${tt(c)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${l(p.alias||c?.alias||p.accountId)}</span>
                          <span class="badge ${p.role==="integrator"?"ok":p.role==="coordinator"?"working":""}">${l(p.role)}</span>
                        </div>
                        <div class="network-member-sub">${l(p.responsibility||"No responsibility set")}${m?` · ✦ ${l(m)}`:""}</div>
                      </div>
                    </div>`}).join("")}
              </div>`}
      </div>
      <div class="network-section-head">
        <h2>Task Board</h2>
        <button class="btn sm primary" id="btn-network-add-task" ${t||!a?"disabled":""} title="${s?"Pause the run before adding tasks":"Add a task"}">+ Add Task</button>
      </div>
      ${e.tasks.length===0?'<div class="card"><p style="margin-bottom:0">No tasks yet. Tap <strong>Auto-plan</strong> to have the team propose tasks from the goal, review and edit them here, then Run — or add tasks manually.</p></div>':`<div class="network-task-list">${e.tasks.map(p=>nr(e,p)).join("")}</div>`}
      ${e.finalResult?`<div class="card network-section">
              <h2>Final Result</h2>
              <div class="network-result">${pt(e.finalResult)}</div>
            </div>`:""}
      <div class="card network-section">
        <h2>Activity</h2>
        ${e.activityLog.length===0?'<p style="margin-bottom:0">No activity yet.</p>':`<div class="network-activity-list">
                ${[...e.activityLog].reverse().slice(0,80).map(p=>`
                  <div class="network-activity-row">
                    <span class="network-activity-time">${l(nt(p.atMs))}</span>
                    <span>${l(p.message)}</span>
                  </div>`).join("")}
              </div>`}
      </div>
    </main>
    ${de()}
    ${ue()}
    ${an()}
    ${ir()}
    ${rr()}
    ${rn()}
  `}function an(){const e=U;if(!e)return"";const t=Ms(),s=new Map(e.members.map(o=>[o.accountId,o])),n=e.members.filter(o=>!t.some(p=>p.id===o.accountId)),a=!Q.some(o=>o.id===e.id)&&T?.id!==e.id,r=S==="save",i=(o,p,c,m,g)=>{const v=s.get(o),f=!!v;return`
      <div class="network-editor-member ${f?"selected":""}">
        <label class="network-editor-member-head">
          <input type="checkbox" class="skill-check" data-network-member-toggle="${l(o)}"
            data-network-member-alias="${l(p)}" ${f?"checked":""} ${m||f?"":"disabled"} />
          <span class="avatar sm">${c?`<img src="${l(c)}" alt="" />`:l(Ee(p))}</span>
          <span class="sw-meta">
            <span class="sw-name-row"><span class="sw-name">${l(p)}</span>${g?`<span class="badge warn">${l(g)}</span>`:""}</span>
          </span>
        </label>
        ${v?`<div class="network-editor-member-fields">
                <div class="field">
                  <label>Responsibility</label>
                  <input type="text" data-network-member-responsibility="${l(o)}"
                    placeholder="e.g. Research and draft the outline"
                    value="${l(v.responsibility)}" />
                </div>
                <div class="network-editor-inline">
                  <div class="field" style="flex:1">
                    <label>Role</label>
                    <select class="network-select" data-network-member-role="${l(o)}">
                      <option value="worker" ${v.role==="worker"?"selected":""}>Worker</option>
                      <option value="integrator" ${v.role==="integrator"?"selected":""}>Integrator (combines everyone's work)</option>
                      <option value="coordinator" ${v.role==="coordinator"?"selected":""}>Coordinator (plans &amp; assigns)</option>
                    </select>
                  </div>
                  <button class="btn sm" data-network-member-skills="${l(o)}" type="button">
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
        ${t.length===0&&n.length===0?'<div class="empty-state" style="padding:18px 10px">No accounts yet; add and sign in to accounts on your computer first.</div>':t.map(o=>i(o.id,o.alias,o.avatarUrl,o.authState!=="logged_out",o.authState==="logged_out"?"Signed out":o.authState==="unknown"?"Sign-in unknown":"")).join("")+n.map(o=>i(o.accountId,o.alias||o.accountId,null,!1,"Not in account list")).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-count">${e.members.length} member${e.members.length===1?"":"s"} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-editor" ${r?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-project" ${r?"disabled":""}>${r?"Saving…":a?"Create Project":"Save Project"}</button>
      </div>
    </div>
  `}function ir(){const e=D,t=T;if(!e||!t)return"";const s=!t.tasks.some(o=>o.id===e.id),n=S==="save",a=t.tasks.filter(o=>o.id!==e.id),r=new Map(t.tasks.map(o=>[o.id,o])),i=o=>{const p=new Set,c=[o];for(;c.length>0;){const m=c.pop();if(m===e.id)return!0;if(!p.has(m)){p.add(m);for(const g of r.get(m)?.dependsOn??[])c.push(g)}}return!1};return`
    <div class="switcher-backdrop" id="network-task-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${s?"Add task":"Edit task"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-task"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${s?"Add Task":"Edit Task"}</span>${It(e.status)}</div>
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
            ${t.members.map(o=>`<option value="${l(o.accountId)}" ${e.assigneeAccountId===o.accountId?"selected":""}>${l(o.alias||o.accountId)} (${l(o.role)})</option>`).join("")}
          </select>
        </div>
        <div class="network-editor-label">Depends on (must finish first)</div>
        ${a.length===0?'<div class="picker-hint" style="padding:0 0 8px">No other tasks yet.</div>':`<div class="network-dep-list">
                ${a.map(o=>{const p=i(o.id)&&!e.dependsOn.includes(o.id);return`
                  <label class="switcher-item skill-item ${p?"disabled":""}">
                    <input type="checkbox" class="skill-check" data-network-task-dep="${l(o.id)}"
                      ${e.dependsOn.includes(o.id)?"checked":""} ${p?"disabled":""} />
                    <span class="sw-meta">
                      <span class="sw-name-row"><span class="sw-name">${l(o.title||"Untitled task")}</span>${It(o.status)}</span>
                      <span class="skill-sub">${l(Zs(t,o.assigneeAccountId))}${p?" · would create a dependency cycle":""}</span>
                    </span>
                  </label>`}).join("")}
              </div>`}
        <div class="network-editor-inline" style="margin-top:10px">
          <button class="btn sm" id="btn-network-task-skills" type="button">✦ Task Skills${e.skillIds.length?` (${e.skillIds.length})`:""}</button>
          ${e.skillIds.length?`<span class="network-member-sub">✦ ${l(As(e.skillIds))}</span>`:""}
        </div>
        ${e.error?`<div class="network-result error" style="margin-top:10px">${pt(e.error)}</div>`:""}
        ${e.result?`<details class="network-details"><summary>Current result</summary><div class="network-result">${pt(e.result)}</div></details>`:""}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-task" ${n?"disabled":""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-task" ${n?"disabled":""}>${n?"Saving…":s?"Add Task":"Save Task"}</button>
      </div>
    </div>
  `}function rr(){const e=T;if(!e||!ke)return"";const t=e.tasks.find(n=>n.id===ke);if(!t)return"";const s=!!S;return`
    <div class="switcher-backdrop" id="network-reassign-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Reassign task">
      <div class="sheet-grabber-wrap" id="btn-close-network-reassign"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>Reassign Task</span></div>
      </div>
      <div class="picker-hint">Choose who should take over “${l(t.title||"this task")}” (currently ${l(Zs(e,t.assigneeAccountId))}).</div>
      <div class="switcher-list">
        ${e.members.length===0?'<div class="empty-state" style="padding:20px 12px">No team members yet. Edit the project to add members first.</div>':e.members.map(n=>{const a=B?.accounts.find(i=>i.id===n.accountId),r=t.assigneeAccountId===n.accountId;return`
                    <button class="switcher-item ${r?"active":""}" data-network-reassign-to="${l(n.accountId)}" ${s||r?"disabled":""}>
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${a?.avatarUrl?`<img src="${l(a.avatarUrl)}" alt="" />`:l(Ee(n.alias||a?.alias||"M"))}</div>
                        ${a?`<span class="sw-status-dot ${tt(a)}"></span>`:""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${l(n.alias||a?.alias||n.accountId)}</span><span class="badge">${l(n.role)}</span>${r?'<span class="badge ok">Current</span>':""}</div>
                        <div class="sw-quota-mini"><span>${l(n.responsibility||"No responsibility set")}</span></div>
                      </div>
                    </button>`}).join("")}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-network-reassign">Cancel</button>
      </div>
    </div>
  `}function ma(){if(kt&&O.length===0)return'<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>';const e=On(O,Is);return e.length===0?`<div class="empty-state" style="padding:20px 12px">${O.length===0?"No skills in your library yet. Import a SKILL.md file from a chat's Skills picker or Skills & Plugins on your computer.":"No skills match your search."}</div>`:e.map(t=>{const s=$s(t),n=De.includes(t.id),a=[`/${t.slug}`,t.description].filter(Boolean).join(" · ");return`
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
      `}).join("")}function rn(){if(!be)return"";const e=be.kind==="task"?"this task":(()=>{const t=U?.members.find(s=>s.accountId===be?.accountId);return t?.alias?`“${t.alias}”`:"this member"})();return`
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
      <div class="switcher-list" id="network-skill-list">${ma()}</div>
      <div class="picker-foot">
        <span class="picker-count" id="network-skill-count">${De.length} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-skills">Cancel</button>
        <button class="btn sm primary" id="btn-apply-network-skills">Apply Skills</button>
      </div>
    </div>
  `}function or(){const e=B?.groups??[];return`
    <header class="app-header">
      ${re()}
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
  `}function lr(e){const t=Kt.get(e)||B?.groups.find(a=>a.id===e),s=Jn(t);zt=s.fp;const n=t?.members??[];return`
    <header class="app-header">
      ${re()}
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
      ${Qn()}
      <div class="composer-pill">
        <button class="composer-inline-btn voice-wave-btn ${Jt==="group-input"?"listening":""}" id="btn-voice-group" type="button" title="Voice to text" aria-label="Voice input">
          ${ln}
        </button>
        <textarea id="group-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message the group; @mention members or @Muse…"></textarea>
        <button id="btn-send-group" class="send-btn" ${ze?"disabled":""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${de()}
    ${ue()}
  `}function cr(){const e=h?B?.accounts.find(o=>o.id===h):null,t=e?.quotaDetail,s=e?Xt(e):null,n=Xs.get(`${h||""}:settings`),a=n?.tabs??[],r=n?.items??[],i=n?.actions??[];return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${e?.avatarUrl?`<img src="${l(e.avatarUrl)}" alt="" />`:l(Ee(e?.alias||"M"))}</div>
            ${e?`<span class="sw-status-dot ${tt(e)}"></span>`:""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${l(e?.alias||"Muse")} · Account Settings</span>
              <svg class="header-chevron ${W?"open":""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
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
                ${a.map(o=>`<button class="sub-tab ${o.active?"active":""}" data-open-settings-href="${l(o.href||"")}" data-open-settings-label="${l(o.label)}">${l(o.label)}</button>`).join("")}
              </div>`:""}
        ${i.length>0?`<div class="action-pills">
                ${i.slice(0,6).map(o=>`<button class="chip" data-open-settings-label="${l(o.label)}">${l(o.label)}</button>`).join("")}
              </div>`:""}
        ${$e&&!n?`<div class="skeleton-wrap">
                <div class="skel-bubble" style="width:100%;height:54px"></div>
                <div class="skel-bubble" style="width:100%;height:54px"></div>
              </div>`:r.length>0?`<div class="spaces-list">
                  ${r.slice(0,20).map(o=>`
                    <button class="space-card" data-open-settings-href="${l(o.href||"")}" data-open-settings-label="${l(o.title)}">
                      <div class="space-card-meta">
                        <div class="space-card-title">${l(o.title)}</div>
                        ${o.subtitle?`<div class="space-card-sub">${l(o.subtitle)}</div>`:""}
                      </div>
                      ${o.isToggle?`<span class="badge ${o.checked?"ok":""}">${o.checked?"On":"Off"}</span>`:'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>'}
                    </button>
                  `).join("")}
                </div>`:n?.summaryText?`<div class="summary-pre">${l(n.summaryText)}</div>`:`<p style="margin-bottom:0">Could not read this account's web settings yet; tap ↻ at the top-right to retry or Show on Computer above to view directly.</p>`}
      </div>
    </main>
    ${de()}
    ${ue()}
  `}function dr(){const e=y?.config;return`
    <header class="app-header">
      ${re()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-from-relay" aria-label="Back">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div>
            <div class="header-title">Muse Relay Settings</div>
            <div class="header-sub">${l(Y.hostOnline?"Computer online":Y.error||"Waiting to connect")}</div>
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
        <div class="kv-row"><span>Round-Trip Latency</span><span>${Y.latencyMs!=null?`${Y.latencyMs} ms`:"-"}</span></div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button id="btn-copy-pair-url" class="btn" style="flex:1">Copy Pairing Link</button>
          <button id="btn-reconnect" class="btn primary" style="flex:1">Reconnect</button>
          <button id="btn-unpair" class="btn danger" style="flex:1">Unpair</button>
        </div>
      </div>
      <div class="card">
        <h2>About Muse Manager</h2>
        <p style="margin-bottom:0">• <strong>iPhone Safari</strong>: Tap Share at the bottom, then Add to Home Screen, for full-screen instant access with pairing remembered.<br/>• <strong>Open source</strong>: <a href="${zn}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);font-weight:600">github.com/shantoaitools/muse-manager</a></p>
      </div>
    </main>
    ${de()}
    ${ue()}
  `}function on(e){if(w!=="account_chat"||h!==e)return!1;const t=B?.accounts.find(p=>p.id===e),s=document.getElementById("chat-messages-scroll");if(!t||!s)return!1;const n=Yn(t);if(n.fp===he||Array.from(s.querySelectorAll("audio, video")).some(p=>!p.paused&&!p.ended))return!0;const r=s.scrollHeight-s.scrollTop-s.clientHeight<120;he=n.fp,s.innerHTML=n.html,ba(),r&&(s.scrollTop=s.scrollHeight);const i=document.getElementById("chat-header-sub");if(i){const p=Xt(t);i.textContent=n.isWorking?"Muse is replying…":`${p.label}${Y.latencyMs!=null?` · ${Y.latencyMs}ms`:""}`}const o=document.getElementById("approval-banner-slot");return o&&(o.innerHTML=Vn(n.needsApproval,n.approvalDetail),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void ys("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void ys("deny"))),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void ga()),ha(s),fa(s),!0}function ur(e){if(w!=="group_chat"||ae!==e)return!1;const t=document.getElementById("chat-messages-scroll");if(!t)return!1;const s=Kt.get(e)||B?.groups.find(r=>r.id===e),n=Jn(s);if(n.fp===zt)return!0;const a=t.scrollHeight-t.scrollTop-t.clientHeight<120;return zt=n.fp,t.innerHTML=n.html,a&&(t.scrollTop=t.scrollHeight),!0}let An="";function k(e=!1){const t=document.getElementById("app");if(!t)return;const n=document.activeElement?.id||"",a=["chat-input","group-input","pair-url-input","skill-picker-search"],r=new Map;for(const p of a){const c=document.getElementById(p);c&&c.value&&r.set(p,c.value)}let i="";if(y?w==="group_chat"&&ae?i=lr(ae):w==="groups"?i=or():w==="network"?i=Ei():w==="network_project"?i=ar():w==="spaces"?(ct(),i=wi()):w==="account_settings"?(ct(),i=cr()):w==="relay_settings"?i=dr():(ct(),i=yi(h)):i=gi(),i===An){if(e){const p=document.getElementById("chat-messages-scroll");p&&(p.scrollTop=p.scrollHeight)}return}An=i,t.innerHTML=i;for(const[p,c]of r){const m=document.getElementById(p);m&&(m.value=c,m instanceof HTMLTextAreaElement&&Ke(m),p===n&&m.focus())}const o=document.getElementById("chat-messages-scroll");o&&e&&(o.scrollTop=o.scrollHeight),Or()}async function ce(e=!0){if(y)try{const t=h,s=await y.rpc("relay.snapshot"),n=JSON.stringify({a:s.accounts.map(i=>[i.id,i.alias,i.authState,i.botState,i.quotaPercent,i.quotaText]),g:s.groups.map(i=>[i.id,i.messageCount])});B=s,ct();const a=!t&&!!h,r=w==="network"||w==="network_project";a&&!r&&!qt()||!W&&!se&&!ne&&!qt()&&n!==rt&&w!=="account_chat"&&!r?(rt=n,k(a)):n!==rt&&(rt=n,h&&!on(h)&&!W&&!se&&!ne&&!qt()&&!r&&k(!1)),w==="account_chat"&&h&&(!ge.has(h)||h!==t)&&ie(h,!0)}catch(t){e||b(t instanceof Error?t.message:"Refresh failed")}}async function ie(e,t=!0){if(y)try{const s=ge.has(e),n=await y.rpc("relay.getChat",{accountId:e});if(ge.set(e,n),w==="account_chat"&&h===e){if(!on(e))k(!s);else if(!s){const a=document.getElementById("chat-messages-scroll");a&&(a.scrollTop=a.scrollHeight)}}}catch(s){t||b(s instanceof Error?s.message:"Failed to load conversation")}}async function ds(e,t=!0){if(y)try{const s=Kt.has(e),n=await y.rpc("relay.getGroup",{groupId:e});Kt.set(e,n),w==="group_chat"&&ae===e&&(ur(e)||k(!s))}catch(s){t||b(s instanceof Error?s.message:"Failed to load group chat")}}function pr(){Os&&window.clearInterval(Os);let e=0;Os=window.setInterval(()=>{!y||document.hidden||(e+=1,w==="account_chat"&&h?(ie(h,!0),e%4===0&&ce(!0)):w==="spaces"&&h&&St!==!1&&!jt&&!Ct?e%2===0&&Te(h,"refresh",void 0,!0):w==="group_chat"&&ae?ds(ae,!0):w==="network"||w==="network_project"?e%4===0&&ce(!0):ce(!0))},2400)}async function zs(e){jn(),y?.destroy(),y=new Na(e,t=>{Y=t;const s=document.getElementById("brand-status-text"),n=document.getElementById("btn-open-relay-settings");if(s&&n){const a=t.hostOnline?`${e.mode==="relay"?"E2EE":"LAN"}${t.latencyMs!=null?` · ${t.latencyMs}ms`:""}`:t.error?"Reconnecting":"Connecting";s.textContent=a;const r=n.querySelector(".conn-dot");r&&(r.className=`conn-dot ${xt()}`)}else{const a=document.querySelector(".conn-dot");a&&(a.className=`conn-dot ${xt()}`)}}),k(!1),await y.connect(),e.mode==="relay"?window.setTimeout(()=>void ce(!0),450):await ce(!1),pr()}function us(e){if(Ne(),h=e,mi(e),W=!1,J=!1,se=!1,ne=!1,st(),cn(),lt=!1,Le=[],Ye=null,fs(),w==="spaces"){k(!1),St!==!1?Te(e,"openSpaces"):Yt(e,!1);return}if(w==="account_settings"){k(!1),Wt(e,"settings",!1,{targetBucket:"settings"});return}w="account_chat",he="",k(!0),ie(e,!1)}async function Te(e,t,s,n=!1){if(!y||n&&(jt||Ct))return;Lt&&(window.clearTimeout(Lt),Lt=null);const a=++bt,r=i=>{jt=i;const o=document.getElementById("mobile-mirror-busy");o&&(o.style.display=i?"block":"none")};Ct=!0,n||r(!0);try{const i=is.get(e),o=t==="openSpaces"||t==="reload"?18e3:11e3,p=await y.rpc("relay.mobileMirror",{accountId:e,action:t,rx:s?.rx,ry:s?.ry,deltaY:s?.deltaY,lastHash:t==="refresh"?i?.frameHash:void 0},o);if(St=!0,n&&a<bt)return;if(p.unchanged&&i){is.set(e,{...i,title:p.title||i.title,url:p.url||i.url});return}const c=!!i?.snapshotDataUrl,m=p.snapshotDataUrl?p:{...p,snapshotDataUrl:i?.snapshotDataUrl,frameHash:p.frameHash||i?.frameHash};if(is.set(e,m),!n&&a===bt&&r(!1),w==="spaces"&&h===e){const g=document.getElementById("mobile-mirror-img"),v=vs(m.snapshotDataUrl);g&&c&&v?(g.style.transition="",g.style.transform="",g.src=v):k(!1)}(t==="tap"||t==="openSpaces"||t==="back")&&(Lt=window.setTimeout(()=>{Lt=null,w==="spaces"&&h===e&&!jt&&!Ct&&Te(e,"refresh",void 0,!0)},950))}catch(i){const o=i instanceof Error?i.message:String(i);/Unknown Relay command|unknown/i.test(o)?(St=!1,w==="spaces"&&h===e&&(a===bt&&r(!1),k(!1),Yt(e,!1))):!n&&a===bt&&b(o||"Space sync timed out; please retry")}finally{a===bt&&(Ct=!1,n||r(!1))}}async function Ln(e,t=!0){if(y){Fs=!0,J&&k(!1);try{const s=await y.rpc("relay.listThreads",{accountId:e},18e3);Mt.set(e,s),Array.isArray(s.spaces)&&s.spaces.length>0&&Es.set(e,{accountId:e,title:"Spaces",url:s.url,spaces:s.spaces,navTabs:s.navTabs,newSpaceLabel:s.newSpaceLabel})}catch(s){t||b(s instanceof Error?s.message:"Failed to sync side chat list")}finally{Fs=!1,(J||w==="account_chat")&&k(!1)}}}async function Yt(e,t=!0){if(y){$e=!0,w==="spaces"&&k(!1);try{const s=await y.rpc("relay.listSpaces",{accountId:e},2e4);Es.set(e,s)}catch(s){t||b(s instanceof Error?s.message:"Failed to sync Spaces list")}finally{$e=!1,w==="spaces"&&k(!1)}}}async function vt(e,t){if(!y||!h)return;const s=h,n=++Rt;yt+=1,je=!1,$e=!0,Pt="native",b(t?`Opening "${t}"…`:"Syncing current Space…",1600),H&&k(!1);try{const a=await y.rpc("relay.openSpace",{accountId:s,href:e||void 0,label:t||void 0,wantSnapshot:!1},3e4);if(n!==Rt||h!==s||w!=="spaces")return;H=a,a.messages&&a.messages.length>0&&ge.set(s,{accountId:s,title:a.title,url:a.url,isGenerating:!!a.isGenerating,hasPendingApproval:!1,messages:a.messages})}catch(a){n===Rt&&b(a instanceof Error?a.message:"Failed to open Space")}finally{n===Rt&&($e=!1,k(!1))}}async function it(e,t){if(!y||!h||!H||je)return;const s=h,n=++yt,a=H.title,r=H.cropRect||void 0;je=!0,k(!1);try{const i=await y.rpc("relay.interactSpace",{accountId:s,action:e,title:a,cropRect:r,rx:t?.rx,ry:t?.ry,deltaY:t?.deltaY,actId:t?.actId,label:t?.label,wantSnapshot:t?.wantSnapshot??(Pt==="snapshot"||e==="snapshot")},26e3);if(n!==yt||h!==s||w!=="spaces")return;H=i,i.messages&&i.messages.length>0&&ge.set(s,{accountId:s,title:i.title,url:i.url,isGenerating:!!i.isGenerating,hasPendingApproval:!1,messages:i.messages})}catch(i){n===yt&&b(i instanceof Error?i.message:"Failed to sync web action")}finally{n===yt&&(je=!1,k(!1))}}async function Us(e,t){if(!y||!h)return;const s=h;J=!1,w="account_chat",b(`Switching to "${t||"Conversation"}"…`,1400),k(!1);try{const n=await y.rpc("relay.selectThread",{accountId:s,href:e||void 0,label:t||void 0},22e3);ge.set(s,n),he="",h===s&&w==="account_chat"&&k(!0)}catch(n){b(n instanceof Error?n.message:"Failed to switch side chat")}}async function Wt(e,t,s=!0,n){if(y){$e=!0,(w==="spaces"||w==="account_settings")&&k(!1);try{const a=await y.rpc("relay.navigateSection",{accountId:e,section:t,url:n?.url,clickLabel:n?.clickLabel},22e3),r=n?.targetBucket??(t==="settings"||w==="account_settings"?"settings":"spaces");Xs.set(`${e}:${r}`,a)}catch(a){s||b(a instanceof Error?a.message:"Failed to load page")}finally{$e=!1,k(!1)}}}function Ae(e){if(Ne(),W=!1,J=!1,se=!1,ne=!1,lt=!1,Ye=null,e!=="network_project"&&(st(),cn()),e==="network"){w="network",k(!1),qe(!0),ce(!0);return}if(e==="groups"){w="groups",ae=null,k(!1),ce(!0);return}if(e==="spaces"){ct(),fs(),w="spaces",k(!1),h&&(St!==!1?Te(h,"openSpaces"):Yt(h,!1));return}if(e==="account_settings"){ct(),w="account_settings",k(!1),h&&Wt(h,"settings",!1,{targetBucket:"settings"});return}if(e==="relay_settings"){w="relay_settings",k(!1);return}if(ct(),w="account_chat",he="",k(!0),h){const t=h;y?.rpc("relay.navigateSection",{accountId:t,section:"chat"}).catch(()=>{}),ie(t,!0)}}const ln='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><circle cx="8.2" cy="12" r="0.9" fill="currentColor" stroke="none"/><path d="M11 9.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13.8 7.6a6.2 6.2 0 0 1 0 8.8"/></svg>';let ot=null,Jt=null;function Ne(){if(ot){const e=ot;ot=null;try{e.onresult=null,e.onerror=null,e.onend=null,e.stop()}catch{}}Jt=null,document.querySelectorAll(".voice-wave-btn.listening").forEach(e=>e.classList.remove("listening"))}function Bn(e,t){if(Jt===e){Ne();return}Ne();const s=window.SpeechRecognition||window.webkitSpeechRecognition;if(!s){b("Voice recognition is not supported in this browser — use your keyboard's voice key instead",2600);return}const n=document.getElementById(e);if(!n)return;const a=n.value;try{const r=new s;r.lang=navigator.language||"en-US",r.interimResults=!0,r.continuous=!1,ot=r,Jt=e,t.classList.add("listening"),b("Listening — please speak…",1800),r.onresult=i=>{if(ot!==r)return;let o="";for(let c=0;c<i.results.length;c++)o+=i.results[c][0]?.transcript||"";const p=document.getElementById(e);p&&o&&(p.value=a?`${a}${a.endsWith(" ")?"":" "}${o}`:o,p.style.height="auto",p.style.height=`${Math.min(p.scrollHeight,118)}px`)},r.onerror=i=>{ot===r&&(Ne(),i?.error&&i.error!=="aborted"&&i.error!=="no-speech"&&b("Voice recognition was denied or failed — check microphone permission",2400))},r.onend=()=>{ot===r&&Ne()},r.start()}catch{Ne(),b("Could not start voice input — check browser microphone permission",2400)}}function fa(e){e.querySelectorAll("[data-relay-option]").forEach(t=>{t.dataset.optBound!=="1"&&(t.dataset.optBound="1",t.addEventListener("click",()=>{const s=(t.dataset.relayOption||"").trim();if(!s||!h||!y)return;const n=Array.from((t.closest(".msg-options")||t.parentElement||document).querySelectorAll("[data-relay-option]"));n.forEach(r=>{r.disabled=!0}),t.classList.add("picked");const a=h;(async()=>{try{await y.rpc("relay.clickOption",{accountId:a,label:s}),b(`Selected: ${s}`),window.setTimeout(()=>h===a&&void ie(a,!0),850)}catch(r){n.forEach(i=>{i.disabled=!1}),t.classList.remove("picked"),b(r instanceof Error?r.message:"Option click failed",2400)}})()}))}),e.querySelectorAll("[data-relay-open-space-title]").forEach(t=>{t.dataset.spBound!=="1"&&(t.dataset.spBound="1",t.addEventListener("click",()=>{const s=(t.dataset.relayOpenSpaceHref||"").trim(),n=(t.dataset.relayOpenSpaceTitle||"Space").trim();h&&(w="spaces",k(),vt(s,n))}))})}function ha(e){e.querySelectorAll(".msg-img").forEach(t=>{t.addEventListener("click",()=>{const s=Ws(t.getAttribute("src"));s&&(Ye=s,k(!1))})})}async function ys(e="allow"){if(!(!h||!y))try{const t=await y.rpc("relay.approvePending",{accountId:h,decision:e});b(e==="deny"?t?.denied?"Approval denied":"Deny command sent":t?.approved?"Approval allowed":"Allow command sent"),window.setTimeout(()=>h&&void ie(h,!0),900)}catch(t){b(t instanceof Error?t.message:"Approval action failed")}}async function ga(){if(!h||!y)return;const e=h;try{await y.rpc("relay.stopGeneration",{accountId:e}),b("Stop command sent"),window.setTimeout(()=>h===e&&void ie(e,!0),600)}catch(t){b(t instanceof Error?t.message:"Failed to stop")}}async function mr(){if(!h||!y)return;const e=h,t=document.getElementById("btn-load-earlier");t&&(t.disabled=!0,t.textContent="Loading earlier history…");try{const s=await y.rpc("relay.loadEarlierChat",{accountId:e},2e4);ge.set(e,s),w==="account_chat"&&h===e&&(he="",on(e))}catch(s){b(s instanceof Error?s.message:"Failed to load earlier history"),t&&(t.disabled=!1,t.textContent="↑ Load Earlier History")}}function ba(){document.getElementById("btn-load-earlier")?.addEventListener("click",()=>void mr()),document.getElementById("btn-sync-history-empty")?.addEventListener("click",()=>{h&&(b("Syncing this account's history…",1600),he="",ie(h,!1))})}function Ve(){const e=document.getElementById("transfer-banner-slot");e&&(e.innerHTML=Xn(),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{ee&&(Ss=ee.transferId),Ve()}));const t=document.getElementById("btn-transfer-chat");if(t){const s=ee?.status==="running"&&Je!==null;t.disabled=s,t.textContent=s?"⇄ Transferring…":"⇄ Transfer"}}function Rs(){Je!==null&&(window.clearInterval(Je),Je=null),rs=!1,os=0}function va(e){const t=ee;if(ee=e,e.status==="running"){qa(t,e)&&b(e.message,4500),Ve();return}if(!Ua(e.status)){Ve();return}if(Rs(),e.status==="succeeded"){b(e.message||`Chat transferred${e.targetAlias?` to “${e.targetAlias}”`:""} — the export was imported into a new chat there.`,6500),Ve();const n=e.targetAccountId;n&&B?.accounts.some(a=>a.id===n)?(ge.delete(n),Mt.delete(n),Dt.delete(n),se=!1,w="account_chat",us(n),ce(!0)):(k(!1),ce(!0));return}const s=e.message||"Transfer failed on your computer. Nothing was switched.";b(e.exportPath&&!s.includes(e.exportPath)?`${s} Saved export file: ${e.exportPath}`:s,9e3),Ve(),document.getElementById("transfer-banner-slot")||k(!1)}function ya(){Rs(),Gn=Date.now(),Je=window.setInterval(()=>{fr()},Da),Ve()}async function fr(){if(!(!y||rs)){if(Fa(Gn,Date.now())){Rs(),Ve(),b("Transfer is taking longer than expected; it may still be running on your computer. Tap Transfer to check its status.",8e3);return}rs=!0;try{const e=await y.rpc("relay.transferStatus",{},15e3);os=0,va(Ys(e))}catch{os+=1,os===3&&b("Lost contact with your computer while checking Transfer; it keeps running there and this page will keep checking.",6e3)}finally{rs=!1}}}async function ka(){if(!y)return!1;try{const e=await y.rpc("relay.transferStatus",{},15e3),t=Ys(e);return t.status!=="running"?!1:(ee=t,se=!1,k(!1),b(t.message||"A chat transfer is already in progress on your computer.",5e3),ya(),!0)}catch(e){const t=e instanceof Error?e.message:"";return/unknown relay command/i.test(t)?(b("Update Muse Manager on your computer to use Transfer and Skills from mobile.",6e3),!0):!1}}async function hr(){if(!y||!h)return;if(ee?.status==="running"&&Je!==null){b(ee.message||"A chat transfer is already in progress.",4500);return}if(await ka())return;if(Dn(B?.accounts??[],h).length===0){b("No other signed-in account is available for Transfer. Sign in to another account on your computer first.",5500);return}W=!1,J=!1,ne=!1,se=!0,k(!1)}async function gr(e){if(!y||!h)return;const t=h,s=B?.accounts.find(n=>n.id===e)?.alias||"the target account";se=!1,k(!1),b(`Transferring this chat to “${s}”: exporting this chat first, then importing it into a new chat there. This can take a while.`,5500);try{const n=await y.rpc("relay.transferChat",{sourceAccountId:t,targetAccountId:e},25e3),a=Ys(n);ee=a,Ss="",k(!1),a.status==="running"?(a.message&&b(a.message,4500),ya()):va(a)}catch(n){const a=n instanceof Error?n.message:"Transfer failed to start.";if(/already in progress/i.test(a)&&await ka())return;b(a,8e3),k(!1)}}function Qt(){const e=document.getElementById("skill-picker-list");e&&(e.innerHTML=Zn());const t=et(O,te).length,s=document.getElementById("skill-picker-count");s&&(s.textContent=`${t} selected (max ${ut})`);const n=document.getElementById("btn-attach-skills");n&&(n.disabled=t===0||Pe||Gt||Qe);const a=document.getElementById("btn-import-skill");a&&(a.disabled=Pe,a.textContent=Pe?"Importing…":"Import skill file"),wa()}function wa(){document.querySelectorAll("[data-skill-attach-id]").forEach(e=>{e.addEventListener("change",()=>{const t=O.find(s=>s.id===e.dataset.skillAttachId);t&&(te=Pa(et(O,te),t),Qt())})})}async function br(){if(!(!y||!h)){if(Qe){b("Skills are already being attached to the chat. Please wait for it to finish.");return}W=!1,J=!1,se=!1,ne=!0,xs="",te=[],Gt=!0,k(!1);try{const e=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(e?.skills)?e.skills:[],te=et(O,te)}catch(e){const t=e instanceof Error?e.message:"Failed to load skills from your computer.";b(/unknown relay command/i.test(t)?"Update Muse Manager on your computer to use Transfer and Skills from mobile.":t,6500)}finally{Gt=!1,ne&&Qt()}}}async function vr(e){if(!y||Pe)return;let t="";try{t=await e.text()}catch{b("That skill file could not be read on this device.",5e3);return}const s=Ka(e.name,t);if(!s.ok){b(s.error,5500);return}Pe=!0,Qt();try{const n=await y.rpc("relay.importSkill",{filename:e.name,content:t},6e4);O=Array.isArray(n?.skills)?n.skills:O;const a=n?.skill;if(a&&a.enabled){const r=et(O,te);!r.includes(a.id)&&r.length<ut?te=[...r,a.id]:te=r}else te=et(O,te);b(a?.name?`Imported skill “${a.name}” into your library on your computer.`:"Imported the skill file into your library on your computer.",5e3)}catch(n){b(n instanceof Error?n.message:"Skill import failed.",7e3)}finally{Pe=!1,ne&&Qt()}}async function yr(){if(!y||!h||Qe)return;const e=et(O,te);if(e.length===0){b("Select at least one enabled skill to attach.",4500);return}const t=h;Qe=!0,ne=!1,k(!1),b("Attaching skill(s) to this chat on your computer…",4500);try{const s=await y.rpc("relay.attachSkills",{accountId:t,skillIds:e},12e4),n=(s?.skillNames??[]).filter(Boolean).join(", ");s?.method==="content"?b(`File attach unavailable — sent skill content into the chat instead${n?`: ${n}`:""}.`,6500):b(`Attached skill file(s) to the chat${n?`: ${n}`:""}.`,6500),window.setTimeout(()=>{h===t&&ie(t,!0)},900)}catch(s){const n=s instanceof Error?s.message:"Could not attach the selected skill(s).";b(/timed out/i.test(n)?"Attaching skills timed out waiting for your computer; check the chat before retrying so skills are not sent twice.":n,8e3)}finally{Qe=!1,k(!1)}}const kr=3e3,wr=900*1e3;let ss=0,ns=0,Gs=!1;function Ns(e){return JSON.parse(JSON.stringify(e))}function K(){try{if(typeof crypto<"u"&&typeof crypto.randomUUID=="function")return crypto.randomUUID()}catch{}return`net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`}function $a(e){const t=String(e||"draft");return["draft","ready","running","paused","done","failed","cancelled"].includes(t)?t:"draft"}function $r(e){const t=String(e||"pending");return["pending","running","done","failed","blocked"].includes(t)?t:"pending"}function _s(e){return Array.isArray(e)?e.map(t=>String(t)).filter(Boolean):[]}function Ue(e){const t=e?.project??e;if(!t||typeof t!="object")return null;const s=t;if(!s.id)return null;const n=Array.isArray(s.members)?s.members:[],a=Array.isArray(s.tasks)?s.tasks:[],r=Array.isArray(s.activityLog)?s.activityLog:[];return{id:String(s.id),name:String(s.name||""),goal:String(s.goal||""),status:$a(s.status),members:n.filter(i=>i&&typeof i=="object").map(i=>{const o=i,p=String(o.role||"worker");return{accountId:String(o.accountId||""),alias:String(o.alias||""),responsibility:String(o.responsibility||""),role:["worker","integrator","coordinator"].includes(p)?p:"worker",skillIds:_s(o.skillIds)}}).filter(i=>i.accountId),tasks:a.filter(i=>i&&typeof i=="object").map(i=>{const o=i;return{id:String(o.id||K()),title:String(o.title||""),instructions:String(o.instructions||""),assigneeAccountId:String(o.assigneeAccountId||""),dependsOn:_s(o.dependsOn),status:$r(o.status),result:String(o.result||""),error:String(o.error||""),skillIds:_s(o.skillIds)}}),finalResult:String(s.finalResult||""),activityLog:r.filter(i=>i&&typeof i=="object").map(i=>{const o=i;return{atMs:Number(o.atMs)||0,message:String(o.message||"")}}).filter(i=>i.message),createdAtMs:Number(s.createdAtMs)||0,updatedAtMs:Number(s.updatedAtMs)||0}}function Er(e){if(!e||typeof e!="object")return null;const t=e;if(!t.id)return null;const s={};if(t.taskCounts&&typeof t.taskCounts=="object")for(const[n,a]of Object.entries(t.taskCounts)){const r=Number(a);Number.isFinite(r)&&(s[n]=r)}return{id:String(t.id),name:String(t.name||""),goal:String(t.goal||""),status:$a(t.status),memberCount:Number(t.memberCount)||0,taskCounts:s,updatedAtMs:Number(t.updatedAtMs)||0}}function js(e){return/unknown relay command|unknown command|not implemented|unsupported.*command/i.test(e)}function Ea(e,t){const s=e instanceof Error?e.message:String(e||"");return js(s)?"Update Muse Manager on your computer to use Muse Network from mobile. Your desktop version does not support it yet.":s||t}function Ce(e,t){b(Ea(e,t),7e3)}function z(){(w==="network"||w==="network_project")&&k(!1)}function Et(){const t=document.querySelector(".main-scroll")?.scrollTop??0;k(!1);const s=document.querySelector(".main-scroll");s&&t>0&&(s.scrollTop=t)}function _e(e){const t=T;T=e;const s={id:e.id,name:e.name,goal:e.goal,status:e.status,memberCount:e.members.length,taskCounts:{total:e.tasks.length,pending:e.tasks.filter(a=>a.status==="pending").length,running:e.tasks.filter(a=>a.status==="running").length,done:e.tasks.filter(a=>a.status==="done").length,failed:e.tasks.filter(a=>a.status==="failed").length,blocked:e.tasks.filter(a=>a.status==="blocked").length},updatedAtMs:e.updatedAtMs},n=Q.findIndex(a=>a.id===e.id);n>=0?Q[n]=s:Q=[s,...Q],t&&t.id===e.id&&t.status==="running"&&(e.status==="done"||e.status==="failed"||e.status==="cancelled")&&b(e.status==="done"?`Muse Network project “${e.name}” is done. The final result is on the board.`:e.status==="failed"?`Muse Network project “${e.name}” failed. Check the task board for errors and Retry.`:`Muse Network project “${e.name}” was cancelled.`,7e3),oe()}function st(){_t!==null&&(window.clearInterval(_t),_t=null),ls=!1,cs=0}function Sa(){return!!(w==="network_project"&&T&&(q||T.status==="running"))}function oe(){if(!Sa()){st();return}_t===null&&(_t=window.setInterval(()=>{Sr()},kr))}async function Sr(){if(!y||ls||document.hidden)return;const e=T?.id;if(!e||w!=="network_project"){st();return}if(!(q&&bs&&Date.now()>bs&&(q=!1,S==="plan"&&(S=""),b("Auto-plan is taking longer than expected; it may still be running on your computer. Refresh the project to check for proposed tasks.",8e3),z(),oe(),!Sa()))){ls=!0;try{const t=await y.rpc("relay.networkGet",{projectId:e},15e3);cs=0;const s=Ue(t);if(!s||s.id!==e||w!=="network_project")return;_e(s),q&&S!=="plan"&&(s.tasks.length>0||s.status==="ready"||s.status==="done"||s.status==="failed"||s.status==="cancelled")&&(q=!1,b("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500),oe()),qt()||Et(),oe()}catch(t){const s=t instanceof Error?t.message:"";if(js(s)){q=!1,st(),Ce(t,"Muse Network is unavailable.");return}cs+=1,cs===3&&b("Lost contact with your computer while checking Muse Network; the project keeps running there and this page will keep checking.",6e3)}finally{ls=!1}}}async function ts(e=!1){if(!(!y||kt)&&!(Gs&&!e)){kt=!0;try{const t=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(t?.skills)?t.skills:O,Gs=!0}catch{}finally{kt=!1}}}async function qe(e=!0){if(!y)return;const t=++ns;gs=!0,w==="network"&&k(!1);try{const s=await y.rpc("relay.networkList",{},2e4);if(t!==ns)return;Q=(Array.isArray(s?.projects)?s.projects:[]).map(Er).filter(n=>!!n).sort((n,a)=>a.updatedAtMs-n.updatedAtMs),Hs=!0,Ot=""}catch(s){if(t!==ns)return;Hs=!0,Ot=Ea(s,"Failed to load Muse Network projects."),e&&b(Ot,7e3)}finally{t===ns&&(gs=!1,w==="network"&&k(!1))}}async function ks(e,t=!0){if(!y)return;const s=++ss;Ut=!0,w==="network_project"&&!T&&k(!1);try{const n=await y.rpc("relay.networkGet",{projectId:e},2e4);if(s!==ss)return;const a=Ue(n);if(!a)throw new Error("Your computer returned an unreadable Muse Network project.");_e(a),ts(!1).then(()=>{w==="network_project"&&!qt()&&Et()})}catch(n){if(s!==ss)return;t&&Ce(n,"Failed to load the Muse Network project.")}finally{s===ss&&(Ut=!1,z(),oe())}}function xr(e){W=!1,J=!1,se=!1,ne=!1,T?.id!==e&&(T=null,q=!1,st()),U=null,D=null,ke="",be=null,w="network_project",k(!1),oe(),ks(e,!0)}function Ir(){st(),U=null,D=null,ke="",be=null,w="network",k(!1),qe(!1)}function cn(){U=null,D=null,ke="",be=null}function Tn(){const e=Date.now();U={id:K(),name:"",goal:"",status:"draft",members:[],tasks:[],finalResult:"",activityLog:[],createdAtMs:e,updatedAtMs:e},ts(!1),k(!1)}function Mr(){T&&(U=Ns(T),ts(!1),k(!1))}function Nt(){const e=U;if(!e)return;const t=document.getElementById("network-project-name");t&&(e.name=t.value);const s=document.getElementById("network-project-goal");s&&(e.goal=s.value),document.querySelectorAll("[data-network-member-responsibility]").forEach(n=>{const a=e.members.find(r=>r.accountId===n.dataset.networkMemberResponsibility);a&&(a.responsibility=n.value)}),document.querySelectorAll("[data-network-member-role]").forEach(n=>{const a=e.members.find(r=>r.accountId===n.dataset.networkMemberRole);a&&(a.role=n.value)})}async function Ar(){if(!y||!U||S)return;Nt();const e=Ns(U);if(e.name=e.name.trim(),e.goal=e.goal.trim(),!e.name){b("Give the project a name first.",4500);return}if(!e.goal){b("Describe the project goal so the team knows what to deliver.",4500);return}if(e.members.length===0){b("Pick at least one signed-in account for the team.",4500);return}e.members=e.members.map(s=>({...s,alias:B?.accounts.find(n=>n.id===s.accountId)?.alias||s.alias,responsibility:s.responsibility.trim()}));const t=new Set(e.members.map(s=>s.accountId));e.tasks=e.tasks.map(s=>({...s,assigneeAccountId:t.has(s.assigneeAccountId)?s.assigneeAccountId:""})),e.updatedAtMs=Date.now(),S="save",k(!1);try{const s=await y.rpc("relay.networkSave",{project:e},3e4),n=Ue(s)||e;U=null,_e(n),w="network_project",b(`Saved Muse Network project “${n.name}”.`,4500),k(!1),oe(),qe(!1)}catch(s){Ce(s,"Failed to save the Muse Network project."),z()}finally{S==="save"&&(S=""),z()}}async function xa(e,t){if(!y||S)return!1;e.updatedAtMs=Date.now(),S="save",z();try{const s=await y.rpc("relay.networkSave",{project:e},3e4),n=Ue(s)||e;return _e(n),t&&b(t,4500),!0}catch(s){return Ce(s,"Failed to save the Muse Network project."),!1}finally{S==="save"&&(S=""),z(),oe()}}function Lr(){T&&(D={id:K(),title:"",instructions:"",assigneeAccountId:T.members[0]?.accountId||"",dependsOn:[],status:"pending",result:"",error:"",skillIds:[]},ts(!1),k(!1))}function Br(e){const t=T?.tasks.find(s=>s.id===e);t&&(D=JSON.parse(JSON.stringify(t)),ts(!1),k(!1))}function ps(){const e=D;if(!e)return;const t=document.getElementById("network-task-title");t&&(e.title=t.value);const s=document.getElementById("network-task-instructions");s&&(e.instructions=s.value);const n=document.getElementById("network-task-assignee");n&&(e.assigneeAccountId=n.value);const a=document.querySelectorAll("[data-network-task-dep]");a.length>0&&(e.dependsOn=Array.from(a).filter(r=>r.checked).map(r=>r.dataset.networkTaskDep||"").filter(Boolean))}async function Tr(){if(!T||!D)return;ps();const e={...D,title:D.title.trim(),instructions:D.instructions.trim(),dependsOn:D.dependsOn.filter(a=>a!==D?.id)};if(!e.title){b("Give the task a title first.",4500);return}const t=Ns(T),s=t.tasks.findIndex(a=>a.id===e.id);s>=0?t.tasks[s]=e:t.tasks.push(e),await xa(t,s>=0?`Saved task “${e.title}”.`:`Added task “${e.title}”.`)&&(D=null,z())}async function Cr(e){if(!T||S)return;const t=T.tasks.find(n=>n.id===e);if(!t||!window.confirm(`Delete task “${t.title||"Untitled task"}”?`))return;const s=Ns(T);s.tasks=s.tasks.filter(n=>n.id!==e).map(n=>({...n,dependsOn:n.dependsOn.filter(a=>a!==e)})),await xa(s,`Deleted task “${t.title||"Untitled task"}”.`)}async function Rr(){if(!y||!T||S||q)return;const e=T;if(!(e.tasks.length>0&&!window.confirm("Auto-plan will ask the coordinator/integrator on your computer to propose tasks from the goal and member responsibilities. Existing tasks may be replaced. Continue?"))){q=!0,bn=Date.now(),bs=bn+wr,S="plan",z(),oe(),b("Auto-planning on your computer… proposed tasks will appear on the board.",5e3);try{const t=await y.rpc("relay.networkPlan",{projectId:e.id},18e4);S==="plan"&&(S="");const s=Ue(t);s&&_e(s),s&&s.tasks.length===0&&s.status!=="failed"?(q=!0,bs=Date.now()+12e4,b("Auto-planning on your computer… proposed tasks will appear on the board.",6e3)):(q=!1,b("Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",6500)),z()}catch(t){const s=t instanceof Error?t.message:"";if(/timed out|timeout|aborted/i.test(s)&&!js(s)){S==="plan"&&(S=""),b("Auto-plan is taking a while; it may still be running on your computer. This board will keep checking for proposed tasks.",8e3),z(),oe();return}q=!1,S==="plan"&&(S=""),Ce(t,"Auto-plan failed on your computer."),z()}finally{oe()}}}async function Nr(){if(!y||!T||S||q)return;const e=T.id;S="run",z();try{const t=await y.rpc("relay.networkRun",{projectId:e},6e4),s=Ue(t);s&&_e(s),b("Muse Network project is running on your computer.",5e3),s&&s.status!=="running"&&window.setTimeout(()=>{w==="network_project"&&T?.id===e&&ks(e,!1)},3e3)}catch(t){const s=t instanceof Error?t.message:"";/timed out|timeout|aborted/i.test(s)&&!js(s)?(b("Starting the run timed out waiting for your computer; checking the board for its status.",7e3),ks(e,!1)):Ce(t,"Failed to run the Muse Network project.")}finally{S==="run"&&(S=""),z(),oe()}}async function Bt(e,t,s){if(!y||!T||S)return;const n=T.id;if(!(e==="cancel"&&!window.confirm("Cancel this Muse Network run? Tasks that already finished keep their results."))){S=e,z();try{const a={projectId:n,action:e};t&&(a.taskId=t),s&&(a.accountId=s);const r=await y.rpc("relay.networkControl",a,6e4),i=Ue(r);i&&_e(i),e==="reassignTask"&&(ke=""),b(e==="pause"?"Project paused.":e==="resume"?"Project resumed on your computer.":e==="cancel"?"Project run cancelled.":e==="retryTask"?"Retrying the task on your computer.":"Task reassigned.",4500)}catch(a){Ce(a,"That Muse Network action failed on your computer.")}finally{S===e&&(S=""),z(),oe()}}}async function jr(){if(!y||!T||S)return;const e=T;if(window.confirm(`Delete Muse Network project “${e.name||"Untitled project"}”? This cannot be undone.`)){S="delete",z();try{await y.rpc("relay.networkDelete",{projectId:e.id},3e4),st(),q=!1,Q=Q.filter(t=>t.id!==e.id),T=null,cn(),w="network",b(`Deleted Muse Network project “${e.name}”.`,4500),k(!1),qe(!1)}catch(t){Ce(t,"Failed to delete the Muse Network project."),z()}finally{S==="delete"&&(S=""),z()}}}function ws(){const e=document.getElementById("network-skill-list");e&&(e.innerHTML=ma());const t=document.getElementById("network-skill-count");t&&(t.textContent=`${De.length} selected`),Ia()}function Ia(){document.querySelectorAll("[data-network-skill-id]").forEach(e=>{e.addEventListener("change",()=>{const t=e.dataset.networkSkillId;t&&(De=e.checked?Array.from(new Set([...De,t])):De.filter(s=>s!==t),ws())})})}async function Cn(e,t){be=e,De=[...t],Is="",k(!1),kt=!0,ws();try{if(!y)return;const s=await y.rpc("relay.listSkills",{},2e4);O=Array.isArray(s?.skills)?s.skills:O,Gs=!0}catch(s){Ce(s,"Failed to load skills from your computer.")}finally{kt=!1,be&&ws()}}function Pr(){const e=be;if(e){if(e.kind==="task"&&D)D.skillIds=[...De];else if(e.kind==="member"&&U&&e.accountId){const t=U.members.find(s=>s.accountId===e.accountId);t&&(t.skillIds=[...De])}be=null,k(!1)}}function Dr(){sr(),document.getElementById("btn-network-new")?.addEventListener("click",Tn),document.getElementById("btn-network-new-empty")?.addEventListener("click",Tn),document.getElementById("btn-network-refresh")?.addEventListener("click",()=>{qe(!0)}),document.getElementById("btn-network-retry-list")?.addEventListener("click",()=>{qe(!0)}),document.querySelectorAll("[data-open-network-project]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.openNetworkProject;r&&xr(r)})}),document.getElementById("btn-back-network")?.addEventListener("click",Ir),document.getElementById("btn-network-refresh-project")?.addEventListener("click",()=>{T&&ks(T.id,!0)}),document.getElementById("btn-network-edit-project")?.addEventListener("click",Mr),document.getElementById("btn-network-plan")?.addEventListener("click",()=>{Rr()}),document.getElementById("btn-network-run")?.addEventListener("click",()=>{Nr()}),document.getElementById("btn-network-pause")?.addEventListener("click",()=>{Bt("pause")}),document.getElementById("btn-network-resume")?.addEventListener("click",()=>{Bt("resume")}),document.getElementById("btn-network-cancel")?.addEventListener("click",()=>{Bt("cancel")}),document.getElementById("btn-network-delete-project")?.addEventListener("click",()=>{jr()}),document.getElementById("btn-network-add-task")?.addEventListener("click",Lr),document.querySelectorAll("[data-network-edit-task]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkEditTask;r&&Br(r)})}),document.querySelectorAll("[data-network-delete-task]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkDeleteTask;r&&Cr(r)})}),document.querySelectorAll("[data-network-retry-task]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkRetryTask;r&&Bt("retryTask",r)})}),document.querySelectorAll("[data-network-reassign-task]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkReassignTask;r&&(ke=r,k(!1))})}),document.querySelectorAll("[data-network-reassign-to]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkReassignTo;r&&ke&&Bt("reassignTask",ke,r)})});const e=()=>{ke="",k(!1)};document.getElementById("network-reassign-backdrop")?.addEventListener("click",e),document.getElementById("btn-close-network-reassign")?.addEventListener("click",e),document.getElementById("btn-cancel-network-reassign")?.addEventListener("click",e);const t=()=>{S!=="save"&&(U=null,k(!1))};document.getElementById("network-editor-backdrop")?.addEventListener("click",t),document.getElementById("btn-close-network-editor")?.addEventListener("click",t),document.getElementById("btn-cancel-network-editor")?.addEventListener("click",t),document.getElementById("btn-save-network-project")?.addEventListener("click",()=>{Ar()}),document.getElementById("network-project-name")?.addEventListener("input",a=>{U&&(U.name=a.target.value)}),document.getElementById("network-project-goal")?.addEventListener("input",a=>{U&&(U.goal=a.target.value)}),document.querySelectorAll("[data-network-member-toggle]").forEach(a=>{a.addEventListener("change",()=>{const r=U,i=a.dataset.networkMemberToggle;!r||!i||(Nt(),a.checked?r.members.some(o=>o.accountId===i)||r.members.push({accountId:i,alias:a.dataset.networkMemberAlias||i,responsibility:"",role:r.members.length===0?"coordinator":"worker",skillIds:[]}):r.members=r.members.filter(o=>o.accountId!==i),k(!1))})}),document.querySelectorAll("[data-network-member-responsibility]").forEach(a=>{a.addEventListener("input",()=>Nt())}),document.querySelectorAll("[data-network-member-role]").forEach(a=>{a.addEventListener("change",()=>Nt())}),document.querySelectorAll("[data-network-member-skills]").forEach(a=>{a.addEventListener("click",()=>{const r=a.dataset.networkMemberSkills;if(!r||!U)return;Nt();const i=U.members.find(o=>o.accountId===r);Cn({kind:"member",accountId:r},i?.skillIds??[])})});const s=()=>{S!=="save"&&(D=null,k(!1))};document.getElementById("network-task-backdrop")?.addEventListener("click",s),document.getElementById("btn-close-network-task")?.addEventListener("click",s),document.getElementById("btn-cancel-network-task")?.addEventListener("click",s),document.getElementById("btn-save-network-task")?.addEventListener("click",()=>{Tr()}),document.getElementById("network-task-title")?.addEventListener("input",a=>{D&&(D.title=a.target.value)}),document.getElementById("network-task-instructions")?.addEventListener("input",a=>{D&&(D.instructions=a.target.value)}),document.getElementById("network-task-assignee")?.addEventListener("change",()=>{ps()}),document.querySelectorAll("[data-network-task-dep]").forEach(a=>{a.addEventListener("change",()=>ps())}),document.getElementById("btn-network-task-skills")?.addEventListener("click",()=>{D&&(ps(),Cn({kind:"task"},D.skillIds))});const n=()=>{be=null,k(!1)};document.getElementById("network-skill-backdrop")?.addEventListener("click",n),document.getElementById("btn-close-network-skills")?.addEventListener("click",n),document.getElementById("btn-cancel-network-skills")?.addEventListener("click",n),document.getElementById("btn-apply-network-skills")?.addEventListener("click",Pr),document.getElementById("network-skill-search")?.addEventListener("input",a=>{Is=a.target.value,ws()}),Ia()}function Or(){Dr(),ba(),document.getElementById("btn-pair-submit")?.addEventListener("click",()=>{const c=document.getElementById("pair-url-input")?.value||"",m=Nn(c,window.location.origin);if(!m){/^wss?:\/\//i.test(c.trim())||c.includes(".workers.dev")?b("This is a bare relay URL; go back to your computer, click Copy Public Pairing Link (includes room and key), then paste it",4e3):b("Could not recognize the pairing link; click Copy Pairing Link on your computer and paste the full link",3200);return}Pn(m),zs(m),b("Paired successfully; connecting to your computer…")}),document.querySelectorAll("[data-open-switcher]").forEach(c=>{c.addEventListener("click",()=>{J=!1,W=!W,k(!1)})}),document.getElementById("btn-open-threads")?.addEventListener("click",()=>{W=!1,J=!J,k(!1),J&&h&&Ln(h,!1)}),document.getElementById("threads-backdrop")?.addEventListener("click",()=>{J=!1,k(!1)}),document.getElementById("btn-close-threads")?.addEventListener("click",()=>{J=!1,k(!1)}),document.getElementById("btn-drawer-refresh-threads")?.addEventListener("click",()=>{h&&Ln(h,!1)}),document.getElementById("btn-open-relay-settings")?.addEventListener("click",()=>{Ae("relay_settings")}),document.getElementById("btn-back-from-relay")?.addEventListener("click",()=>{Ae("account_chat")}),document.getElementById("btn-drawer-new-chat")?.addEventListener("click",async c=>{if(!h||!y)return;const m=c.currentTarget?.dataset.newSideLabel||"";J=!1;try{m?(await Us("",m),b("New side chat started")):(await y.rpc("relay.newChat",{accountId:h}),ge.delete(h),Dt.delete(h),he="",b("New chat started"),k(!0),window.setTimeout(()=>h&&void ie(h,!0),1200))}catch(g){b(g instanceof Error?g.message:"Failed to start new chat")}}),document.querySelectorAll("[data-select-thread-idx]").forEach(c=>{c.addEventListener("click",()=>{Us(c.dataset.threadHref||"",c.dataset.threadLabel||"")})}),document.querySelectorAll("[data-open-muse-nav-label]").forEach(c=>{c.addEventListener("click",async()=>{if(!h)return;const m=c.dataset.openMuseNavHref||"",g=c.dataset.openMuseNavLabel||"";J=!1,/spaces/i.test(m+" "+g)?Ae("spaces"):/settings/i.test(m+" "+g)?Ae("account_settings"):(w="spaces",k(!1),await Wt(h,"openItem",!1,{url:m,clickLabel:g,targetBucket:"spaces"}))})}),document.getElementById("btn-drawer-go-main")?.addEventListener("click",()=>{Us("https://muse.ai/","Main Chat")}),document.getElementById("btn-drawer-go-spaces")?.addEventListener("click",()=>Ae("spaces")),document.getElementById("btn-drawer-go-acc-settings")?.addEventListener("click",()=>Ae("account_settings")),document.querySelectorAll("[data-nav-tab]").forEach(c=>{c.addEventListener("click",()=>{const m=c.dataset.navTab;m&&Ae(m)})}),document.getElementById("btn-refresh-spaces")?.addEventListener("click",()=>{h&&Yt(h,!1)}),document.getElementById("btn-spaces-reload")?.addEventListener("click",()=>{h&&Yt(h,!1)}),document.getElementById("btn-spaces-live-current")?.addEventListener("click",()=>{vt("","")}),document.getElementById("btn-new-space")?.addEventListener("click",c=>{const m=c.currentTarget?.dataset.newSpaceLabel||"New Space";vt("",m)}),document.getElementById("btn-back-spaces-list")?.addEventListener("click",()=>{fs(),k(!1)}),document.getElementById("btn-refresh-space-detail")?.addEventListener("click",()=>{H&&it("refresh")}),document.getElementById("btn-refresh-space-empty")?.addEventListener("click",()=>{H&&vt(H.url||"",H.title||"")}),document.getElementById("btn-toggle-space-view")?.addEventListener("click",()=>{H&&(Pt==="snapshot"?(Pt="native",k(!1)):(Pt="snapshot",H.snapshotDataUrl?k(!1):it("snapshot",{wantSnapshot:!0})))}),document.getElementById("btn-mirror-back")?.addEventListener("click",()=>{h&&Te(h,"back")}),document.getElementById("btn-mirror-refresh")?.addEventListener("click",()=>{h&&Te(h,"reload")});const e=document.getElementById("mobile-mirror-stage");if(e){let c=0,m=0,g=!1,v=0;const f=($,u)=>{const N=(document.getElementById("mobile-mirror-img")||e).getBoundingClientRect();return N.width<20||N.height<20?null:{rx:Math.max(0,Math.min(1,($-N.left)/N.width)),ry:Math.max(0,Math.min(1,(u-N.top)/N.height)),rect:N}},E=($,u)=>{const M=e.getBoundingClientRect(),N=document.createElement("span");N.className="space-tap-dot",N.style.left=`${$-M.left}px`,N.style.top=`${u-M.top}px`,e.appendChild(N),window.setTimeout(()=>N.remove(),420)};e.addEventListener("touchstart",$=>{if($.touches.length!==1)return;g=!0,c=$.touches[0].clientX,m=$.touches[0].clientY;const u=document.getElementById("mobile-mirror-img");u&&(u.style.transition="none")},{passive:!0}),e.addEventListener("touchmove",$=>{if(!g||$.touches.length!==1)return;$.preventDefault();const u=$.touches[0].clientY-m,M=$.touches[0].clientX-c;if(Math.abs(u)>8&&Math.abs(u)>=Math.abs(M)){const N=document.getElementById("mobile-mirror-img");if(N){const ve=Math.max(-68,Math.min(68,Math.round(u*.35)));N.style.transform=`translateY(${ve}px)`}}},{passive:!1}),e.addEventListener("touchend",$=>{if(!g||!h)return;g=!1,v=Date.now();const u=document.getElementById("mobile-mirror-img"),M=$.changedTouches[0];if(!M){u&&(u.style.transition="transform 160ms ease",u.style.transform="");return}const N=M.clientX-c,ve=M.clientY-m,Se=f(M.clientX,M.clientY);if(!Se){u&&(u.style.transition="transform 160ms ease",u.style.transform="");return}if(Math.abs(ve)>=20&&Math.abs(ve)>=Math.abs(N)){const mt=Math.round(-ve*1.8);u&&(u.style.transition="transform 180ms ease",u.style.transform=""),Te(h,"scroll",{rx:Se.rx,ry:Se.ry,deltaY:mt})}else u&&(u.style.transition="transform 120ms ease",u.style.transform=""),Math.hypot(N,ve)<18&&(E(M.clientX,M.clientY),Te(h,"tap",{rx:Se.rx,ry:Se.ry}))}),e.addEventListener("click",$=>{if(Date.now()-v<500||!h)return;const u=f($.clientX,$.clientY);u&&(E($.clientX,$.clientY),Te(h,"tap",{rx:u.rx,ry:u.ry}))});let C=null,j=0;e.addEventListener("wheel",$=>{if($.preventDefault(),!h)return;j+=$.deltaY;const u=f($.clientX,$.clientY)||{rx:.5,ry:.5};C&&window.clearTimeout(C),C=window.setTimeout(()=>{const M=Math.round(j);j=0,h&&Math.abs(M)>=10&&Te(h,"scroll",{rx:u.rx,ry:u.ry,deltaY:M})},120)},{passive:!1})}const t=document.getElementById("space-live-iframe");t&&H&&H.spaceHtml&&(t.srcdoc=ki(H)),document.getElementById("btn-space-snap-refresh")?.addEventListener("click",()=>{it("snapshot",{wantSnapshot:!0})}),document.getElementById("btn-space-scroll-up")?.addEventListener("click",()=>{it("scroll",{deltaY:-440,wantSnapshot:!0})}),document.getElementById("btn-space-scroll-down")?.addEventListener("click",()=>{it("scroll",{deltaY:440,wantSnapshot:!0})}),document.getElementById("space-mirror-stage")?.addEventListener("click",c=>{if(je)return;const m=c.currentTarget,g=document.getElementById("space-mirror-img");if(!m||!g)return;const v=g.getBoundingClientRect();if(v.width<20||v.height<20)return;const f=Math.max(0,Math.min(1,(c.clientX-v.left)/v.width)),E=Math.max(0,Math.min(1,(c.clientY-v.top)/v.height)),C=document.createElement("span");C.className="space-tap-dot",C.style.left=`${f*100}%`,C.style.top=`${E*100}%`,m.appendChild(C),window.setTimeout(()=>C.remove(),480),it("tap",{rx:f,ry:E,wantSnapshot:!0})}),document.getElementById("btn-space-open-chat")?.addEventListener("click",()=>{w="account_chat",he="",k(!0),h&&ie(h,!0)}),document.getElementById("btn-spaces-focus-desktop")?.addEventListener("click",async()=>{if(!(!h||!y))try{await y.rpc("relay.navigateSection",{accountId:h,section:"focusDesktop"}),b("Brought this account to the foreground on your computer")}catch(c){b(c instanceof Error?c.message:"Failed to bring account to foreground on computer")}}),document.querySelectorAll("[data-open-space-label]").forEach(c=>{c.addEventListener("click",()=>{vt(c.dataset.openSpaceHref||"",c.dataset.openSpaceLabel||"")})}),document.querySelectorAll("[data-space-action]").forEach(c=>{c.addEventListener("click",()=>{vt("",c.dataset.spaceAction||"")})}),document.getElementById("btn-set-refresh-quota")?.addEventListener("click",async()=>{b("Syncing quota for all accounts…",1400);try{await y?.rpc("relay.refreshQuota",{})}catch{}rt="",await ce(!1),k(!1)}),document.getElementById("btn-set-reload-web")?.addEventListener("click",async()=>{if(!(!h||!y)){b("Refreshing this account's Muse page…",1500);try{await y.rpc("relay.navigateSection",{accountId:h,section:"reload"}),b("Page refreshed")}catch(c){b(c instanceof Error?c.message:"Failed to refresh page")}}}),document.getElementById("btn-set-open-muse-settings")?.addEventListener("click",()=>{h&&(b("Syncing this account's Muse web settings…",1500),Wt(h,"settings",!1,{targetBucket:"settings"}))}),document.getElementById("btn-set-focus-desktop")?.addEventListener("click",async()=>{if(!(!h||!y))try{await y.rpc("relay.navigateSection",{accountId:h,section:"focusDesktop"}),b("Brought this account to the foreground on your computer")}catch(c){b(c instanceof Error?c.message:"Failed to bring account to foreground on computer")}}),document.getElementById("btn-set-go-chat")?.addEventListener("click",()=>Ae("account_chat")),document.querySelectorAll("[data-open-settings-label]").forEach(c=>{c.addEventListener("click",async()=>{if(!h)return;const m=c.dataset.openSettingsHref||"",g=c.dataset.openSettingsLabel||"";b(`Syncing "${g}"…`,1400),await Wt(h,"openItem",!1,{url:m,clickLabel:g,targetBucket:"settings"})})}),document.getElementById("switcher-backdrop")?.addEventListener("click",()=>{W=!1,k(!1)}),document.getElementById("btn-close-sheet")?.addEventListener("click",()=>{W=!1,k(!1)}),document.querySelectorAll("[data-switch-account]").forEach(c=>{c.addEventListener("click",()=>{const m=c.dataset.switchAccount;m&&us(m)})}),document.getElementById("btn-sw-refresh")?.addEventListener("click",async()=>{b("Syncing status for all accounts…",1200);try{await y?.rpc("relay.refreshQuota",{})}catch{}rt="",await ce(!1),k(!1)}),document.getElementById("btn-sw-best")?.addEventListener("click",async()=>{if(y){W=!1,k(!1);try{const c=await y.rpc("relay.switchBest",{handoff:!1});c?.accountId&&(b(`Switched to best-quota account: ${c.alias||""}`),us(c.accountId))}catch(c){b(c instanceof Error?c.message:"Failed to switch"),k(!1)}}}),document.getElementById("btn-sw-acc-settings")?.addEventListener("click",()=>Ae("account_settings")),document.getElementById("btn-sw-relay-conn")?.addEventListener("click",()=>Ae("relay_settings")),document.getElementById("btn-refresh-snapshot")?.addEventListener("click",async()=>{b("Syncing computer status…",1200),rt="",await ce(!1),k(!1)}),document.querySelectorAll("[data-open-group]").forEach(c=>{c.addEventListener("click",()=>{const m=c.dataset.openGroup;m&&(ae=m,w="group_chat",zt="",k(!0),ds(m,!1))})}),document.getElementById("btn-back-groups")?.addEventListener("click",()=>{ae=null,w="groups",k(!1),ce(!0)}),document.getElementById("btn-refresh-chat")?.addEventListener("click",()=>{h&&(he="",ie(h,!1))}),document.getElementById("btn-refresh-group")?.addEventListener("click",()=>{ae&&(zt="",ds(ae,!1))}),document.getElementById("btn-new-chat")?.addEventListener("click",async()=>{if(!(!h||!y))try{await y.rpc("relay.newChat",{accountId:h}),ge.delete(h),Dt.delete(h),he="",b("New chat started"),k(!0),window.setTimeout(()=>h&&void ie(h,!0),1200)}catch(c){b(c instanceof Error?c.message:"Failed to start new chat")}}),document.getElementById("btn-handoff-chat")?.addEventListener("click",async()=>{if(!(!h||!y)){b("Extracting context and switching to best-quota account…");try{const c=await y.rpc("relay.switchBest",{currentAccountId:h,handoff:!0});c?.accountId&&(b(`Handoff switched to  ${c.alias||"Best-Quota Account"}`),us(c.accountId))}catch(c){b(c instanceof Error?c.message:"Cross-account handoff failed")}}}),document.getElementById("btn-transfer-chat")?.addEventListener("click",()=>{hr()}),document.getElementById("transfer-picker-backdrop")?.addEventListener("click",()=>{se=!1,k(!1)}),document.getElementById("btn-close-transfer-picker")?.addEventListener("click",()=>{se=!1,k(!1)}),document.getElementById("btn-cancel-transfer-picker")?.addEventListener("click",()=>{se=!1,k(!1)}),document.querySelectorAll("[data-transfer-target]").forEach(c=>{c.addEventListener("click",()=>{const m=c.dataset.transferTarget;m&&gr(m)})}),document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click",()=>{ee&&(Ss=ee.transferId),Ve()}),document.getElementById("btn-open-skill-picker")?.addEventListener("click",()=>{br()}),document.getElementById("skill-picker-backdrop")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("btn-close-skill-picker")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("btn-cancel-skill-picker")?.addEventListener("click",()=>{ne=!1,k(!1)}),document.getElementById("skill-picker-search")?.addEventListener("input",c=>{xs=c.target.value,Qt()}),wa(),document.getElementById("btn-import-skill")?.addEventListener("click",()=>{document.getElementById("skill-import-input")?.click()}),document.getElementById("skill-import-input")?.addEventListener("change",c=>{const m=c.target,g=m.files?.[0];m.value="",g&&vr(g)}),document.getElementById("btn-attach-skills")?.addEventListener("click",()=>{yr()}),document.getElementById("btn-approve-pending")?.addEventListener("click",()=>void ys("allow")),document.getElementById("btn-deny-pending")?.addEventListener("click",()=>void ys("deny")),document.getElementById("btn-stop-generation")?.addEventListener("click",()=>void ga()),document.getElementById("btn-voice-chat")?.addEventListener("click",c=>{Bn("chat-input",c.currentTarget)}),document.getElementById("btn-voice-group")?.addEventListener("click",c=>{Bn("group-input",c.currentTarget)});const s=document.getElementById("chat-messages-scroll");s&&(ha(s),fa(s)),document.getElementById("btn-close-lightbox")?.addEventListener("click",()=>{Ye=null,k(!1)}),document.getElementById("img-lightbox")?.addEventListener("click",c=>{c.target===c.currentTarget&&(Ye=null,k(!1))}),document.getElementById("btn-pick-photo")?.addEventListener("click",()=>{document.getElementById("chat-photo-input")?.click()}),document.getElementById("chat-photo-input")?.addEventListener("change",async c=>{const m=c.target,g=Array.from(m.files||[]).slice(0,2);m.value="";for(const v of g){if(Le.length>=2)break;const f=await pi(v);f&&Le.push(f)}k(!1)}),document.querySelectorAll("[data-remove-photo]").forEach(c=>{c.addEventListener("click",()=>{const m=Number(c.dataset.removePhoto);Number.isInteger(m)&&m>=0&&m<Le.length&&(Le.splice(m,1),k(!1))})}),document.getElementById("btn-toggle-prompts")?.addEventListener("click",()=>{lt=!lt,k(!1)}),document.querySelectorAll("[data-quick-prompt]").forEach(c=>{c.addEventListener("click",()=>{const m=document.getElementById("chat-input");if(!m)return;m.value=c.dataset.quickPrompt||"",Ke(m),lt=!1,k(!1);const g=document.getElementById("chat-input");g&&(g.value=c.dataset.quickPrompt||"",Ke(g),g.focus())})}),document.querySelectorAll("[data-mention]").forEach(c=>{c.addEventListener("click",()=>{const m=document.getElementById("group-input");if(!m)return;const g=c.dataset.mention||"";m.value=m.value?`${m.value.trimEnd()} ${g}`:g,Ke(m),m.focus()})});const n=document.getElementById("chat-input");n?.addEventListener("input",()=>Ke(n));const a=document.getElementById("group-input");a?.addEventListener("input",()=>Ke(a));const r=document.getElementById("app"),i=c=>{r?.classList.toggle("kb-open",c)};n?.addEventListener("focus",()=>i(!0)),n?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120)),a?.addEventListener("focus",()=>i(!0)),a?.addEventListener("blur",()=>window.setTimeout(()=>i(!1),120));const o=async()=>{Ne();const c=document.getElementById("chat-input");if(!c||!h||!y||ze)return;const m=c.value.trim(),g=Le.slice(0,2);if(!m&&g.length===0)return;const v=h;ze=!0,c.value="",Le=[],Ke(c),Dt.set(v,{text:m||"[Image]",atMs:Date.now()}),k(!0);const f=document.getElementById("btn-send-chat");f&&(f.disabled=!0);try{await y.rpc("relay.sendChat",g.length>0?{accountId:v,text:m,attachments:g}:{accountId:v,text:m},35e3),window.setTimeout(()=>h===v&&void ie(v,!0),900)}catch(E){b(E instanceof Error?E.message:"Failed to send")}finally{ze=!1;const E=document.getElementById("btn-send-chat");E&&(E.disabled=!1)}};document.getElementById("btn-send-chat")?.addEventListener("click",()=>void o()),n?.addEventListener("keydown",c=>{c.key==="Enter"&&!c.shiftKey&&!c.isComposing&&(c.preventDefault(),o())});const p=async()=>{Ne();const c=document.getElementById("group-input");if(!c||!ae||!y||ze)return;const m=c.value.trim();if(!m)return;const g=ae;ze=!0,c.value="",Ke(c);const v=document.getElementById("btn-send-group");v&&(v.disabled=!0);try{await y.rpc("relay.sendGroup",{groupId:g,text:m},35e3),await ds(g,!0)}catch(f){b(f instanceof Error?f.message:"Failed to send group message")}finally{ze=!1;const f=document.getElementById("btn-send-group");f&&(f.disabled=!1)}};document.getElementById("btn-send-group")?.addEventListener("click",()=>void p()),a?.addEventListener("keydown",c=>{c.key==="Enter"&&!c.shiftKey&&!c.isComposing&&(c.preventDefault(),p())}),document.getElementById("btn-copy-pair-url")?.addEventListener("click",async()=>{if(!y)return;const c=Ta(y.config);try{await navigator.clipboard.writeText(c),b("Full pairing link copied; open it directly in Safari")}catch{b("Just copy the link from the browser address bar",2800)}}),document.getElementById("btn-reconnect")?.addEventListener("click",()=>{y&&(zs(y.config),b("Reconnecting…"))}),document.getElementById("btn-unpair")?.addEventListener("click",()=>{y?.destroy(),y=null,B=null,ge.clear(),Mt.clear(),Es.clear(),fs(),Xs.clear(),Kt.clear(),h=null,ae=null,W=!1,J=!1,se=!1,ne=!1,Rs(),ee=null,O=[],te=[],Le=[],Ye=null,Ca(),b("Unpaired"),k(!1)})}window.addEventListener("message",e=>{const t=document.getElementById("space-live-iframe");if(!t||!t.contentWindow||e.source!==t.contentWindow)return;const s=e.data;!s||s.type!=="__muse_phone_space_act__"||!ms||s.nonce!==ms||w!=="spaces"||!H||je||it("clickAct",{actId:typeof s.actId=="string"?s.actId:"",label:typeof s.label=="string"?s.label:"",wantSnapshot:!1})});if("serviceWorker"in navigator&&window.location.protocol!=="file:"){let e=!1;navigator.serviceWorker.addEventListener("controllerchange",()=>{e||(e=!0,window.location.reload())}),window.addEventListener("load",()=>{navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"}).then(t=>{t.update().catch(()=>{}),document.addEventListener("visibilitychange",()=>{document.hidden||t.update().catch(()=>{})})}).catch(()=>{})})}const Ur=Ra(),Rn=Ur||La();Rn?zs(Rn):k(!1);

/* ROADPULSE 4.2 · My Trips: saved places, live ETA vs free-flow, on-device history, incidents on route.
   Everything personal stays in localStorage. Only coordinates go to /api/route and /api/incidents. */
(function(){
'use strict';
const LS_PLACES='rp-trips-places',LS_HIST='rp-trips-history',LS_CACHE='rp-trips-cache';
const CACHE_MS=5*60*1000,MAX_HIST=240;
const $=(s,r=document)=>r.querySelector(s);
const lang=()=>(window.RoadPulseState&&window.RoadPulseState.lang)||'el';
const t=(el,en)=>lang()==='en'?en:el;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function load(k,d){try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch{return d}}
function save(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch{}}
let places=load(LS_PLACES,[]);
let state={from:null,to:null,busy:false,result:null,error:'',addr:'',addrRes:[],addrBusy:false};

function slotName(slot,custom){return slot==='home'?t('Σπίτι','Home'):slot==='work'?t('Δουλειά','Work'):(custom||t('Άλλο','Other')).slice(0,24)}
function placeLabel(p){return p.slot==='home'||p.slot==='work'?slotName(p.slot):p.name}
function icon(p){return p.slot==='home'?'⌂':p.slot==='work'?'▣':'●'}
function raster(){return window.RoadPulseRasterActive||null}
function mapCenter(){const r=raster();if(r&&r.getCenter){const c=r.getCenter();if(c&&Number.isFinite(c.lat))return c}const s=window.RoadPulseState;return s&&s.center?s.center:null}

function addPlace(slot,name,lat,lon){
  if(!Number.isFinite(lat)||!Number.isFinite(lon))return;
  if(slot==='home'||slot==='work')places=places.filter(p=>p.slot!==slot);
  else places=places.filter(p=>!(p.slot==='other'&&p.name===name));
  places.push({id:Date.now().toString(36),slot,name:slot==='other'?name:'',lat:+lat.toFixed(5),lon:+lon.toFixed(5)});
  places=places.slice(-8);save(LS_PLACES,places);
  pickDefaults();render();
}
function removePlace(id){places=places.filter(p=>p.id!==id);save(LS_PLACES,places);pickDefaults(true);state.result=null;render()}
function pickDefaults(force){
  const home=places.find(p=>p.slot==='home'),work=places.find(p=>p.slot==='work');
  const exists=id=>places.some(p=>p.id===id);
  if(force||!exists(state.from))state.from=null;
  if(force||!exists(state.to))state.to=null;
  if(!state.from&&!state.to){
    if(home&&work){state.from=home.id;state.to=work.id}
    else if(places.length>=2){state.from=places[0].id;state.to=places[1].id}
  }
}
const byId=id=>places.find(p=>p.id===id);

/* geometry helpers: min distance (m) from point to polyline, local equirectangular projection */
function distToLine(lat,lon,coords){
  const k=Math.cos(lat*Math.PI/180),R=111320;let best=Infinity;
  const px=lon*k*R,py=lat*R;
  const step=coords.length>6000?3:1;
  let ax=coords[0][0]*k*R,ay=coords[0][1]*R;
  for(let i=step;i<coords.length;i+=step){
    const bx=coords[i][0]*k*R,by=coords[i][1]*R,dx=bx-ax,dy=by-ay,l2=dx*dx+dy*dy;
    let u=l2?((px-ax)*dx+(py-ay)*dy)/l2:0;u=Math.max(0,Math.min(1,u));
    const d=Math.hypot(px-(ax+u*dx),py-(ay+u*dy));if(d<best)best=d;
    ax=bx;ay=by;
  }
  return best;
}

/* history: per trip, per hour-of-day, on this device only */
function tripKey(a,b){return a.lat.toFixed(3)+','+a.lon.toFixed(3)+'>'+b.lat.toFixed(3)+','+b.lon.toFixed(3)}
function record(key,min,free){
  const h=load(LS_HIST,{});const arr=h[key]||[];const d=new Date();
  arr.push({d:d.getDay(),h:d.getHours(),m:min,f:free,ts:Date.now()});
  h[key]=arr.slice(-MAX_HIST);save(LS_HIST,h);
}
function typical(key){
  const arr=load(LS_HIST,{})[key]||[];const d=new Date(),h=d.getHours();
  const near=arr.filter(x=>Math.abs(x.h-h)<=1&&((x.d===0||x.d===6)===(d.getDay()===0||d.getDay()===6)));
  const median=a=>{const s=a.map(x=>x.m).sort((p,q)=>p-q);return s[Math.floor(s.length/2)]};
  const out={n:near.length,here:near.length>=3?median(near):null,best:null};
  const buckets={};
  arr.forEach(x=>{if((x.d===0||x.d===6)!==(d.getDay()===0||d.getDay()===6))return;(buckets[x.h]=buckets[x.h]||[]).push(x)});
  const ranked=Object.entries(buckets).filter(([,v])=>v.length>=2).map(([hh,v])=>({h:+hh,m:median(v),n:v.length})).sort((a,b)=>a.m-b.m);
  if(ranked.length>=2)out.best=ranked[0];
  return out;
}

async function getJSON(url){
  const r=await fetch(url,{headers:{Accept:'application/json'}});
  if(!r.ok){const e=new Error('http '+r.status);e.status=r.status;throw e}
  return r.json();
}
async function compute(force){
  const a=byId(state.from),b=byId(state.to);
  if(!a||!b||a.id===b.id)return;
  const key=tripKey(a,b);
  const cache=load(LS_CACHE,{});
  if(!force&&cache[key]&&Date.now()-cache[key].at<CACHE_MS){state.result=cache[key];state.error='';render();return}
  state.busy=true;state.error='';render();
  try{
    const route=await getJSON(`/api/route?fromLat=${a.lat}&fromLon=${a.lon}&toLat=${b.lat}&toLon=${b.lon}`);
    let incidents=[],incidentsOk=true;
    try{
      const coords=route.geometry.coordinates,mid=coords[Math.floor(coords.length/2)];
      const inc=await getJSON(`/api/incidents?lat=${mid[1]}&lon=${mid[0]}`);
      incidents=(inc.items||[]).map(i=>({...i,dist:distToLine(i.lat,i.lon,coords)})).filter(i=>i.dist<=150)
        .sort((x,y)=>(y.delaySeconds||0)-(x.delaySeconds||0)).slice(0,6)
        .map(i=>({id:i.id,lat:i.lat,lon:i.lon,type:i.type,description:i.description,from:i.from,to:i.to,delaySeconds:i.delaySeconds,dist:Math.round(i.dist)}));
    }catch{incidentsOk=false}
    const free=route.noTrafficMinutes,delay=route.trafficDelayMinutes;
    const res={at:Date.now(),key,minutes:route.minutes,free:Number.isFinite(free)?free:(Number.isFinite(delay)?Math.max(1,route.minutes-delay):null),
      delay:Number.isFinite(delay)?delay:null,km:route.distanceKm,aware:!!route.trafficAware,source:route.source,incidents,incidentsOk,
      geometry:route.geometry};
    if(res.aware)record(key,res.minutes,res.free);
    state.result=res;
    const c=load(LS_CACHE,{});
    // geometry is large: keep it in memory only, cache summary
    c[key]={...res,geometry:null};save(LS_CACHE,c);
  }catch(e){
    state.error=e.status===429?t('Πολλά αιτήματα. Δοκίμασε σε λίγο.','Too many requests. Try again shortly.'):t('Η διαδρομή δεν είναι διαθέσιμη αυτή τη στιγμή.','Route unavailable right now.');
  }
  state.busy=false;render();
}

function verdict(r){
  if(!r.aware)return{cls:'na',text:t('Χωρίς live κίνηση (εφεδρική πηγή).','No live traffic (fallback source).')};
  if(r.free==null||r.delay==null)return{cls:'na',text:t('Χρόνος με live κίνηση.','Time with live traffic.')};
  const ratio=r.delay/Math.max(1,r.free);
  if(ratio<0.12)return{cls:'ok',text:t('Ελεύθερα, φύγε όποτε θες.','Clear, leave whenever.')};
  if(ratio<0.35)return{cls:'slow',text:t('Μικρή καθυστέρηση.','Minor delay.')};
  return{cls:'heavy',text:t('Βαριά κίνηση. Αν μπορείς, περίμενε ή άλλαξε ώρα.','Heavy traffic. Wait or shift your time if you can.')};
}
const hh=h=>String(h).padStart(2,'0')+':00';

function render(){
  const root=$('#tripsRoot');if(!root)return;
  pickDefaults();
  const a=byId(state.from),b=byId(state.to),r=state.result;
  const chips=places.map(p=>`<span class="trip-chip" data-slot="${esc(p.slot)}">${icon(p)} ${esc(placeLabel(p))}<button type="button" data-del="${esc(p.id)}" aria-label="${esc(t('Διαγραφή','Delete'))}">×</button></span>`).join('');
  const opts=sel=>places.map(p=>`<option value="${esc(p.id)}"${p.id===sel?' selected':''}>${esc(placeLabel(p))}</option>`).join('');
  let body='';
  if(places.length<2){
    body=`<p class="trip-hint">${esc(t('Κέντρισε τον χάρτη στο σπίτι σου, πάτα «Σπίτι». Μετά στη δουλειά και «Δουλειά». Θα δεις αμέσως πόση ώρα θέλεις τώρα.','Center the map on your home and tap Home. Then on work and tap Work. You will see your trip time right away.'))}</p>`;
  }else{
    body=`<div class="trip-pair"><label><small>${esc(t('ΑΠΟ','FROM'))}</small><select id="tripFrom">${opts(state.from)}</select></label><button type="button" id="tripSwap" title="${esc(t('Αντιστροφή','Swap'))}">⇄</button><label><small>${esc(t('ΠΡΟΣ','TO'))}</small><select id="tripTo">${opts(state.to)}</select></label></div>`;
    if(state.busy)body+=`<div class="trip-card trip-loading">${esc(t('Υπολογισμός με live κίνηση...','Computing with live traffic...'))}</div>`;
    else if(state.error)body+=`<div class="trip-card trip-error">${esc(state.error)}</div>`;
    else if(r&&a&&b&&a.id!==b.id){
      const v=verdict(r),ty=typical(r.key);
      let hist='';
      if(ty.here!=null)hist+=`<div class="trip-row"><span>${esc(t('Τυπικά αυτή την ώρα','Typical at this hour'))}</span><b>${ty.here}′ <small>(${ty.n} ${esc(t('μετρήσεις','samples'))})</small></b></div>`;
      if(ty.best&&ty.here!=null&&ty.best.m<ty.here-1)hist+=`<div class="trip-row good"><span>${esc(t('Συνήθως πιο γρήγορα γύρω στις','Usually faster around'))}</span><b>${hh(ty.best.h)} · ${ty.best.m}′</b></div>`;
      if(ty.here==null)hist+=`<p class="trip-note">${esc(t('Κάθε φορά που ανοίγεις τη διαδρομή αποθηκεύεται στη συσκευή σου. Μετά από λίγες μέρες θα δεις τι ώρα συμφέρει να φεύγεις.','Each time you check this trip it is saved on your device. After a few days you will see the best time to leave.'))}</p>`;
      const inc=r.incidents&&r.incidents.length?`<div class="trip-inc"><b>${esc(t('Στη διαδρομή σου','On your route'))} · ${r.incidents.length}</b>${r.incidents.map(i=>`<button type="button" class="trip-inc-item" data-ilat="${i.lat}" data-ilon="${i.lon}" data-iid="${esc(i.id)}"><span>${esc(i.description||i.type)}</span><small>${esc([i.from,i.to].filter(Boolean).join(' → '))}${i.delaySeconds?' · +'+Math.max(1,Math.round(i.delaySeconds/60))+'′':''}</small></button>`).join('')}</div>`
        :r.incidentsOk?`<p class="trip-note ok">${esc(t('Κανένα καταγεγραμμένο συμβάν πάνω στη διαδρομή.','No reported incidents on your route.'))}</p>`:'';
      body+=`<div class="trip-card ${v.cls}"><div class="trip-eta"><strong>${r.minutes}′</strong><span>${esc(r.km)} km${r.delay!=null&&r.delay>0?` · <em>+${r.delay}′</em> ${esc(t('από ελεύθερη ροή','vs free flow'))}${r.free!=null?' ('+r.free+'′)':''}`:''}</span></div><p class="trip-verdict">${esc(v.text)}</p>${hist}${inc}<div class="trip-actions"><button type="button" id="tripShow">${esc(t('Δες στον χάρτη','Show on map'))} ↗</button><button type="button" id="tripRefresh">↻ ${esc(t('Ανανέωση','Refresh'))}</button></div><small class="trip-src">${esc(r.source||'')} · ${new Date(r.at).toLocaleTimeString(lang()==='en'?'en-GB':'el-GR',{hour:'2-digit',minute:'2-digit'})}</small></div>`;
    }else if(a&&b&&a.id!==b.id){
      body+=`<button type="button" class="trip-go" id="tripGo">${esc(t('Πόσο θέλω τώρα;','How long now?'))} ↗</button>`;
    }
  }
  root.innerHTML=`<div class="trip-head"><span>${esc(t('ΤΑ ΤΑΞΙΔΙΑ ΜΟΥ','MY TRIPS'))}</span><small>${esc(t('ΜΟΝΟ ΣΤΗ ΣΥΣΚΕΥΗ ΣΟΥ','STAYS ON YOUR DEVICE'))}</small></div>
  <div class="trip-chips">${chips||''}</div>
  <div class="trip-add"><select id="tripSlot"><option value="home">${esc(t('Σπίτι','Home'))}</option><option value="work">${esc(t('Δουλειά','Work'))}</option><option value="other">${esc(t('Άλλο...','Other...'))}</option></select><input id="tripName" maxlength="24" placeholder="${esc(t('Όνομα','Name'))}" hidden/><button type="button" id="tripHere">${esc(t('Κέντρο χάρτη','Map center'))}</button><button type="button" id="tripGps">◎ GPS</button></div>
  <form class="trip-addr" id="tripAddrForm"><input id="tripAddr" type="search" maxlength="100" value="${esc(state.addr)}" placeholder="${esc(t('Ή γράψε διεύθυνση, π.χ. Καραϊσκάκη 2Β','Or type an address'))}"/><button type="submit">${state.addrBusy?'…':esc(t('Βρες','Find'))}</button></form>
  ${state.addrRes.length?`<div class="trip-addr-res">${state.addrRes.map((x,i)=>`<button type="button" data-pick="${i}"><b>${esc(x.detail||x.name.split(',')[0])}</b><small>${esc(x.name)}</small></button>`).join('')}</div>`:''}
  ${body}`;
  wire(root);
}

function wire(root){
  const slot=$('#tripSlot',root),name=$('#tripName',root);
  slot.addEventListener('change',()=>{name.hidden=slot.value!=='other'});
  const nm=()=>slot.value==='other'?(name.value.trim()||t('Άλλο','Other')):'';
  $('#tripHere',root).addEventListener('click',()=>{const c=mapCenter();if(c)addPlace(slot.value,nm(),c.lat,c.lon)});
  $('#tripGps',root).addEventListener('click',()=>{
    if(!navigator.geolocation)return;
    navigator.geolocation.getCurrentPosition(p=>addPlace(slot.value,nm(),p.coords.latitude,p.coords.longitude),()=>{state.error=t('Δεν δόθηκε άδεια τοποθεσίας.','Location permission denied.');render()},{enableHighAccuracy:true,timeout:9000,maximumAge:30000});
  });
  $('#tripAddrForm',root).addEventListener('submit',async e=>{
    e.preventDefault();
    const v=$('#tripAddr',root).value.trim();state.addr=v;
    if(v.length<3)return;
    state.addrBusy=true;render();
    try{
      const c=mapCenter()||{lat:40.63,lon:22.94};
      const d=await getJSON('/api/search?'+new URLSearchParams({q:v,lang:lang(),lat:c.lat,lon:c.lon}));
      state.addrRes=(d.items||[]).slice(0,5);
      if(!state.addrRes.length)state.error=t('Δεν βρέθηκε η διεύθυνση.','Address not found.');
    }catch{state.error=t('Η αναζήτηση δεν είναι διαθέσιμη.','Search unavailable.')}
    state.addrBusy=false;render();
  });
  root.querySelectorAll('[data-pick]').forEach(b=>b.addEventListener('click',()=>{
    const x=state.addrRes[+b.dataset.pick];if(!x)return;
    const sl=$('#tripSlot',root).value,nm2=sl==='other'?(($('#tripName',root).value.trim())||x.detail||t('Άλλο','Other')):'';
    state.addrRes=[];state.addr='';state.error='';state.result=null;
    addPlace(sl,nm2,x.lat,x.lon);
    const r=raster();if(r)r.setView(x.lat,x.lon,Math.max(r.getZoom(),15));
  }));
  root.querySelectorAll('[data-del]').forEach(b=>b.addEventListener('click',()=>removePlace(b.dataset.del)));
  root.querySelectorAll('[data-ilat]').forEach(b=>b.addEventListener('click',()=>{
    const lat=+b.dataset.ilat,lon=+b.dataset.ilon;
    root.querySelectorAll('.trip-inc-item').forEach(x=>x.classList.toggle('is-selected',x===b));
    const rs=raster();if(rs)rs.setView(lat,lon,Math.max(rs.getZoom(),16),window.innerWidth>900?160:0,0);
    window.dispatchEvent(new CustomEvent('roadpulse:inspect-point',{detail:{kind:'incident',lat,lon,id:b.dataset.iid}}));
  }));
  const f=$('#tripFrom',root),to=$('#tripTo',root);
  if(f)f.addEventListener('change',()=>{state.from=f.value;state.result=null;state.error='';render()});
  if(to)to.addEventListener('change',()=>{state.to=to.value;state.result=null;state.error='';render()});
  const sw=$('#tripSwap',root);if(sw)sw.addEventListener('click',()=>{const x=state.from;state.from=state.to;state.to=x;state.result=null;state.error='';render();compute(false)});
  const go=$('#tripGo',root);if(go)go.addEventListener('click',()=>compute(false));
  const rf=$('#tripRefresh',root);if(rf)rf.addEventListener('click',()=>compute(true));
  const sh=$('#tripShow',root);if(sh)sh.addEventListener('click',()=>{
    const r=state.result,rs=raster();
    if(!r||!rs)return;
    if(r.geometry){rs.setRoute(r.geometry);if(rs.focusRoute)rs.focusRoute(r.geometry.coordinates)}
    else compute(true).then(()=>{const q=state.result;if(q&&q.geometry){rs.setRoute(q.geometry);if(rs.focusRoute)rs.focusRoute(q.geometry.coordinates)}});
  });
}

/* Map panel: start minimized so the map stays readable; one tap expands. */
function tuneAreaPanel(panel){
  if(panel.dataset.rpTuned)return;
  const head=$('.area-intel-head',panel),close=$('#areaIntelClose',panel);
  if(!head||!close)return;
  panel.dataset.rpTuned='1';
  const btn=document.createElement('button');
  btn.type='button';btn.className='area-intel-min';
  const sync=()=>{const m=panel.classList.contains('is-min');btn.textContent=m?'⌄':'⌃';btn.setAttribute('aria-label',m?t('Ανάπτυξη','Expand'):t('Σύμπτυξη','Collapse'));btn.setAttribute('aria-expanded',String(!m))};
  btn.addEventListener('click',()=>{panel.classList.toggle('is-min');sync()});
  head.addEventListener('click',e=>{if(panel.classList.contains('is-min')&&e.target!==close){panel.classList.remove('is-min');sync()}});
  close.parentNode.insertBefore(btn,close);
  panel.classList.add('is-min');sync();
}
let userInspect=false;
document.addEventListener('pointerdown',()=>{userInspect=true;setTimeout(()=>{userInspect=false},900)},true);
function keepPointVisible(lat,lon){
  const r=raster(),p=$('.area-intel'),host=$('#map');
  if(!r||!p||p.hidden||!host||!r.position)return;
  const hr=host.getBoundingClientRect(),pr=p.getBoundingClientRect();
  if(hr.width<520||pr.width===0)return;
  const pos=r.position(lat,lon),px=hr.left+pos.x,py=hr.top+pos.y;
  const covered=px>pr.left-28&&px<pr.right+28&&py>pr.top-28&&py<pr.bottom+28;
  if(!covered)return;
  const visibleW=Math.max(160,pr.left-hr.left-14);
  r.setView(lat,lon,r.getZoom(),hr.width/2-visibleW/2,0);
}
window.addEventListener('roadpulse:inspect-point',e=>{
  const d=e.detail||{},lat=Number(d.lat),lon=Number(d.lon);
  const user=userInspect;
  setTimeout(()=>{
    const p=$('.area-intel'),b=$('.area-intel-min');
    if(user&&p&&b&&p.classList.contains('is-min'))b.click();
    if(Number.isFinite(lat)&&Number.isFinite(lon))keepPointVisible(lat,lon);
  },80);
});
function watchPanel(){
  const check=()=>{const p=$('.area-intel');if(p)tuneAreaPanel(p)};
  new MutationObserver(check).observe(document.body,{childList:true,subtree:true});check();
}

document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('#incidentList [data-incident],#trafficIncidentList [data-incident]');
  if(!b)return;
  document.querySelectorAll('#incidentList .is-selected,#trafficIncidentList .is-selected').forEach(x=>x.classList.remove('is-selected'));
  b.classList.add('is-selected');
},true);
function wireSnapshotTiles(){
  const map=[['metricIncidents','incidents'],['metricDelay','incidents'],['metricParking','parking']];
  map.forEach(([id,view])=>{
    const el=document.getElementById(id),tile=el&&el.closest('.snapshot');
    if(!tile||tile.dataset.rpLink)return;
    tile.dataset.rpLink='1';tile.classList.add('is-link');tile.tabIndex=0;tile.setAttribute('role','button');
    const go=()=>{const b=document.querySelector('.top-nav [data-view="'+view+'"]');if(b)b.click()};
    tile.addEventListener('click',go);
    tile.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go()}});
  });
}
function mount(){
  wireSnapshotTiles();
  const pane=$('.side-tab[data-pane="traffic"]');
  if(!pane||$('#tripsRoot'))return;
  const box=document.createElement('section');box.id='tripsRoot';box.className='trips-card';
  pane.insertBefore(box,pane.firstChild);
  pickDefaults();render();
  if(state.from&&state.to){const c=load(LS_CACHE,{});const a=byId(state.from),b=byId(state.to);const k=a&&b?tripKey(a,b):null;if(k&&c[k]&&Date.now()-c[k].at<CACHE_MS){state.result=c[k];render()}}
  watchPanel();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
window.addEventListener('storage',e=>{if(e.key===LS_PLACES){places=load(LS_PLACES,[]);render()}});
})();

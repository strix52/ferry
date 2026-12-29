'use strict';
/* PART 1 OF 3: the look and the components.
   This file knows nothing about a server, about Windows or about sample data.
   It reads one state object (S) and calls one bridge object (io). Both are described in bridge.js.
   new Ferry.App({dev:'L'|'P', root, S, io}); call app.changed() after S changes. */
const Ferry=(()=>{
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
/* every value from S goes through esc() on its way into HTML, also times, IDs and codes */
const esc=s=>String(s??'').replace(/[&<>"'`]/g,c=>`&#${c.charCodeAt(0)};`);
/* only web addresses are links; only pictures can be a picture source */
const web=u=>{try{return /^https?:$/.test(new URL(u).protocol)&&/^https?:\/\//i.test(u)}catch{return false}};
const pict=u=>{u=String(u??'');return /^(https?:\/\/|blob:|data:image\/)/i.test(u)||!/^[^\/?#]*:/.test(u)?u:''};
const sel4=id=>`.row[data-id="${CSS.escape(id)}"]`;
const calm=()=>matchMedia('(prefers-reduced-motion:reduce)').matches;
const mem={get(k){try{return localStorage.getItem('fy.'+k)}catch{return null}},set(k,v){try{localStorage.setItem('fy.'+k,v)}catch{}}};
const CUT='cubic-bezier(.3,.05,.1,1)', MB=1048576, KB=1024, PAGE=60, BEFORE=40, AFTER=80, MEDIA=240, MANY=3, ALL=Symbol('all'), ASK=50, MAXFILE=1024*MB, MAXPINS=5;

/* ---------- icons: 20 grid, 2px, square ends ---------- */
const P={
 file:'M4 2h8l4 4v12H4zM11.5 2.500V7H16',photo:'M2 4h16v12H2zM2.500 14l5-5 4 4 2.500-2.500 3.500 3.500M13 7.500h1.500',folder:'M2 16V4h6l2 2.500h8V16z',
 find:'M8.500 3a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11zM12.500 12.500 18 18',set:'M2 6h9M15 6h3M2 14h3M9 14h9M11 3v6h4V3zM5 11v6h4v-6z',
 pin:'M6 2h8M7.500 2v6L5 11.500h10L12.500 8V2M10 11.500V18',x:'M4 4l12 12M16 4 4 16',plus:'M10 3v14M3 10h14',check:'M3 10.500l5 5L17 5',
 l:'M13 3l-7 7 7 7',r:'M7 3l7 7-7 7',save:'M10 2v10M5 7.500l5 5 5-5M3 17h14',grid:'M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z',
 up:'M10 18V4M4 9.500l6-6 6 6',down:'M10 2v14M4 10.500l6 6 6-6',back:'M18 10H4M9.500 4l-6 6 6 6',open:'M4 7l6 6 6-6',shut:'M4 13l6-6 6 6'};
const ic=n=>n==='more'?'<svg class="i dots" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 8.500h3v3H3zM8.500 8.500h3v3h-3zM14 8.500h3v3h-3z"/></svg>':`<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><path d="${P[n]}"/></svg>`;
const win=d=>`<svg class="i" viewBox="0 0 12 12" aria-hidden="true"><path d="${d}"/></svg>`;
const play='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6.200 2.500v15L18 10z"/></svg>';
const MARK='<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path class="ma" d="M2 3h12.500v2.200a2.600 2.600 0 0 0 0 5.200v2.800a2.600 2.600 0 0 0 0 5.200V21H2z"/><path class="mb" d="M30 29H17.500v-2.200a2.600 2.600 0 0 0 0-5.200v-2.800a2.600 2.600 0 0 0 0-5.200V11H30z"/></svg>';

/* ---------- words and numbers ---------- */
const size=b=>b===0?'Empty file':b>=1024*MB?(b/1024/MB).toFixed(b%(1024*MB)?1:0)+' GB':b>=10*MB?Math.round(b/MB)+' MB':b>=MB?(b/MB).toFixed(1)+' MB':Math.max(1,Math.round(b/KB))+' KB';
const amount=(p,b)=>`${b*p<1?'0 KB':size(b*p)} of ${size(b)}`;
const other=d=>d==='L'?'P':'L';
const isFile=i=>!i.text;
const label=i=>i.kind==='link'?i.text.replace(/^https?:\/\/(www\.)?/,''):i.text||i.name;
const short=(t,n=80)=>{t=String(t).replace(/\s+/g,' ');return t.length>n?t.slice(0,n-1)+'…':t};
const dayName=d=>d===0?'Today':d===1?'Yesterday':new Date(Date.now()-d*864e5).toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'});
const when=i=>(i.d?dayName(i.d)+' ':'')+(i.h??'');
const side=i=>i.from==='P'?'P':'L';
/* the stored rows behind one ticket, and the ID of one file inside it */
const ids=i=>(i.parts||[i]).map(r=>String(r.id));
const kid=(i,k)=>{const f=i.files?.[k];return f?.id!=null?String(f.id):i.files?`${i.id}/${k}`:String(i.id)};
const kindOf=t=>/^https?:\/\/\S+$/i.test(t)?'link':/^(?=.*\d)[A-Z0-9][A-Z0-9-]{3,23}$/i.test(t)?'code':'text';
const ext=n=>(/[^.\/]\.([a-z0-9]{1,8})$/i.exec(n)||[,''])[1];
const plural=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
/* long names are cut in the middle, so the end of the name and the extension stay */
const cutMid=(n,max)=>n.length<=max?n:n.slice(0,max-15).trimEnd()+'…'+n.slice(-14);
const mid=(n,q)=>{if(q||n.length<10)return `<span class="mid" dir="auto"><span>${hit(n,q)}</span></span>`;const k=n.length-Math.min(10,n.length>>1,(ext(n)||'').length+5);return `<span class="mid" dir="auto"><span>${esc(n.slice(0,k))}</span><b>${esc(n.slice(k))}</b></span>`};
const hit=(t,q)=>{t=String(t);if(!q)return esc(t);const k=t.toLowerCase().indexOf(q.toLowerCase());return k<0?esc(t):esc(t.slice(0,k))+'<mark>'+esc(t.slice(k,k+q.length))+'</mark>'+esc(t.slice(k+q.length))};
/* addresses inside a text are links; the punctuation that closes a sentence is not part of them */
const linked=(t,q)=>String(t).split(/(https?:\/\/[^\s<>"]+)/i).map((s,k)=>{if(!(k%2))return hit(s,q);const u=s.replace(/[.,;:!?)\]}'’”]+$/,'');return `<a href="${esc(u)}" target="_blank" rel="noopener" tabindex="-1" data-do="link">${hit(u,q)}</a>${esc(s.slice(u.length))}`}).join('');

const PRIME={text:'copy',code:'copy',link:'open',image:'view',set:'view',video:'view',pdf:'open',file:'open',batch:'list'};
const VERB={copy:'Copy',open:'Open',view:'View',list:'Show files',copylink:'Copy link',save:'Save',saveas:'Save as',folder:'Show in folder',path:'Copy path',there:'Open on laptop',pick:'Select text',pin:'Pin',del:'Delete'};
const BUSY={open:'Opening…',there:'Opening…',save:'Saving…',saveas:'Saving…',folder:'Opening…'};
const DONE={copy:'Copied',copylink:'Link copied',save:'Saved',saveas:'Saved',folder:'Shown in folder',path:'Path copied',there:'Opened on laptop',open:'Opened'};
const FAIL={copy:'Could not copy. Select the text instead.',copylink:'Could not copy. Select the text instead.',path:'Could not copy the path.',open:'The laptop could not open this file.',there:'The laptop could not open this file.',folder:'Could not find this file on the laptop.',save:'Could not save. Try again.',saveas:'Could not save. Try again.',pin:'Could not pin.',del:'Could not delete. Try again.',play:'Could not play this video here. Save it to watch it.'};

function verbs(i,dev){
  const v=[];
  if(i.gone)return ['del'];
  if(i.kind==='link'&&web(i.text))v.push('copylink');
  if(i.kind==='text'&&dev==='P')v.push('pick');
  if(isFile(i)){
    if(dev==='L'){if(PRIME[i.kind]==='view'&&!i.pics)v.push('open');v.push('folder');if(i.kind!=='batch')v.push('saveas','path')}
    else{v.push('save');if(i.kind!=='batch'&&i.kind!=='set')v.push('there')}
  }
  v.push('pin','del');return v;
}

/* Rows as the server stores them: one file each. Files from one sender that arrive close together become one ticket.
   The ticket takes the ID of its first row, and keeps every row in `parts`. */
function join(rows,gap=4000){
  const out=[];
  for(const r of rows){
    const g=out.at(-1),l=g?.at(-1),one=r=>!r.text&&!r.files&&!r.gone&&!r.x&&r.at!=null;
    if(l&&one(r)&&one(l)&&l.from===r.from&&r.at-l.at<=gap&&!r.pinned===!l.pinned)g.push(r);else out.push([r]);
  }
  return out.flatMap(p=>{
    if(p.length<2)return p;
    /* two or three mixed files stay apart; photos among them still go together */
    const im=p.filter(r=>r.kind==='image'),set=l=>({...l[0],at:l.at(-1).at,...pack(l.map(({id,name,size,kind,src})=>({id,name,size,kind,src})))[0],parts:l});
    if(im.length===p.length||p.length>MANY)return[set(p)];
    return p.filter(r=>r.kind!=='image'||r===im[0]).map(r=>r===im[0]&&im.length>1?set(im):r);
  });
}
const flat=l=>l.flatMap(i=>i.parts||[i]);
/* Files as the person picked them, to tickets: photos together; more than three mixed files as one. */
function pack(fs,folder){
  const im=fs.filter(f=>f.kind==='image'),sum=l=>l.reduce((s,f)=>s+f.size,0);
  if(im.length===fs.length&&fs.length>1)return[{kind:'set',name:plural(im.length,'photo'),folder,size:sum(im),pics:im.map(f=>[f.name,f.src]),files:im}];
  if(fs.length>MANY||(folder&&fs.length>1))return[{kind:'batch',name:plural(fs.length,'file'),folder,size:sum(fs),files:fs}];
  const rest=fs.filter(f=>f.kind!=='image'),out=im.length>1?pack(im):im.map(f=>({...f}));
  return out.concat(rest.map(f=>({...f})));
}

/* ---------- one app ---------- */
class App{
  constructor({dev,root,S,io}){
    Object.assign(this,{dev,root,S,io});
    this.unseen=new Set();this.fresh=new Set();this.punched=new Set();this.shown=new Set();this.held=new Set();this.since=new Set();this.flown=new Set();this.broken=new Set();
    this.landed=new Set();this.met=new Set();this.timers=new Map();this.ord=new Map();this.tall=new Map();this.copied=false;
    this.open=null;this.asking=null;this.keepFile=true;this.flash=Object.create(null);this.full=new Set();this.unfolded=new Set();this.lists=new Set();this.sel=new Set();
    this.mode='list';this.q=null;this.nodes=new Map();this.pick={cut:'30',days:60};this.cur={};this.dwell=new Map();this.ptr=null;
    this.draft=mem.get('draft.'+dev)||'';
    const L=dev==='L';
    root.className='app '+(L?'laptop':'phone');
    root.innerHTML=`<div class="frame"><div class="panel"></div>
      <header class="head"></header>
      <section class="sheet" aria-label="Send"><div class="pinrow"></div><div class="compose">
        ${L?'':`<button class="sq plus" data-do="attach" aria-label="Attach" aria-expanded="false">${ic('plus')}</button><button class="sq pinned1" data-do="pinsopen" hidden></button>`}
        <textarea rows="1" dir="auto"></textarea>
        ${L?`<button class="sq a1" data-do="files" aria-label="Send files" title="Send files">${ic('file')}</button><button class="sq" data-do="dir" aria-label="Send a folder" title="Send a folder">${ic('folder')}</button>`:''}
        <button class="send" data-do="send">Send</button></div><div class="picked"></div></section>
      <main class="main"><div class="alert" hidden></div><div class="hold"><div class="scroll" tabindex="-1"><ul class="list"></ul><div class="alt"></div></div><div class="flies" aria-hidden="true"></div><div class="float"><p class="note" hidden></p><button class="jump" data-do="jump" hidden></button></div></div></main>
      ${L?'<div class="book" tabindex="-1"><ul class="stubs" aria-label="Sent"></ul></div>':''}
      <div class="bar"></div></div>
      <div class="over"></div><div class="sr" aria-live="polite"></div>
      <input type="file" multiple hidden class="f1"><input type="file" multiple accept="image/*,video/*" hidden class="f2"><input type="file" webkitdirectory multiple hidden class="f3">`;
    this.list=$('.list',root);this.stubs=$('.stubs',root);this.wide=L&&root.clientWidth>=760;
    this.scroll=$('.scroll',root);this.alt=$('.alt',root);this.ta=$('textarea',root);this.over=$('.over',root);this.bookEl=$('.book',root);
    this.list.setAttribute('aria-label',L?'Received':'Sent and received');
    this.ta.value=this.draft;
    new ResizeObserver(()=>{this.tall.clear();const w=L&&root.clientWidth>=760;if(w!==this.wide){this.wide=w;this.barK=this.headK=null;this.render()}else{this.tight();this.jump();this.fitRooms()}}).observe(root);
    const on=(t,f,o)=>root.addEventListener(t,f,o);
    on('click',e=>this.click(e));on('keydown',e=>this.key(e));on('input',e=>this.input(e));
    on('change',e=>{const t=e.target;if(t.type==='file'){const fs=[...t.files],dir=t.classList.contains('f3');this.files(fs,dir?(fs[0]?.webkitRelativePath||'').split('/')[0]:'');t.value=''}else if(t.name==='keep')this.keepFile=!t.checked});
    on('paste',e=>{const f=[...(e.clipboardData?.files||[])];if(f.length){e.preventDefault();this.files(f)}else if(!/INPUT|TEXTAREA/.test(e.target.tagName)){const t=e.clipboardData?.getData('text');if(t){e.preventDefault();this.insert(t)}}});
    on('error',e=>{const s=e.target.tagName==='IMG'&&e.target.getAttribute('src');if(s&&!this.broken.has(s)){this.broken.add(s);this.later()}},true);
    on('focusin',e=>{const r=e.target.closest('.row');if(r&&this.cur[r.parentNode.className]!==r){this.cur[r.parentNode.className]=r;this.rove()}if(this.attach&&e.target===this.ta){this.attach=false;this.pinK=null;this.later()}this.tight()});
    /* the pin button must not take the focus: that would close the keyboard and hide the button before the tap lands */
    on('mousedown',e=>{if(e.target.closest('.pinned1'))e.preventDefault()});
    on('focusout',()=>setTimeout(()=>this.tight(),60));
    this.pointer();
    this.scroll.addEventListener('scroll',()=>{this.jump();this.now();if(this.mode==='media')this.turn();else this.near(this.list,this.scroll)},{passive:true});
    this.bookEl?.addEventListener('scroll',()=>this.near(this.stubs,this.bookEl),{passive:true});
    addEventListener('blur',()=>this.settle());document.addEventListener('visibilitychange',()=>document.hidden&&this.settle());
    if(dev==='P')addEventListener('popstate',()=>this.popped());
    if(L){
      this.drag();
      /* keys and paste work even when nothing in the window has focus */
      for(const ev of['keydown','paste'])document.addEventListener(ev,e=>{
        if(this.asleep||e.defaultPrevented||(e.target!==document.body&&e.target!==document.documentElement))return;
        if(ev==='keydown')return this.key(e);
        const f=[...(e.clipboardData?.files||[])],t=e.clipboardData?.getData('text');if(f.length)this.files(f);else if(t)this.insert(t);e.preventDefault();
      });
    }
    setInterval(()=>this.beat(),250);
    this.typed();
  }
  /* IDs are opaque strings. A stored row inside a group finds its group. */
  index(){
    const l=this.S.items;if(!this.stale&&this.ixOf===l&&this.ixN===l.length&&this.ixL===l.at(-1))return this.ix;
    this.stale=false;this.ixOf=l;this.ixN=l.length;this.ixL=l.at(-1);this.ix=new Map();
    l.forEach((i,k)=>{if(typeof i.id!=='string')i.id=String(i.id);for(const r of ids(i))this.ix.set(r,[i,k]);this.ix.set(i.id,[i,k])});return this.ix;
  }
  item(id){return id==null?undefined:this.index().get(String(id))?.[0]}
  up(){return this.S.link==='on'&&this.S.paired}
  live(t){$('[aria-live]',this.root).textContent=t}
  /* default names read as "your phone"; a name the owner typed stands alone */
  who(d){const n=this.S.names[d];return n===(d==='L'?'laptop':'phone')?'your '+n:n}
  Who(d){const n=this.S.names[d];return n[0].toUpperCase()+n.slice(1)}
  say(t,undo){clearTimeout(this.nt);const n=$('.note',this.root),f=n.parentElement;n.innerHTML=`<span dir="auto">${esc(t)}</span>${undo?`<button class="act" data-do="undopin">Undo</button>`:''}`;this.undo=undo;n.hidden=false;this.live(t);if(f)f.style.zIndex=this.vi?'40':'';this.nt=setTimeout(()=>{n.hidden=true;if(f)f.style.zIndex=''},undo?6000:4500)}
  later(){if(!this.due)this.due=requestAnimationFrame(()=>{this.due=0;this.render()})}
  changed(){this.stale=true;this.later()}
  /* fresh start: everything in S is known; only ids in `unseen` are new */
  reset(unseen=[]){this.stale=true;this.index();for(const s of['unseen','fresh','punched','shown','held','since','flown','full','unfolded','lists','sel','landed','met','tall'])this[s].clear();this.S.items.forEach(i=>{this.shown.add(i.id);if(!i.x){this.flown.add(i.id);ids(i).forEach(r=>this.landed.add(r))}});unseen.forEach(id=>{const i=this.item(id);if(i){this.unseen.add(i.id);this.fresh.add(i.id)}});this.open=this.asking=this.pend=this.q=null;this.vi=null;this.over.innerHTML='';this.mode='list';this.scroll.scrollTop=0;this.nodes.forEach(n=>n.remove());this.nodes.clear();this.ready=false;this.render();this.ready=true}
  /* call when something from the other device is here in full; the same row twice counts once */
  arrived(i){
    const add=ids(i).filter(r=>!this.landed.has(r));add.forEach(r=>this.landed.add(r));this.stale=true;
    if(!add.length)return this.changed();
    i=this.item(add[0])||i;const id=String(i.id);
    this.settle(true);this.unseen.add(id);this.fresh.add(id);if(this.mode!=='list'||this.q!==null)this.since.add(id);
    this.news=(this.news||[]).concat(i);clearTimeout(this.newsT);this.newsT=setTimeout(()=>{const n=this.news;this.news=[];this.live(n.length>1?`${n.length} new from ${this.who(other(this.dev))}`:`From ${this.who(other(this.dev))}: ${short(label(n[0]))}`)},200);
    this.changed();
  }
  /* ----- server events and snapshots: everything is matched by ID -----
     put(row): new or changed. drop(id): deleted. merge(rows): a complete fresh list.
     resync(get): after a reconnect. Events that come while get() is on its way are applied again on top of its answer. */
  put(row){this.log?.push(row);this.swap(l=>this.with(l,row))}
  drop(id){this.log?.push({drop:id});this.swap(l=>this.with(l,{drop:id}))}
  /* one event on a list of stored rows */
  with(l,e){
    const id=String(e.drop??e.id);if(e.drop!=null)return l.filter(r=>String(r.id)!==id);
    const k=l.findIndex(r=>String(r.id)===id);if(k<0)l.push(e);else l[k]={...l[k],x:undefined,...e};return l;
  }
  merge(rows,late=[]){
    this.swap(l=>{const m=new Map();for(const r of rows)m.set(String(r.id),r);
      /* what this device is still sending is not in the server's list yet */
      return late.reduce((l,e)=>this.with(l,e),[...m.values(),...l.filter(r=>r.x&&r.from===this.dev&&!m.has(String(r.id)))])});
  }
  async resync(get){const log=this.log=[];let rows,late;try{rows=await get()}finally{late=this.log!==log;if(!late)this.log=null}if(!late)this.merge(rows,log)}
  swap(f){
    const was=new Map();for(const i of this.S.items)was.set(String(i.id),ids(i));
    this.S.items=join(f(flat(this.S.items)));this.stale=true;this.index();
    /* a group can get another first row: what is known about it moves to its new ID */
    const to=id=>{for(const r of was.get(id)||[id]){const i=this.item(r);if(i)return i.id}};
    for(const s of['unseen','fresh','punched','shown','held','since','flown','full','unfolded','lists','sel']){const l=[...this[s]].map(to).filter(v=>v!=null);this[s].clear();l.forEach(v=>this[s].add(v))}
    if(this.open!=null)this.open=to(this.open)??null;if(this.asking!=null&&this.asking!==ALL)this.asking=to(this.asking)??null;
    const add=this.S.items.filter(i=>i.from!==this.dev&&!i.x&&ids(i).some(r=>!this.landed.has(r)));
    for(const i of this.S.items)if(!i.x&&i.from===this.dev)ids(i).forEach(r=>this.landed.add(r));
    add.forEach(i=>this.arrived(i));this.later();
  }
  /* what was seen in this visit loses its bright paper when the visit ends or something newer comes */
  settle(quiet){let c=0;for(const id of this.fresh)if(!this.unseen.has(id)){this.fresh.delete(id);c=1}if(c&&!quiet)this.later()}

  /* mark a row when the hover actions fit just left of More without covering a button already on the row */
  fitQuick(n){
    if(!n||n.classList.contains('own')){if(n)n.classList.remove('room');return}
    const q=$('.quick>span',n),more=$('.acts>.sq[data-do=more]',n),acts=$$('.acts>.act',n);
    if(!q||!q.firstElementChild||!more||!acts.length){n.classList.remove('room');return}
    const mb=more.getBoundingClientRect(),need=q.getBoundingClientRect().width;
    const same=acts.filter(a=>{const b=a.getBoundingClientRect();return b.bottom>mb.top+2&&b.top<mb.bottom-2});
    const edge=Math.max(...(same.length?same:acts).map(a=>a.getBoundingClientRect().right));
    n.classList.toggle('room',need>0&&mb.left-edge+0.5>=need);
  }
  fitRooms(){if(this.dev!=='L')return;for(const n of this.nodes.values())if(n.isConnected)this.fitQuick(n)}
  /* ----- holding still: an arrival never moves what is under the pointer, the finger or an open menu ----- */
  pointer(){
    const r=this.root;let t=0,sx=0,sy=0;
    const stop=()=>{clearTimeout(t);t=0};
    r.addEventListener('pointermove',e=>{if(e.pointerType==='mouse')this.ptr=[e.clientX,e.clientY];if(t&&Math.hypot(e.clientX-sx,e.clientY-sy)>10)stop()});
    r.addEventListener('pointerleave',()=>this.ptr=null);
    r.addEventListener('pointerdown',e=>{
      this.press=true;this.grab=e.target;this.touched=e.pointerType==='mouse'?0:performance.now();this.long=false;sx=e.clientX;sy=e.clientY;
      if(e.pointerType==='mouse')return;
      const pin=e.target.closest('.pin'),row=e.target.closest('.row');
      if(pin||(row&&this.dev==='P'&&!e.target.closest('.txt.free')))t=setTimeout(()=>{t=0;this.long=true;try{navigator.vibrate?.(12)}catch{}if(pin)this.pin(pin.dataset.id);else this.select(row.dataset.id)},480);
    });
    const end=()=>{stop();this.press=false;if(this.touched)this.touched=performance.now()};
    r.addEventListener('pointerup',end);r.addEventListener('pointercancel',end);
    r.addEventListener('contextmenu',e=>{if(this.dev==='P'&&e.target.closest('.row,.pins')&&!e.target.closest('.txt.free'))e.preventDefault()});
  }
  get holding(){
    if(this.mode!=='list')return false;
    if(this.open!=null||this.asking!=null||this.sel.size||this.press)return true;
    if(this.touched&&performance.now()-this.touched<1200)return true;
    return !!(this.ptr&&document.elementFromPoint(...this.ptr)?.closest('.list button,.list a,.list .txt,.list .link,.list .file,.list .stub'));
  }
  admit(force){
    const hold=!force&&this.ready&&this.holding;
    for(const i of this.S.items){if(i.from===this.dev||this.shown.has(i.id)||(i.x&&i.x.s!=='move'))continue;if(hold)this.held.add(i.id);else{this.shown.add(i.id);this.held.delete(i.id)}}
    for(const id of this.held)if(!this.item(id))this.held.delete(id);
  }
  /* four times a second, only when there is something to look at: seen marks, and letting held arrivals in */
  beat(){
    if(this.held.size&&!this.holding)this.render();
    if(!this.unseen.size){this.dwell.clear();return}
    if(!this.io.active()||this.mode!=='list'||this.q!==null||this.vi||this.list.hidden){this.dwell.clear();return}
    const now=performance.now();let c=0;
    for(const id of this.unseen){if(this.item(id)?.x||!this.whole(id)){this.dwell.delete(id);continue}const t=this.dwell.get(id);if(!t)this.dwell.set(id,now);else if(now-t>=1000){this.unseen.delete(id);this.dwell.delete(id);c=1}}
    if(c)this.jump();
  }
  /* a row that fits must be on screen in full; a taller row is read when its end is on screen */
  whole(id){const n=this.nodes.get('i'+id);if(!n)return false;const b=this.scroll.getBoundingClientRect(),r=n.getBoundingClientRect();return r.bottom<=b.bottom+2&&(r.height>b.height?r.bottom>b.top+2:r.top>=b.top-2)}

  /* ----- phone Back: closes the top layer first ----- */
  get layers(){return +!!this.vi+ +!!this.pend+ +!!this.attach+ +!!this.sel.size+ +(this.open!=null||this.asking!=null)+ +(this.q!==null)+ +(this.mode!=='list')}
  closeTop(){
    if(this.vi)this.vclose();
    else if(this.pend){this.pend=null;this.render()}
    else if(this.attach){this.attach=false;this.pinK=null;this.render();$('.plus',this.root)?.focus()}
    else if(this.asking===ALL){this.asking=null;this.barK=null;this.aim='[data-do=manydel]';this.render()}
    else if(this.sel.size){this.sel.clear();this.render()}
    else if(this.open!=null||this.asking!=null){const id=this.asking??this.open,op=this.open;this.asking=this.open=null;this.pop=op;this.render();this.pop=null;this.nodes.get('i'+id)?.focus({preventScroll:true})}
    else if(this.q!==null||this.mode!=='list')this.home();
    else return false;
    return true;
  }
  back(){if(this.dev!=='P')return;const n=this.layers;if(n&&!this.guard&&!this.popping){this.guard=true;history.pushState({ferry:1},'')}else if(!n&&this.guard&&!this.popping){this.guard=false;this.popping=true;history.back()}}
  popped(){if(this.popping){this.popping=false;this.back();return}if(!this.guard)return;this.guard=false;this.closeTop();this.back()}

  /* ----- rooms: the place in the list and the focus come back ----- */
  spot(ul=this.list,box=this.scroll){const b=box.getBoundingClientRect(),l=[];for(const n of ul.children){if(n.key?.[0]!=='i')continue;const r=n.getBoundingClientRect();if(r.bottom>b.top+1){if(l.length&&r.top>b.bottom)break;l.push([n.key,r.top-b.top,r.bottom-b.top])}}
    /* a row cut by the top edge can change its height, so the first whole row holds the place, unless the cut row fills most of the screen */
    if(l.length>1&&l[0][1]<0&&l[0][2]<b.height*.6)l.push(l.shift());return l.length?l:null}
  goSpot(l,box=this.scroll){const s=l?.find(s=>this.nodes.has(s[0])),n=s&&this.nodes.get(s[0]);if(n)box.scrollTop+=n.getBoundingClientRect().top-box.getBoundingClientRect().top-s[1]}
  leave(){if(this.mode==='list'&&this.q===null){this.keepAt=this.scroll.scrollTop>4?this.spot():null;this.ret=document.activeElement?.dataset?.do||null}}
  room(mode){if(this.mode===mode)return this.home();this.leave();this.q=null;this.mode=mode;this.mLo=0;this.mHi=PAGE;this.open=this.asking=null;this.sel.clear();this.pick={cut:'30',days:60};this.attach=false;this.scroll.scrollTop=0;this.render()}
  home(){const was=this.q!==null?'find':this.mode;this.q=null;this.mode='list';this.pinK=this.barK=null;this.since.clear();this.scroll.scrollTop=0;this.goal=this.keepAt?.[0][0];this.render();for(const n of this.nodes.values()){n.glide?.cancel();n.glide=null}this.goSpot(this.keepAt);this.keepAt=null;this.jump();
    if(this.dev==='L'&&was==='find')this.ta.focus({preventScroll:true});else($(`.bar [data-do="${was}"],.pinrow [data-do="${was}"]`,this.root)||this.scroll).focus({preventScroll:true})}
  find(){if(this.q!==null)return $('.find input',this.root)?.focus();this.leave();this.mode='list';this.q='';this.attach=false;this.open=this.asking=null;this.scroll.scrollTop=0;this.render()}

  /* ----- frame ----- */
  get visible(){
    let r=this.S.items.filter(i=>i.from===this.dev||this.shown.has(i.id));
    if(this.q){const q=this.q.toLowerCase();r=r.filter(i=>(i.text||i.name).toLowerCase().includes(q)||(i.files||[]).some(f=>f.name.toLowerCase().includes(q)))}
    return r.reverse();
  }
  render(){
    const S=this.S,L=this.dev==='L',far=this.who(other(this.dev));
    for(const id of this.sel)if(!this.item(id))this.sel.delete(id);
    if(this.vi&&this.vat()<0){this.vi=null;this.over.innerHTML=''}
    this.admit(this.force);this.force=false;
    this.head();this.bar();this.pins();this.sheet();this.alert();
    let alt='',found='';
    const mine=S.items.filter(i=>i.from===this.dev),got=S.items.length-mine.length;
    if(S.server==='failed')alt=`<div class="blank"><h2>Ferry could not start.</h2><p>Another app may use its port.</p><div class="rowb"><button class="btn" data-do="restart">Try again</button></div></div>`;
    else if(this.mode==='settings')alt=this.settings();
    else if(!L&&!S.paired)alt=this.joinView();
    else if(this.mode==='media')alt=this.media();
    else if(!S.items.length)alt=!S.paired?`<div class="blank first"><h2>First, bring in your phone.</h2>${this.pairTicket()}</div>`
      :`<div class="blank"><h2>Nothing sent yet.</h2><p>${L?`Start typing, paste a picture, or drop files anywhere in this window. It lands on ${esc(far)}.`:`Write something below, or attach a photo. It lands on ${esc(far)}.`}</p></div>`;
    else if(this.q){
      const v=this.visible,m=v.filter(i=>i.from===this.dev).length;
      if(!v.length)alt=`<div class="blank"><h2>No match.</h2><p>No text or file name contains “<span dir="auto">${esc(short(this.q,40))}</span>”.</p></div>`;
      else if(this.wide&&m===v.length)found=`No match in received items. ${m===1?'1 match':m+' matches'} in sent, on the left.`;
    }else if(this.wide&&!got)found=`Nothing from ${far} yet.`;
    if(found)alt=`<p class="none">${esc(found)}</p>`;
    if(alt!==this.altHtml){
      const f=this.alt.contains(document.activeElement)?document.activeElement:null,key=f&&(f.dataset.do||f.name),d=f&&f.dataset,m=this.mode==='media'&&this.mSpot();
      this.alt.innerHTML=alt;this.altHtml=alt;if(m)this.mBack(m);
      if(key&&!this.aim)($$(`[data-do="${key}"],[name="${key}"]`,this.alt).find(b=>b.dataset.v===d.v&&b.dataset.id===d.id&&b.dataset.k===d.k)||$('button',this.alt))?.focus({preventScroll:!!m});
    }
    this.list.hidden=!!alt;
    if(!alt||this.wide)this.rows();
    this.tight();this.now();this.progress();this.jump();this.back();if(this.vi)this.vsync();this.fitRooms();
    if(this.aim){$(this.aim,this.root)?.focus({preventScroll:true});this.aim=null}
  }
  title(){return this.sel.size?`${this.sel.size} selected`:this.mode==='settings'?'Settings':this.mode==='media'?'Photos, videos and PDFs':''}
  /* wide window: the day you are looking at sits beside the tools */
  now(){
    const h=$('.bar .now',this.root);if(!h)return;let t=this.title();
    if(!t&&!this.list.hidden){t=this.list.day||'';const top=this.scroll.getBoundingClientRect().top;for(const d of $$('.day',this.list))if(!t||d.getBoundingClientRect().top<=top+10)t=d.textContent}
    if(h.textContent!==t)h.textContent=t;
  }
  head(){
    const S=this.S,o=other(this.dev),T=!this.wide&&this.title(),pick=!this.wide&&this.dev==='L'&&this.sel.size;
    const st=S.server==='failed'?['','Not running']:!S.paired?['',this.dev==='L'?'No phone paired':'Not paired']:{on:[this.Who(o),'connected'],re:['','Reconnecting…'],away:[this.Who(o),'not connected. Items will wait.'],off:['','No network. Items will wait.']}[S.link];
    const k=JSON.stringify([T,st,pick]);if(k===this.headK)return;this.headK=k;
    const h=$('.head',this.root),bad=S.link!=='on'||!S.paired;
    const s=`<p class="status ${bad?'bad':''}" role="status">${st[0]?`<span class="w" dir="auto">${esc(st[0])}</span> `:''}<span class="${st[1].length>14?'long':''}">${st[1]}</span></p>`;
    h.innerHTML=T&&!pick?`<button class="sq" data-do="home" aria-label="Back">${ic('back')}</button><h2 class="t">${T}</h2>`:`${MARK}<h1>Ferry</h1>${s}`;
    this.ta.setAttribute('aria-label',`Text for ${this.who(o)}`);this.ta.placeholder=`Text for ${short(this.who(o),24)}`;
  }
  bar(){
    const L=this.dev==='L',f=this.q!==null&&L,sel=L&&this.sel.size,k=JSON.stringify([f,this.mode,sel?[...this.sel]:0,this.asking===ALL,this.wide,this.S.paired]);if(k===this.barK)return;this.barK=k;
    const b=$('.bar',this.root),tog=(v,i,t)=>`<button class="sq" data-do="${v}" ${v==='find'?'':`aria-pressed="${this.mode===v}"`} aria-label="${t}" title="${t}${v==='find'?' (Ctrl+F)':''}">${ic(i)}</button>`;
    const wins=L?`<div class="wins"><button class="win" data-do="min" aria-label="Minimize">${win('M1 6h10')}</button><button class="win" data-do="max" aria-label="Maximize">${win('M1.500 1.500h9v9h-9z')}</button><button class="win x" data-do="hide" aria-label="Close to tray">${win('m1.500 1.500 9 9m0-9-9 9')}</button></div>`:'';
    b.innerHTML=(sel?`${this.wide&&this.asking!==ALL?'<h2 class="now"></h2>':`<h2 class="now few">${sel} selected</h2>`}${this.picks()}`
      :f?`<div class="find"><input type="search" dir="auto" aria-label="Find" placeholder="Find text or a file name"><button class="sq" data-do="home" aria-label="Close find" title="Close find (Esc)">${ic('x')}</button></div>`
      :`${this.wide?`${this.mode==='list'?'':`<button class="sq" data-do="home" aria-label="Back" title="Back (Esc)">${ic('back')}</button>`}<h2 class="now"></h2>`:''}${L?tog('find','find','Find'):''}${this.S.paired||L?tog('media','grid','All media'):''}${this.S.paired||L?tog('settings','set','Settings'):''}`)+wins;
    b.classList.toggle('only',!!(sel||f));$('.head',this.root).classList.toggle('off',!!(sel||f)&&!this.wide&&L);
    if(f){const i=$('input',b);i.value=this.q;i.focus()}
  }
  /* what you can do with several tickets at once */
  picks(){
    const l=[...this.sel].map(id=>this.item(id)).filter(Boolean),t=l.some(i=>i.text),f=l.some(i=>isFile(i)&&!i.gone);
    if(this.asking===ALL)return `<div class="picks sure"><span class="q">Delete ${plural(l.length,'item')} from both devices? You cannot undo this.</span>${l.some(i=>isFile(i)&&!i.gone)?`<label class="chk"><input type="checkbox" name="keep" ${this.keepFile?'':'checked'}><span>Also delete the files on ${this.dev==='L'?'this':'the'} laptop</span></label>`:''}<button class="act" data-do="manyno">Cancel</button><button class="act solid" data-do="manyyes">Delete</button></div>`;
    return `<div class="picks">${t?'<button class="act" data-do="manycopy">Copy</button>':''}${f?'<button class="act" data-do="manysave">Save</button>':''}<button class="act" data-do="manydel">Delete</button><button class="act" data-do="manyoff">Cancel</button></div>`;
  }
  pins(){
    const S=this.S,r=$('.pinrow',this.root),ps=S.items.filter(i=>i.pinned&&!i.x).reverse(),P=this.dev==='P',find=this.q!==null&&P;
    $('.sheet',this.root).style.setProperty('--np',ps.length);
    const k=JSON.stringify([ps.map(i=>[i.id,this.flash[i.id]]),find,this.attach,!S.items.length,this.pinsOpen]);if(k===this.pinK)return;this.pinK=k;
    if(this.attach){r.innerHTML=`<div class="from3"><button data-do="photos">${ic('photo')}Photos</button><button data-do="files">${ic('file')}Files</button>${this.io.canFolder?`<button data-do="dir">${ic('folder')}Folder</button>`:''}</div>`;return}
    if(find){r.innerHTML=`<div class="find"><input type="search" dir="auto" aria-label="Find" placeholder="Find text or a file name"><button class="sq" data-do="home" aria-label="Close find">${ic('x')}</button></div>`;const i=$('input',r);i.value=this.q;i.focus();return}
    r.innerHTML=(ps.length?`<h2 class="pinhead">Pinned</h2>`:'')+`<ul class="pins" aria-label="Pinned">${ps.map(i=>{const f=this.flash[i.id];return `<li class="from-${side(i)}">${P?'':`<button class="unpin" data-do="unpin" data-id="${esc(i.id)}" aria-label="Unpin ${esc(short(label(i),40))}" title="Unpin">${ic('pin')}</button>`}<button class="pin" data-do="pinned" data-id="${esc(i.id)}" title="${VERB[this.main(i)]} ${esc(short(label(i)))}" ${P?'aria-description="Hold to unpin"':''}>${f?`<span>${f.s==='ok'?DONE[f.v]:f.s==='busy'?BUSY[f.v]||'…':'Failed'}</span>`:mid(short(label(i),60))}</button></li>`}).join('')}</ul>${P&&S.items.length?`<button class="sq" data-do="find" aria-label="Find">${ic('find')}</button>`:''}`;
    const o=$('.pinned1',this.root);if(o)o.innerHTML=ic('pin')+`<b>${ps.length}</b>`,o.setAttribute('aria-label',`Pinned, ${ps.length}`);
    const u=$('.pins',r);u.onscroll=()=>this.edge();this.edge();
  }
  edge(){const u=$('.pins',this.root);if(u)u.classList.toggle('cue',u.scrollWidth-u.clientWidth-u.scrollLeft>4)}
  /* phone with the keyboard open, or a very small page: the pins become one button */
  tight(){
    if(this.dev!=='P')return;const b=$('.pinned1',this.root),n=this.S.items.some(i=>i.pinned&&!i.x),w=this.root.clientWidth,h=this.root.clientHeight;
    const t=(h<500&&document.activeElement===this.ta)||w<260||(h<500&&this.pinsOpen);if(!t)this.pinsOpen=false;
    this.root.classList.toggle('tight',t);b.hidden=!t||!n;b.setAttribute('aria-expanded',!!this.pinsOpen);
    $('.pinrow',this.root).classList.toggle('shut',t&&!this.pinsOpen&&this.q===null&&!this.attach);this.edge();
  }
  sheet(){
    const s=$('.sheet',this.root),P=this.dev==='P',S=this.S,gone=(P&&(!S.paired||this.mode!=='list'))||(!this.wide&&this.mode!=='list')||S.server==='failed';
    s.hidden=gone;$('.panel',this.root).hidden=gone&&!this.wide;
    const k=$('.picked',s),sel=P&&this.sel.size;let h='';
    const pe=this.pend;
    if(pe)h=`<div class="many"><b>${pe.bad?`Could not send ${plural(pe.fs.length,'file')}.`:pe.busy?`Sending ${plural(pe.fs.length,'file')}…`:`Send ${plural(pe.fs.length,'file')}?`}</b><div class="rowb"><button class="act solid" data-do="pendyes" ${pe.busy?'disabled':''}>${pe.bad?'Try again':'Send '+pe.fs.length}</button><button class="act" data-do="pendno">Cancel</button></div></div>`;
    else if(sel)h=`<div class="many">${this.picks()}</div>`;
    if(k.innerHTML!==h&&this.sheetK!==h){k.innerHTML=h;this.sheetK=h}
    $('.pinrow',s).hidden=!!sel;$('.compose',s).hidden=!!(sel||this.pend);
    const p=$('.plus',s);if(p){p.setAttribute('aria-expanded',!!this.attach);p.classList.toggle('on',!!this.attach)}
    $('.send',s).disabled=!S.paired||!this.ta.value.trim()||!!this.sending;$$('[data-do=files],[data-do=dir]',$('.compose',s)).forEach(b=>b.disabled=!S.paired);
  }
  get used(){return this.S.items.reduce((s,i)=>s+(i.gone||i.text?0:i.size||0),0)}
  alert(){
    const a=$('.alert',this.root),u=this.used,l=this.S.limit,t=this.mode==='settings'||u<l*.9||!this.S.paired?'':u>l?'Storage is over its limit.':'Storage is almost full.';
    a.hidden=!t;const h=t&&`<span>${t}</span><button class="act" data-do="clean">Delete old files</button>`;if(a.innerHTML!==h)a.innerHTML=h;
  }

  /* ----- list ----- */
  rows(){
    const items=this.visible,old=new Map(),box=this.root.getBoundingClientRect(),goal=this.goal,on=this.ready&&!goal,still=this.scroll.scrollTop>4&&on?this.spot():null,stillB=this.bookEl?.scrollTop>4&&on?this.spot(this.stubs,this.bookEl):null,pop=this.pop;this.goal=null;this.pop=null;
    if(this.nodes.size)for(const[k,n]of this.nodes){const r=n.getBoundingClientRect();if(r.bottom>box.top&&r.top<box.bottom)old.set(k,[r.top,n.parentNode,r.bottom])}
    for(const n of this.nodes.values()){n.glide?.cancel();n.glide=null;n.tip?.cancel();n.tip=null}
    this.lead=this.q?null:items.find(i=>i.from!==this.dev&&!i.gone)?.id;
    let want=[],book=[];const put=(to,i,f)=>{if(i.d!==to.day){to.day=i.d;to.push(['d'+(to===book?'s':'')+i.d,null,i.d])}to.push(['i'+i.id,i,f])};
    const fr=this.q!==null?[]:items.filter(i=>this.fresh.has(i.id)),last=fr.at(-1)?.id;let cut=false;
    for(let k=0;k<items.length;k++){
      const i=items[k],own=i.from===this.dev;
      if(this.wide&&own&&!(i.x&&isFile(i))){put(book,i);continue}
      if(cut&&i.from!==this.dev){want.push(['seen',null,'seen']);cut=false}
      let e=k;if(own&&!this.wide&&!this.q&&!i.x)while(items[e+1]&&items[e+1].from===this.dev&&!items[e+1].x&&items[e+1].d===i.d)e++;
      if(e>k){
        const run=items.slice(k,e+1),id=run.at(-1).id,on=this.unfolded.has(id)||this.sel.size>0||run.slice(1).some(r=>r.id===this.open);
        put(want,run[0],{id,n:run.length,on,run});if(on)run.slice(1).forEach(r=>want.push(['i'+r.id,r]));k=e;
      }else put(want,i);
      if(i.id===last)cut=true;
    }
    want=this.cut(this.list,this.scroll,want,goal);if(this.stubs)book=this.cut(this.stubs,this.bookEl,book,goal);
    const keep=new Set([...want,...book].map(w=>w[0]));
    for(const[k,n]of this.nodes)if(!keep.has(k)){n.remove();this.nodes.delete(k)}
    const born=[];this.lay(this.list,want,born);if(this.stubs)this.lay(this.stubs,book,born);this.rove();
    this.measure(this.list);if(still)this.goSpot(still);
    if(this.stubs){this.measure(this.stubs);if(stillB)this.goSpot(stillB,this.bookEl)}
    if(pop&&this.open===pop)this.nodes.get('i'+pop)?.scrollIntoView({block:'nearest'});
    /* a tap that was on its way when the list moved must not hit what slid under it */
    if(born.length&&this.ready){this.was=[...old].map(([k,o])=>[k,o[0],o[2]]);this.wasAt=performance.now()}
    if(!calm()&&this.ready&&this.q===null){
      let slid=false;
      if(!still||pop)for(const[k,[y,par]]of old){
        const n=this.nodes.get(k);if(!n)continue;
        if(par!==n.parentNode){if(n.parentNode===this.stubs)n.glide=n.animate([{transform:'translateY(-100%)'},{transform:'none'}],{duration:180,easing:CUT});continue}
        const dy=y-n.getBoundingClientRect().top;if(Math.abs(dy)>1&&Math.abs(dy)<900)slid=true,n.glide=n.animate([{transform:`translateY(${dy}px)`},{transform:'none'}],{duration:pop?160:200,easing:CUT});
      }
      if(pop&&this.open===pop){const n=this.nodes.get('i'+pop),m=n&&$('.more,.stubmore',n);if(m){const a=n.tip=m.animate([{clipPath:'inset(0 0 100% 0)'},{clipPath:'inset(0 0 0 0)'}],{duration:160,easing:CUT});a.onfinish=()=>{if(n.tip===a)n.tip=null}}}
      const dir=this.dev==='L'?1:-1,W=this.scroll.clientWidth;let c=0;
      for(const[n,i]of born){
        /* rows that come back (unfolding) show only when the rows below have made room */
        if(this.met.has(i.id)){if(slid&&!n.glide)n.glide=n.animate([{opacity:0},{opacity:0,offset:.78},{opacity:1}],{duration:260})}
        /* the new ticket lies on top of the ones that make room for it */
        else if(i.from===this.dev)n.animate([{transform:'translateY(0)',zIndex:2},{transform:'translateY(0)',zIndex:2}],210);
        else if((!i.x||i.text)&&c++<3)n.animate([{transform:`translateX(${dir*(W+20)}px)`,zIndex:2},{transform:'none',zIndex:2}],{duration:300,easing:'cubic-bezier(.12,.7,.2,1)'});
      }
      for(const i of items.slice(0,12))if(i.from===this.dev&&!i.x&&!this.flown.has(i.id)&&i.text)this.fly(i);
    }
    items.forEach(i=>{this.met.add(i.id);if(!i.x)this.flown.add(i.id)});
  }
  /* Only the rows around the place you look at are in the page, 120 at most in each list.
     A margin stands for the rest, from measured heights, so the scrollbar and the place stay true. */
  cut(ul,box,want,goal){
    const n=want.length,keys=want.map(w=>w[0]),tall=k=>this.tall.get(k)??ul.avg??64;this.ord.set(ul,keys);let lo=0,hi=n;
    if(n>BEFORE+AFTER){
      let a=goal?keys.indexOf(goal):-1;
      if(a<0&&this.ready&&box.scrollTop>4){
        const b=box.getBoundingClientRect();for(const c of ul.children){const r=c.getBoundingClientRect();if(r.bottom>b.top&&r.top<b.bottom){a=keys.indexOf(c.key);break}}
        if(a<0)for(let y=0;a<n-1&&y<box.scrollTop;)y+=tall(keys[++a]);
      }
      lo=Math.max(0,Math.min(a-BEFORE,n-BEFORE-AFTER));hi=Math.min(n,lo+BEFORE+AFTER);
    }
    let up=0,down=0;for(let k=0;k<lo;k++)up+=tall(keys[k]);for(let k=hi;k<n;k++)down+=tall(keys[k]);
    ul.win={lo,hi,n};ul.style.marginTop=up?up+'px':'';ul.style.marginBottom=down?down+'px':'';
    const d=lo?want.slice(0,lo+1).findLast(w=>w[0][0]==='d'):null;ul.day=d?dayName(d[2]):'';
    return want.slice(lo,hi);
  }
  measure(ul){if(!ul.win||ul.win.hi-ul.win.lo===ul.win.n)return;const c=[...ul.children],y=c.map(n=>n.offsetTop);let s=0;c.forEach((n,k)=>{const h=k+1<c.length?y[k+1]-y[k]:n.offsetHeight;s+=h;this.tall.set(n.key,h)});ul.avg=s/c.length}
  /* the end of the drawn rows comes near: draw the next ones */
  near(ul,box){const w=ul.win;if(!w||(!w.lo&&w.hi>=w.n)||!ul.firstElementChild)return;const b=box.getBoundingClientRect();if((w.lo&&ul.firstElementChild.getBoundingClientRect().top>b.top-900)||(w.hi<w.n&&ul.lastElementChild.getBoundingClientRect().bottom<b.bottom+900))this.later()}
  /* focus the k-th entry of a list, also when it is not drawn yet */
  goTo(ul,k,step=1){
    const o=this.ord.get(ul)||[],row=k=>o[k]?.[0]==='i';k=Math.max(0,Math.min(o.length-1,k));const at=k;
    while(o[k]&&!row(k))k+=step;if(!o[k])for(k=at;o[k]&&!row(k);)k-=step;
    if(!o[k])return;if(!this.nodes.has(o[k])){this.goal=o[k];this.render()}this.nodes.get(o[k])?.focus();
  }
  lay(ul,want,born){
    let at=ul.firstElementChild;
    for(const[k,i,d]of want){
      let n=this.nodes.get(k);
      if(!n){n=document.createElement('li');n.key=k;this.nodes.set(k,n);if(i)born.push([n,i]);else if(d==='seen'){n.className='seen';n.innerHTML='<span>Seen before this</span>'}else{n.className='day';n.textContent=ul===this.stubs&&!d?'Sent today':dayName(d)}}
      if(i)this.row(n,i,d);
      if(n!==at)ul.insertBefore(n,at);else at=at.nextElementSibling;
    }
  }
  /* one Tab stop per list; arrows move inside it */
  rove(){for(const ul of[this.list,this.stubs]){if(!ul)continue;const rs=$$('.row',ul),c=this.cur[ul.className],t=c&&c.parentNode===ul?c:rs[0];rs.forEach(r=>{const v=r===t?0:-1;if(r.tabIndex!==v)r.tabIndex=v})}}
  row(n,i,fold){
    const S=this.S,own=i.from===this.dev,big=isFile(i),x=own||big?i.x:null,lead=this.lead===i.id,isNew=!own&&(this.fresh.has(i.id)||!!i.x),open=this.open===i.id,ask=this.asking===i.id,fl=this.flash[i.id],q=this.q||'',sel=this.sel.has(i.id);
    const sig=JSON.stringify([own,x&&[x.s,x.why],isNew,open,ask,fl,q,i.pinned,i.gone,i.name,this.punched.has(i.id),this.full.has(i.id),this.free===i.id,this.lists.has(i.id),sel,this.sel.size>0,S.link,S.paired,lead,fold&&[fold.id,fold.n,fold.on],(i.pics||[[0,i.src]]).some(p=>this.broken.has(p[1])),i.kind,i.size,i.h,i.src,i.files?.length,ids(i).length]);
    if(n.sig===sig&&n.words===i.text)return;n.sig=sig;n.words=i.text;
    const act=document.activeElement,had=n.contains(act)&&act!==n?act.dataset.do:null;
    n.className=`row from-${side(i)} ${own?'own':''} ${isNew?'new':''} ${lead?'lead':''} ${open?'open':''} ${i.gone?'gone':''} ${sel?'picked':''} ${fold?'fold '+(fold.on?'on':''):''} ${x?(big?'big ':'')+(x.s==='fail'?'moving failed':x.s==='wait'?'moving waiting':own?'moving':'arriving'):''}`;
    n.dataset.id=i.id;if(!n.hasAttribute('tabindex'))n.tabIndex=-1;
    n.setAttribute('aria-label',short(`${own?'Sent':'From '+this.who(i.from)} ${when(i)}: ${label(i)}`));if(this.sel.size)n.setAttribute('aria-selected',sel);else n.removeAttribute('aria-selected');
    const time=sel?ic('check'):`<time>${esc(i.h)}</time>`;
    n.innerHTML=own?this.stub(i,time,open,ask,q,fold):`<div class="stock tear body k-${this.looks(i)} ${this.full.has(i.id)?'full':''}"><div class="in">${this.content(i,q)}${x?`<div class="acts"><span class="meta">${esc(cutMid(i.name,60))}, ${size(i.size)}</span></div>`:this.acts(i,open,ask,isNew)}</div><div class="end">${time}${this.punched.has(i.id)?`<span class="hole ${fl?'now':''}" title="Picked up here"></span>`:''}</div></div>${x?'<span class="pct due"></span>':''}`;
    $$('button,a,input',n).forEach(b=>b.tabIndex=-1);
    if(this.dev==='L'&&!i.gone&&!x){if(big)n.draggable=true;else if(!own)$('.end',n).draggable=true}
    if(had)($(`[data-do="${had}"]`,n)||n).focus({preventScroll:true});
  }
  /* how an item is drawn: a lost picture and an unknown kind are files, an address that is not http is only text */
  looks(i){const k=i.kind;return /^(image|video)$/.test(k)&&(!pict(i.src)||this.broken.has(i.src))?'file':k==='link'&&!web(i.text)?'text':(k==='set'&&!i.pics)||(k==='batch'&&!i.files)?'file':Object.hasOwn(PRIME,k)?k:i.text?'text':'file'}
  main(i){return PRIME[this.looks(i)]}
  content(i,q){
    const name=(n=90)=>`<div class="name" dir="auto">${q?hit(i.name,q):esc(cutMid(i.name,n))}</div>`;
    if(i.gone)return `<div class="gt">${name(60)}<p class="meta">Deleted</p></div>`;
    const pic=(p,k,more)=>this.broken.has(p[1])?`<button data-do="view" data-k="${k}" class="lost" aria-label="${esc(p[0])}, picture not available"><span class="ext">${esc(ext(p[0]))}</span></button>`:`<button data-do="view" data-k="${k}" aria-label="View ${esc(short(p[0]))}"><img src="${esc(pict(p[1]))}" alt="" draggable="false" loading="lazy" decoding="async">${i.kind==='video'&&!i.x?`<span class="play">${play}</span>`:''}${more?`<b class="plusn">+${more}</b>`:''}</button>`;
    switch(this.looks(i)){
      case'text':{const long=i.text.length>420,s=i.text.length<=44&&!/https?:/.test(i.text);return `<div class="txt ${s?'s':''} ${long&&!this.full.has(i.id)?'clip':''} ${this.free===i.id?'free':''}" dir="auto">${linked(i.text,q)}</div>`}
      case'code':return `<div class="txt code" style="--n:${i.text.length}">${hit(i.text,q)}</div>`;
      case'link':{const m=/^https?:\/\/(?:www\.)?([^\/?#]+)(.*)$/i.exec(i.text)||[,i.text,''];return `<div class="link"><span class="dom">${hit(m[1],q)}</span>${m[2].length>1?`<span class="path">${hit(m[2],q)}</span>`:''}</div>`}
      case'image':case'video':return `<div class="pics c1">${pic([i.name,i.src],0)}</div>`;
      case'set':{const n=i.pics.length;return `<div class="pics c${Math.min(3,n)}">${i.pics.slice(0,3).map((p,k)=>pic(p,k,k===2&&n>3?n-3:0)).join('')}</div>`}
      case'batch':{const f=i.files,on=this.lists.has(i.id);return `<div class="file"><span class="ext" style="--e:${String(f.length).length}">${f.length}</span><div><div class="name">files</div><p class="meta">${size(i.size)}</p>${on?this.names(i):`<p class="meta few3" dir="auto">${f.slice(0,2).map(f=>hit(cutMid(f.name,34),q)).join(', ')} and ${f.length-2} more</p>`}</div></div>`}
      default:{const e=ext(i.name);return `<div class="file">${e?`<span class="ext" style="--e:${e.length}">${esc(e)}</span>`:`<span class="ext none" title="No file type">${ic('file')}</span>`}<div>${name(this.dev==='P'?56:90)}<p class="meta">${size(i.size)}</p></div></div>`}
    }
  }
  names(i){return `<ul class="names" tabindex="-1">${i.files.map((f,k)=>`<li data-k="${k}">${mid(f.name,this.q||'')}<span class="st meta">${size(f.size)}</span>${i.x||i.from===this.dev?'':`<button class="act" data-do="file1" data-k="${k}" aria-label="Open ${esc(short(f.name))}" ${this.why('open',i)?'disabled':''}>Open</button>`}</li>`).join('')}</ul>`}
  stub(i,time,open,ask,q,fold){
    const x=i.x,many=i.files?.length>1,im=(i.pics||(i.src&&i.kind!=='file'?[[i.name,i.src]]:[])).filter(p=>!this.broken.has(p[1])).slice(0,3),pics=im.length?`<span class="imgs">${im.map(p=>`<img src="${esc(pict(p[1]))}" alt="" loading="lazy" decoding="async">`).join('')}</span>`:'';
    const nm=i.folder?`${esc(cutMid(i.folder,30))}, ${esc(i.name)}`:null;
    if(x){
      const files=isFile(i),wait=x.s==='wait',list=many?`<button class="act" data-do="list" aria-expanded="${this.lists.has(i.id)}">${this.lists.has(i.id)?'Hide list':'Show list'}</button>`:'';
      const c=x.s==='fail'?`<button class="act solid" data-do="retry">Start again</button><button class="sq" data-do="cancel" aria-label="Discard">${ic('x')}</button>`:files||!this.up()?(many?`${list}<button class="act" data-do="cancel">Cancel all</button>`:`<button class="sq" data-do="cancel" aria-label="Cancel" title="Cancel">${ic('x')}</button>`):'';
      const far=/image|video/.test(this.looks(i))?`<img src="${esc(pict(i.src))}" alt="">`:im.length?`<img src="${esc(pict(im[0][1]))}" alt="">`:`<span>${esc(files?many?i.files.length:ext(i.name)||'':short(label(i),30))}</span>`;
      return `<div class="stock stub ${wait?'':'tear'}"><div class="line"><span class="nm">${nm||mid(label(i))}</span><span class="meta pct"></span>${this.lists.has(i.id)?this.names(i):''}</div><div class="c">${c}</div><div class="end">${time}</div></div>${wait?'':`<div class="stock go">${far}</div>`}`;
    }
    const words=i.gone?`<s>${mid(i.name,q)}</s><span class="meta">Deleted</span>`:open&&i.text?`<span class="all" dir="auto">${hit(i.text,q)}</span>`:i.text?`<span class="one" dir="auto">${hit(short(label(i),160),q)}</span>`:nm?`<span class="one" dir="auto">${nm}</span>`:mid(label(i),q);
    const shut=fold&&!fold.on;
    return `<div class="stock tear stub"><div class="lines"><button class="line" data-do="${shut?'unfold':'more'}" ${shut?`data-k="${esc(fold.id)}"`:''} aria-expanded="${shut?false:open}" ${shut?`aria-label="${esc(short(label(i),50))} and ${fold.n-1} more sent, show"`:''}>${pics}${words}</button>${fold?`<button class="line2" data-do="unfold" data-k="${esc(fold.id)}" aria-expanded="${fold.on}">${fold.on?`Fold ${fold.n} sent items`:`Show ${fold.n} sent items`}${ic(fold.on?'shut':'open')}</button>`:''}</div><div class="end">${time}</div>${open?`<div class="stubmore">${this.lists.has(i.id)&&i.files?this.names(i):''}${this.acts(i,true,ask,false,true)}</div>`:''}</div>`;
  }
  /* the reason an action cannot run now, or nothing */
  why(v,i){
    if(this.dev==='L')return'';
    if(this.up()||/^(copy|copylink|view|list|pick)$/.test(v)||(v==='open'&&i.kind==='link'))return'';
    return !this.S.paired?'Not paired. Scan the code on your laptop.':'Laptop not connected.';
  }
  btn(v,i,cls=''){const f=this.flash[i.id],me=f&&f.v===v,no=this.why(v,i);
    return `<button class="act ${cls} ${me?f.s:''}" data-do="${v}" ${no?`aria-disabled="true" title="${esc(no)}"`:''}>${me&&f.s==='busy'?BUSY[v]||VERB[v]:me&&f.s==='ok'?DONE[v]:v==='pin'&&i.pinned?'Unpin':v==='list'&&this.lists.has(i.id)?'Hide files':VERB[v]}</button>`}
  acts(i,open,ask,isNew,flat){
    if(ask){const f=isFile(i)&&!i.gone;return `<div class="acts"><div class="ask" role="group" aria-label="Delete"><p>${i.gone?'Remove this name from both devices?':'Delete this from both devices? You cannot undo this.'}</p>${f?`<label class="chk"><input type="checkbox" name="keep" ${this.keepFile?'':'checked'}><span>Also delete the file on ${this.dev==='L'?'this':'the'} laptop</span></label>`:''}<button class="act" data-do="delno">Cancel</button><button class="act solid" data-do="delyes">Delete</button></div></div>`}
    if(i.gone&&!flat)return `<div class="acts">${this.btn('del',i).replace('>Delete<','>Remove<')}</div>`;
    const p=this.main(i),v=verbs(i,this.dev).filter(k=>k!==p),main=i.gone?'':this.btn(p,i,isNew?'solid':'');
    const f=this.flash[i.id],off=[p,...(open?v:[])].map(k=>this.why(k,i)).find(Boolean),say=off||(f&&f.s==='bad'?FAIL[f.v]:'');
    const tell=say?`<p class="tell">${say}</p>`:'';
    if(flat)return `<div class="acts">${main}${v.map(k=>this.btn(k,i)).join('')}${tell}</div>`;
    const pic=PRIME[i.kind]==='view'&&p==='view'?`<span class="meta" dir="auto">${esc(cutMid(i.name,48))}, ${size(i.size)}</span>`:'';
    const more=this.looks(i)==='text'&&i.text.length>420?`<button class="act" data-do="full">${this.full.has(i.id)?'Show less':'Show all'}</button>`:'';
    const quick=this.dev==='L'&&!open?`<span class="quick"><span>${v.filter(k=>/^(pin|folder|copylink)$/.test(k)).map(k=>this.btn(k,i)).join('')}</span></span>`:'';
    return `<div class="acts">${main}${more}${pic}${open?'':tell}<span class="grow"></span>${quick}<button class="sq" data-do="more" aria-expanded="${open}" aria-label="${open?'Fewer':'More'} actions">${ic(open?'x':'more')}</button>${open?`<div class="more">${v.map(k=>this.btn(k,i)).join('')}${tell}</div>`:''}</div>`;
  }
  /* Text: a short tear, then the far half runs off. It starts beside the writing area, not over what you read. */
  fly(i){
    const m=$('.flies',this.root),mr=m.getBoundingClientRect(),dir=this.dev==='L'?1:-1,W=m.clientWidth,n=this.nodes.get('i'+i.id),g=document.createElement('div');
    const y=this.wide?this.ta.getBoundingClientRect().top:n?n.getBoundingClientRect().top:mr.top,s=!this.wide&&n?$('.stub',n)?.getBoundingClientRect():null;
    g.className=`stock go fly from-${i.from}`;g.innerHTML=`<span dir="auto">${esc(short(label(i),60))}</span>`;
    g.style.top=Math.max(4,y-mr.top)+'px';g.style.width=(s?W-s.width:Math.min(W*.46,380))+'px';g.style[dir>0&&!s?'left':dir>0?'right':'left']='0';
    m.append(g);const far=dir*(W+40);
    g.animate([{transform:'none',easing:'ease-out'},{transform:`translateX(${dir*8}px) rotate(${dir*1.500}deg)`,offset:.22,easing:'cubic-bezier(.5,0,.8,.5)'},{transform:`translateX(${far}px)`}],{duration:320}).onfinish=()=>g.remove();
    setTimeout(()=>g.remove(),900);
  }
  /* Files: the half has crossed by exactly the share that has been sent. */
  progress(){
    const dir=this.dev==='L'?1:-1,W=this.scroll.clientWidth,far=other(this.dev),off=!this.S.paired?'Not paired.':this.S.link==='off'?'No network.':this.S.link==='re'?'Reconnecting.':`${this.Who(far)} not connected.`;
    /* only drawn rows are looked at, not the whole list */
    for(const n of this.nodes.values()){const i=n.dataset.id!=null&&this.item(n.dataset.id),x=i&&i.x;if(!x){if(n.mv){n.mv.style.transform='';n.mv=n.tx=null}continue}
      const own=i.from===this.dev,t=$('.pct',n),g=own?$('.go',n):$('.body',n),many=i.files?.length>1;
      if(g&&isFile(i)){
        const way=dir>0?W-n.offsetLeft-g.offsetLeft:n.offsetLeft+g.offsetLeft+g.offsetWidth;
        const tf=x.s==='fail'?`translateX(${dir*10}px) rotate(${dir*1.100}deg)`:x.s==='wait'?'none':own?`translateX(${dir*Math.max(9,x.p*way)}px)`:`translateX(${dir*(1-x.p)*way}px)`;
        if(n.tx&&n.tx!==tf&&x.s!=='move'&&n.ts!==x.s&&!calm())g.animate([{transform:n.tx},{transform:tf}],{duration:220,easing:CUT});
        g.style.transform=tf;n.tx=tf;n.ts=x.s;n.mv=g;
      }
      if(t){
        const so=many?`${x.done||0} of ${i.files.length} files, ${amount(x.p,i.size)}`:amount(x.p,i.size);
        const s=!own?Math.round(x.p*100)+'%':x.s==='fail'?`Stopped at ${so}. ${x.why||'Connection lost.'}`:!this.up()?(x.p?`Paused at ${so}. ${off}`:`Waiting. ${off}`):x.s==='wait'?'Waiting':isFile(i)?so+(many&&x.cur?`. ${cutMid(x.cur,30)}`:''):'';
        if(t.textContent!==s)t.textContent=s;
        if(!own)t.style.opacity=Math.max(0,Math.min(1,1-(x.p-.62)/.12));
      }
      if(many&&this.lists.has(i.id)&&n.done!==x.done){n.done=x.done;$$('.names li',n).forEach((l,k)=>{l.classList.toggle('ok',k<(x.done||0));$('.st',l).textContent=k<(x.done||0)?'Sent':k===(x.done||0)&&x.s==='move'?'Sending':'Waiting'})}
    }
  }
  /* "3 new": says how many you have not seen, and points at the oldest one */
  jump(){
    const b=$('.jump',this.root),away=this.mode!=='list'||this.q!==null;let c=0,up=true;
    if(away)c=[...this.since].filter(id=>this.item(id)).length;
    else if(this.S.items.length&&!this.list.hidden||this.held.size){
      const l=[...this.unseen].filter(id=>this.item(id)&&!this.held.has(id));c=this.held.size+(l.some(id=>!this.whole(id))?l.length:0);
      const n=this.nodes.get('i'+this.oldest());if(n){const s=this.scroll.getBoundingClientRect(),r=n.getBoundingClientRect();up=r.top<s.top+4&&r.bottom<=s.bottom}else{const o=this.ord.get(this.list)||[],k=o.indexOf('i'+this.oldest());up=!!this.held.size||(k>=0&&k<this.list.win.lo)}
    }
    if(b.hidden&&c&&this.ptr){const r=$('.hold',this.root).getBoundingClientRect(),[x,y]=this.ptr;$('.float',this.root).classList.toggle('top',Math.abs(x-(r.left+r.width/2))<130&&r.bottom-y<110)}
    b.hidden=!c;const k=c+(away?'':up?'u':'d');if(c&&this.jumpK!==k)b.innerHTML=`${ic(away||up?'up':'down')}${c} new`;this.jumpK=c?k:'';
  }
  oldest(){const m=this.index();let a=1/0,o;for(const id of this.unseen){const e=m.get(id);if(e&&e[1]<a&&!this.whole(id)){a=e[1];o=id}}return o}
  toNew(){
    const away=this.mode!=='list'||this.q!==null,first=away?[...this.since][0]:null;
    if(away){this.keepAt=null;this.home()}
    if(this.held.size){this.open=this.asking=null;this.sel.clear();this.touched=0;this.force=true;this.render()}
    const id=first??this.oldest();if(id==null)return;
    const far=!this.nodes.has('i'+id);if(far){this.goal='i'+id;this.render()}
    const n=this.nodes.get('i'+id);if(!n)return;
    const s=this.scroll.getBoundingClientRect(),r=n.getBoundingClientRect();
    /* a row taller than the page: its start first, then its end */
    const d=r.height>s.height-56&&(r.top<s.top-4||r.top>s.top+20)&&!(r.top<s.top&&r.bottom>s.bottom)?r.top-s.top-8:r.bottom-s.bottom+56;
    this.scroll.scrollTo({top:Math.max(0,this.scroll.scrollTop+d),behavior:calm()||far||Math.abs(d)>3*s.height?'auto':'smooth'});n.focus({preventScroll:true});
  }

  /* ----- media, viewer ----- */
  get pics(){return this.S.items.filter(i=>!i.x&&!i.gone&&(i.from===this.dev||this.shown.has(i.id))).reverse().flatMap(i=>i.kind==='set'?i.pics.map((p,k)=>({i,k,id:kid(i,k),name:p[0],src:p[1],size:i.files?.[k]?.size})):/image|video/.test(i.kind)?[{i,k:0,id:i.id,name:i.name,src:i.src,size:i.size}]:[])}
  /* media: 240 pictures at most are in the page; the first visible one keeps its place when others come and go */
  turn(){
    if(this.due)return;const s=this.scroll,n=this.mN||0;
    if(this.mHi<n&&s.scrollHeight-s.scrollTop-s.clientHeight<600){this.mHi=Math.min(n,this.mHi+PAGE);this.mLo=Math.max(this.mLo,this.mHi-MEDIA);this.later()}
    else if(this.mLo&&s.scrollTop<600){this.mLo=Math.max(0,this.mLo-PAGE);this.mHi=Math.min(n,this.mLo+MEDIA);this.later()}
  }
  mSpot(){const t=this.scroll.getBoundingClientRect().top;for(const b of $$('.media button',this.alt)){const r=b.getBoundingClientRect();if(r.bottom>t+1)return[b.dataset.id,b.dataset.k,r.top]}}
  mBack([id,k,y]){const b=$$('.media button',this.alt).find(b=>b.dataset.id===id&&b.dataset.k===k);if(b)this.scroll.scrollTop+=b.getBoundingClientRect().top-y}
  media(){
    const all=this.S.items.filter(i=>!i.x&&!i.gone&&/image|set|video|pdf/.test(i.kind)).reverse().flatMap(i=>(i.pics||[[i.name,i.src]]).map((p,k)=>({i,p,k})));
    if(!all.length)return '<div class="blank"><h2>No photos, videos or PDFs yet.</h2></div>';
    this.mN=all.length;let h='',day=null,lo=Math.min(this.mLo,all.length-1);
    /* cut whole lines only, so no picture changes its column */
    if(lo){const g=$('.media',this.alt),c=g?getComputedStyle(g).gridTemplateColumns.split(' ').length:1,s=all.findIndex(a=>a.i.d===all[lo].i.d);lo=s+Math.floor((lo-s)/c)*c}
    for(const{i,p,k}of all.slice(lo,this.mHi)){
      if(i.d!==day){h+=`${day===null?'':'</div>'}<h3 class="day">${dayName(i.d)}</h3><div class="media">`;day=i.d}
      const t=`${p[0]}\n${i.from===this.dev?'Sent':'From '+this.who(i.from)}, ${when(i)}, ${size(i.files?.[k]?.size??i.size)}`;
      h+=i.kind==='pdf'||this.broken.has(p[1])||!pict(p[1])?`<button class="from-${side(i)} doc" data-do="${i.kind==='pdf'?'open':'view'}" data-id="${esc(i.id)}" data-k="${k}" title="${esc(t)}"><span class="ext">${esc(ext(p[0]))}</span><b>${mid(p[0])}</b></button>`:`<button class="from-${side(i)}" data-do="view" data-id="${esc(i.id)}" data-k="${k}" title="${esc(t)}" aria-label="View ${esc(short(p[0]))}, ${esc(when(i))}"><img src="${esc(pict(p[1]))}" alt="" loading="lazy" decoding="async">${i.kind==='video'?`<span class="play">${play}</span>`:''}</button>`;
    }
    return h+'</div>';
  }
  /* the viewer holds the ID of the file itself, so a changed group cannot put another file under its buttons */
  view(id,k=0){const p=this.pics.find(p=>p.i.id===id&&p.k===+k);if(!p)return;this.vback=document.activeElement;this.vi={id:p.i.id,file:p.id};this.pickup(id);this.vdraw();this.back()}
  vat(){return this.pics.findIndex(p=>p.id===this.vi.file)}
  /* the link can drop while the viewer is open */
  vsync(){
    const ps=this.pics,n=this.vat(),p=ps[n];if(!p)return;this.vi.id=p.i.id;const b=$('[data-do=vsave]',this.over),w=$('.vwhy',this.over),no=this.why('save',p.i);
    b.setAttribute('aria-disabled',!!no);b.title=no;if(w.textContent!==no)w.textContent=no;
    $('.cnt',this.over).textContent=`${n+1} of ${ps.length}`;
    for(const[v,off]of[['vp',!n],['vn',n===ps.length-1]])for(const b of $$(`[data-do=${v}]`,this.over))b.matches('.vbot *')?b.disabled=off:b.hidden=off;
  }
  vdraw(){
    const ps=this.pics,n=this.vat(),p=ps[n];if(!p)return this.vclose();
    const vid=p.i.kind==='video',L=this.dev==='L',lost=this.broken.has(p.src)||!pict(p.src),had=this.over.contains(document.activeElement)?document.activeElement.dataset.do:null;
    this.over.innerHTML=`<div class="view" role="dialog" aria-modal="true" aria-label="${esc(short(p.name))}"><div class="vtop"><button class="sq" data-do="vx" aria-label="Back">${ic('back')}</button><div><b>${mid(p.name)}</b><span>${p.i.from===this.dev?'Sent':'From '+esc(this.who(p.i.from))}, ${esc(when(p.i))}${p.size?', '+size(p.size):''}</span></div>${L?`<button class="act" data-do="vfolder">Show in folder</button>`:''}</div>
      <div class="pic"><button class="sq pv" data-do="vp" aria-label="Previous" ${n?'':'hidden'}>${ic('l')}</button>${lost?`<p class="lostp">Picture not available</p>`:`<img src="${esc(pict(p.src))}" alt="${esc(p.name)}" draggable="false">`}${vid&&!lost?`<button class="play" data-do="vplay" aria-label="Play">${play}</button><div class="film"><i></i></div>`:''}<button class="sq nx" data-do="vn" aria-label="Next" ${n<ps.length-1?'':'hidden'}>${ic('r')}</button></div>
      <div class="vbot"><div>${L?'<span class="hint">← → to step, Esc to close</span>':`<button class="sq" data-do="vp" aria-label="Previous" ${n?'':'disabled'}>${ic('l')}</button><button class="sq" data-do="vn" aria-label="Next" ${n<ps.length-1?'':'disabled'}>${ic('r')}</button>`}</div><span class="cnt">${n+1} of ${ps.length}</span><div class="ends">${L&&!vid?`<button class="btn plain" data-do="vcopy" title="Copy (Ctrl+C)">Copy</button>`:''}<button class="btn" data-do="vsave">${L?'Save as':'Save'}</button></div><p class="vwhy" role="status"></p></div></div>`;this.vsync();
    this.zoom($('.pic',this.over));
    ($(`[data-do="${had}"]:not([hidden]):not([disabled])`,this.over)||$('[data-do=vx]',this.over)).focus({preventScroll:true});
  }
  /* wheel, pinch, double click or double tap to zoom; drag to pan; swipe changes the picture only at fit size */
  zoom(pic){
    const im=$('img',pic);if(!im)return;let z=1,x=0,y=0,tap=0,d0=0,moved=false,start=null;const pts=new Map();
    const box=()=>pic.getBoundingClientRect(),fit=()=>{const b=box(),r=Math.min(b.width/(im.naturalWidth||1),b.height/(im.naturalHeight||1));return[im.naturalWidth*r,im.naturalHeight*r,1/r]};
    const put=()=>{const b=box(),[w,h]=fit(),mx=Math.max(0,(w*z-b.width)/2),my=Math.max(0,(h*z-b.height)/2);if(z>1){x=Math.max(-mx,Math.min(mx,x));y=Math.max(-my,Math.min(my,y))}else x=y=0;im.style.transform=z===1?'':`translate(${x}px,${y}px) scale(${z})`;pic.classList.toggle('in2',z>1);this.vz=z};
    const at=(nz,cx,cy)=>{const b=box();nz=Math.max(1,Math.min(Math.max(4,fit()[2]*2),nz));const px=cx-b.left-b.width/2,py=cy-b.top-b.height/2;x=px-(px-x)*nz/z;y=py-(py-y)*nz/z;z=nz;put()};
    const flip=e=>at(z>1?1:Math.max(2,fit()[2]),e.clientX,e.clientY);
    pic.onwheel=e=>{e.preventDefault();at(z*Math.exp(-e.deltaY*.0022),e.clientX,e.clientY)};
    pic.onpointerdown=e=>{if(e.target.closest('button,video'))return;pts.set(e.pointerId,e);try{pic.setPointerCapture(e.pointerId)}catch{}moved=false;start=[e.clientX,e.clientY,x,y];if(pts.size===2){const[a,b]=[...pts.values()];d0=[Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),z]}};
    pic.onpointermove=e=>{if(!pts.has(e.pointerId))return;pts.set(e.pointerId,e);if(pts.size===2){moved=true;const[a,b]=[...pts.values()];at(d0[1]*Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/d0[0],(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2);return}const dx=e.clientX-start[0],dy=e.clientY-start[1];if(Math.hypot(dx,dy)>6)moved=true;if(z>1){x=start[2]+dx;y=start[3]+dy;put()}else if(!d0)im.style.transform=`translateX(${dx}px)`};
    pic.onpointerup=pic.onpointercancel=e=>{if(!pts.delete(e.pointerId))return;if(pts.size){start=[[...pts.values()][0].clientX,[...pts.values()][0].clientY,x,y];return}const dx=e.clientX-start[0],pinch=d0;d0=0;
      if(z===1&&!pinch){im.style.transform='';if(e.type==='pointerup'&&Math.abs(dx)>50)return this.vstep(dx<0?1:-1)}
      if(!moved&&e.type==='pointerup'){const n=performance.now();if(n-tap<320){tap=0;flip(e)}else tap=n}};
    this.vz=1;
  }
  vstep(d){const p=this.pics[this.vat()+d];if(p){this.vi={id:p.i.id,file:p.id};this.vdraw()}}
  vclose(){this.over.innerHTML='';const id=this.vi?.id;this.vi=null;this.render();const b=this.vback;(b&&b.isConnected&&b!==document.body?b:this.nodes.get('i'+id)||this.scroll).focus({preventScroll:true})}

  /* ----- pairing and settings ----- */
  get url(){return `http://${this.S.urls[0]}/#${this.S.code}`}
  pairTicket(){
    const S=this.S;let qr='';
    if(!S.urls.length)return `<div class="pairt tear"><div class="c"><b class="t">This laptop has no network address.</b><p>Connect it to Wi-Fi.</p></div><div class="end"></div></div>`;
    try{const q=qrcode(0,'M');q.addData(this.url);q.make();const n=q.getModuleCount();let d='';for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(q.isDark(y,x))d+=`M${x} ${y}h1v1h-1z`;qr=`<div class="qr" role="img" aria-label="QR code that pairs your phone"><svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><path d="${d}"/></svg></div>`}catch{qr='<p class="qrbad">Could not draw the code. Use the link.</p>'}
    const sc=S.code.length>10?S.code.slice(0,4)+'…'+S.code.slice(-4):S.code;
    return `<div class="pairt tear"><div class="c">${qr}<div class="d"><b class="t">Point your phone camera here</b><span class="url">http://${esc(S.urls[0])}/<span>#${esc(sc)}</span></span>${this.pick.newcode?`<p><b>Replace the code?</b> Your phone must scan the new one.</p><div class="rowb"><button class="btn plain" data-do="codeno">Cancel</button><button class="btn" data-do="codeyes">Replace</button></div>`:`<div class="rowb"><button class="btn" data-do="copyurl">${this.copied?'Link copied':'Copy link'}</button><button class="btn plain" data-do="newcode">Replace code</button></div>${S.urls[1]?`<p class="alt1">Not working? Try <span>${S.urls.slice(1).map(esc).join(', ')}</span></p>`:''}`}</div></div><div class="end"><time>${esc(sc)}</time></div></div>`;
  }
  joinView(){return `<div class="blank"><h2>This phone is not paired.</h2><p>On the laptop, open Ferry, then Settings. Point this phone’s camera at the code.</p><p>Or paste the link from the laptop:</p><div class="rowb"><input class="field" name="join" aria-label="Pairing link" placeholder="http://…" value="${esc(this.pick.link||'')}"><button class="btn" data-do="join">Pair</button></div>${this.pick.bad?'<p class="warn" role="alert">That link does not match the laptop’s code. Copy it again.</p>':''}</div>`}
  settings(){
    const S=this.S,L=this.dev==='L',th=mem.get('theme')||'system',used=this.used,c=this.pick.cut,k={f:0,t:0};S.items.forEach(i=>i.gone||(i.text?k.t++:k.f+=i.files?.length||1));
    return `<div class="set">
    <section><h3>${L?'Your phone':'Your laptop'}</h3><div>${L?this.pairTicket():`<p class="line1">${S.link==='on'?'Paired. Laptop connected.':'Paired. Laptop not connected.'}</p><div class="rowb"><button class="btn plain" data-do="copyurl">${this.copied?'Link copied':'Copy pairing link'}</button><button class="btn plain" data-do="unpair">${this.pick.unpair?'Tap again to unpair':'Unpair this phone'}</button></div>${this.pick.unpair?'<p>You must scan the code to return.</p>':''}`}</div></section>
    <section><h3>Theme</h3><div class="seg">${['system','light','dark'].map(t=>`<button data-do="theme" data-v="${t}" aria-pressed="${t===th}">${t[0].toUpperCase()+t.slice(1)}</button>`).join('')}</div></section>
    <section><h3><label for="nm${this.dev}">This ${L?'laptop':'phone'}’s name</label></h3><div><input class="field" id="nm${this.dev}" name="nm" dir="auto" maxlength="40" value="${esc(S.names[this.dev])}"></div></section>
    <section class="store"><h3>Storage</h3><div><div class="gauge ${used>=S.limit*.9?'full':''}" role="img" aria-label="${size(used)} of ${size(S.limit)} used"><i style="transform:scaleX(${Math.min(1,Math.max(.006,used/S.limit))})"></i></div><p>${used>S.limit?`<b class="warn">Storage is over its limit: ${size(used)} of ${size(S.limit)}.</b> Delete old files below.`:`${size(used)} of ${size(S.limit)} used on the laptop.`} ${plural(k.f,'file')}, ${plural(k.t,'text')}.</p></div></section>
    <section><h3>Delete files older than</h3><div><div class="seg" role="group" aria-label="Older than">${[['7','7 days'],['15','15 days'],['30','30 days'],['c','Other']].map(([v,t])=>`<button data-do="cut" data-v="${v}" aria-pressed="${v===c}">${t}</button>`).join('')}${c==='c'?`<label class="days"><input class="field" name="days" type="number" inputmode="numeric" min="1" max="3650" value="${esc(this.pick.days)}"> days</label>`:''}</div>
      <div class="sweep">${this.sweep()}</div></div></section>
    ${L?`<section><h3>Keys</h3><div class="keys"><kbd>Ctrl Alt F</kbd><span>Show Ferry from anywhere</span><kbd>Ctrl Alt V</kbd><span>${S.keyTaken?'Another app uses this key.':'Send the clipboard from anywhere'}</span><kbd>Ctrl C</kbd><span>Copy the newest text from your phone</span><kbd>Ctrl F</kbd><span>Find</span><kbd>↑ ↓</kbd><span>Move through items</span><kbd>Enter</kbd><span>Copy or open the item</span><kbd>Space</kbd><span>More actions</span><kbd>Ctrl or Shift click</kbd><span>Select several items</span><kbd>Ctrl P</kbd><span>Pin the item</span><kbd>Delete</kbd><span>Delete the item</span></div></section>`:''}
    <p class="foot">${S.version?`Ferry ${esc(S.version)}. `:''}Everything is stored on ${L?'this':'your'} laptop.</p></div>`;
  }
  get old(){const n=this.pick.cut==='c'?+this.pick.days:+this.pick.cut;return n>=1&&Number.isInteger(n)?this.S.items.filter(i=>isFile(i)&&!i.gone&&!i.pinned&&!i.x&&i.d>n):null}
  sweep(){
    const o=this.old,n=o?.reduce((s,i)=>s+(i.files?.length||1),0);if(!o)return '<p>Type a whole number of days, 1 or more.</p>';if(!n)return `<p>No files are older than ${this.pick.cut==='c'?+this.pick.days:this.pick.cut} days.</p>`;
    const nm=plural(n,'file');
    return `<p>${nm}, ${size(o.reduce((s,i)=>s+i.size,0))}: ${o.slice(0,3).map(i=>esc(cutMid(i.name,40))).join(', ')}${o.length>3?` and ${o.length-3} more`:''}. Texts, names and pinned files stay.</p>${this.pick.sure?`<div class="rowb"><button class="btn plain" data-do="sweepno">Cancel</button><button class="btn" data-do="sweepyes">Delete ${nm} from the laptop</button></div>`:`<button class="btn plain" data-do="sweep">Delete ${nm}</button>`}`;
  }

  /* ----- doing ----- */
  pickup(id){const i=this.item(id);if(!i||i.from===this.dev)return;this.punched.add(id);this.unseen.delete(id);this.fresh.delete(id)}
  mark(id,v,s,ms){this.flash[id]={v,s};clearTimeout(this.timers.get(id));if(ms)this.timers.set(id,setTimeout(()=>{delete this.flash[id];this.timers.delete(id);this.render()},ms));this.render()}
  /* calls without a word of their own: the note comes after the answer */
  async tell(p,ok){try{await p;if(ok)this.say(ok)}catch{this.say('That did not work. Try again.')}}
  /* the word changes to "Opened" only after the answer */
  async run(v,i,file){
    if(this.flash[i.id]?.s==='busy')return;
    const no=this.why(v,i);if(no)return this.say(no);
    const id=i.id;this.mark(id,v,'busy');
    let r;try{r=await this.io.act(v,i,file)}catch{this.mark(id,v,'bad',6000);this.live(FAIL[v]);return}
    if(r==='cancelled'){delete this.flash[id];return this.render()}
    if(!this.item(id))return;
    if(i.from!==this.dev)this.punched.add(id);const was=this.fresh.has(id);this.unseen.delete(id);
    this.mark(id,v,'ok',1300);this.live(DONE[v]||'');
    const s=$('.stock',this.nodes.get('i'+id)||document.createElement('i'));if(s&&!calm())s.animate([{transform:'none'},{transform:'translateY(3px)'},{transform:'none'}],160);
    if(was)setTimeout(()=>{this.fresh.delete(id);this.render()},900);
  }
  prime(i){if(!i||i.gone||i.x)return;this.doit(this.main(i),i)}
  doit(v,i,k){
    if(i.x&&v!=='del')return;
    switch(v){
      case'view':this.view(i.id,k);break;
      case'list':this.lists.has(i.id)?this.lists.delete(i.id):this.lists.add(i.id);if(i.from!==this.dev)this.unseen.delete(i.id);this.render();break;
      case'pick':{this.free=i.id;this.open=null;this.render();const t=$('.txt',this.nodes.get('i'+i.id));if(t){const r=document.createRange();r.selectNodeContents(t);const s=getSelection();s.removeAllRanges();s.addRange(r)}break}
      case'pin':this.pin(i.id);break;
      case'del':{const no=this.why(v,i);if(no)return this.say(no);this.asking=i.id;this.keepFile=true;this.open=i.from===this.dev?i.id:null;this.aim=`${sel4(i.id)} [data-do=delno]`;this.render();break}
      default:this.run(v,i);
    }
  }
  async pin(id){
    const i=this.item(id);if(!i)return;const no=this.why('pin',i);if(no)return this.say(no);
    const on=!i.pinned,n=ids(i).length;
    /* the server pins files one by one and drops the oldest over the limit */
    if(on&&n>MAXPINS)return this.say('Five pins is the most. This has '+n+' files.');
    if(on&&this.S.items.reduce((s,i)=>s+(i.pinned?ids(i).length:0),n)>MAXPINS)return this.say('Five pins is the most. Unpin one first.');
    try{await this.io.pin(ids(i),on)}catch{return this.say(FAIL.pin)}
    this.render();if(!on)this.say('Unpinned '+short(label(i),60),id);else this.say('Pinned '+short(label(i),60));
  }
  async remove(which,keepFile){
    const at=which.length===1?(this.ord.get(this.list)||[]).indexOf('i'+which[0]):-1,l=which.map(id=>this.item(id)).filter(Boolean);
    this.asking=this.open=null;this.sel.clear();
    try{await this.io.remove(l.flatMap(ids),{keepFile})}catch{this.render();return this.say(FAIL.del)}
    this.stale=true;this.render();this.say(l.length>1?`Deleted ${l.length} items`:'Deleted');if(this.dev==='L'&&at>=0)this.goTo(this.list,at);
  }
  select(id,range){
    if(range&&this.last!=null){const l=(this.ord.get(this.nodes.get('i'+id)?.parentNode||this.list)||[]).filter(k=>k[0]==='i').map(k=>k.slice(1)),a=l.indexOf(this.last),b=l.indexOf(id);if(a>=0&&b>=0)for(let k=Math.min(a,b);k<=Math.max(a,b);k++)this.sel.add(l[k]);else this.sel.add(id)}
    else this.sel.has(id)?this.sel.delete(id):this.sel.add(id);
    for(const s of this.sel)if(this.item(s)?.x)this.sel.delete(s);
    this.last=id;this.open=this.asking=null;this.render();this.live(`${this.sel.size} selected`);
  }
  insert(t){this.ta.focus();this.ta.setRangeText(t,this.ta.value.length,this.ta.value.length,'end');this.typed()}
  toList(){if(this.mode!=='list'||this.q!==null){this.mode='list';this.q=null;this.barK=this.pinK=null}this.since.clear();this.open=this.asking=null;this.sel.clear();this.force=true;this.scroll.scrollTop=0;if(this.bookEl)this.bookEl.scrollTop=0}
  /* the text leaves the writing area only when the bridge has accepted it; what was typed meanwhile stays */
  async send(){
    const t=this.ta.value;if(!this.S.paired)return this.say(this.dev==='L'?'Pair your phone first.':'Not paired. Scan the code on your laptop.');if(!t.trim()){this.ta.focus();return}
    if(this.sending)return;this.sending=true;this.typed();const slow=setTimeout(()=>this.say('Sending…'),600);
    this.toList();this.render();this.ta.focus({preventScroll:true});
    try{
      await this.io.sendText(t.trim());
      const v=this.ta.value;if(v.startsWith(t))this.ta.value=v.slice(t.length).replace(/^\n/,'');
      $('.note',this.root).textContent==='Sending…'&&($('.note',this.root).hidden=true);
    }catch{this.say('Could not send. Your text is still here.')}
    finally{clearTimeout(slow);this.sending=false;this.typed()}
  }
  files(raw,folder){
    this.attach=false;if(!raw.length)return this.render();
    if(!this.S.paired)return this.say(this.dev==='L'?'Pair your phone first.':'Not paired. Scan the code on your laptop.');
    const seen=folder?raw.filter(f=>!(f.webkitRelativePath||f.name).split('/').some(p=>p[0]==='.')):raw,hidden=raw.length-seen.length,ok=seen.filter(f=>f.size<=MAXFILE),big=seen.length-ok.length;
    if(this.pend?.bad&&!folder&&!this.pend.folder)ok.unshift(...this.pend.fs);
    if(big)this.say(big===1?`${cutMid(seen.find(f=>f.size>MAXFILE).name,40)} is too large. The limit is 1 GB per file.`:`${big} files are too large. The limit is 1 GB per file.`);
    else if(hidden)this.say(`${plural(hidden,'hidden file')} ${hidden===1?'was':'were'} left out.`);
    if(ok.length>ASK){this.pend={fs:ok,folder};this.aim='[data-do=pendyes]';return this.render()}
    if(ok.length)this.push(ok,folder);else this.render();
  }
  /* files that the bridge refuses stay here, with "Try again" */
  async push(fs,folder){
    if(this.pend)this.pend={fs,folder,busy:true};this.toList();this.render();
    const f=fs.map(f=>{const img=/^image\//.test(f.type||''),name=f.name||'Pasted image.png';return{name,size:f.size,kind:img?'image':/^video\//.test(f.type||'')?'video':/\.pdf$/i.test(name)?'pdf':'file',src:img||/^video\//.test(f.type||'')?this.io.preview(f):undefined,raw:f}});
    const l=pack(f,folder),r=await Promise.allSettled(l.map(async o=>this.io.sendFiles(o)));
    const lost=l.filter((o,k)=>r[k].status==='rejected').flatMap(o=>o.files?o.files.map(f=>f.raw):[o.raw]);
    if(lost.length){this.pend={fs:lost,folder,bad:true};this.live('Could not send.')}else if(this.pend?.fs===fs)this.pend=null;this.render();
  }
  typed(){const v=this.ta.value;$('.compose',this.root).classList.toggle('has',!!v);mem.set('draft.'+this.dev,v);this.ta.className=v.length>240?'l':v.length>70?'m':'';$('.send',this.root).disabled=!v.trim()||!this.S.paired||!!this.sending;
    if(!CSS.supports('field-sizing','content')){this.ta.style.height='auto';this.ta.style.height=this.ta.scrollHeight+'px'}}
  input(e){
    const t=e.target;
    if(t===this.ta)this.typed();
    else if(t.closest('.find')){this.q=t.value;this.scroll.scrollTop=0;this.render()}
    else if(t.name==='days'){this.pick.days=t.value;this.pick.sure=0;$('.sweep',this.root).innerHTML=this.sweep();this.altHtml=this.settings()}
    else if(t.name==='join'){this.pick.link=t.value;if(this.pick.bad){this.pick.bad=0;$('.warn',this.alt)?.remove()}this.altHtml=this.joinView()}
    else if(t.name==='nm'){this.tell(this.io.rename(t.value.trim()||(this.dev==='L'?'laptop':'phone')));this.altHtml=this.settings()}
  }
  click(e){
    if(this.long){this.long=false;e.preventDefault();return}
    const b=e.target.closest('[data-do]'),n=e.target.closest('.row'),id=b?.dataset.id??n?.dataset.id,i=this.item(id);
    if(n&&this.was&&performance.now()-this.wasAt<250&&e.detail){const o=this.was.find(([,t,d])=>e.clientY>=t&&e.clientY<d);if(o&&o[0]!=='i'+id&&n.parentNode===this.list){e.preventDefault();return}}
    if(n&&i&&(this.sel.size||(this.dev==='L'&&(e.ctrlKey||e.metaKey||e.shiftKey)))&&this.asking==null){e.preventDefault();getSelection().removeAllRanges();return this.select(id,e.shiftKey)}
    if(!b){
      if(n&&i&&!String(getSelection())&&!i.x&&i.from!==this.dev&&e.target.closest('.txt,.link,.file')&&!e.target.closest('.names'))this.prime(i);
      if(this.attach&&!e.target.closest('.sheet'))this.closeTop();
      return;
    }
    const v=b.dataset.do;
    if(v==='link'){e.preventDefault();const u=b.getAttribute('href');return web(u)?this.tell(this.io.link(u)):undefined}
    if(b.getAttribute('aria-disabled')==='true')return this.say(b.title);
    if(v==='file1')return this.run('open',i,kid(i,+b.dataset.k));
    if(v==='list'||(VERB[v]&&i))return i&&(i.x?(this.lists.has(id)?this.lists.delete(id):this.lists.add(id),(this.nodes.get('i'+id)||{}).sig=null,(this.nodes.get('i'+id)||{}).done=null,this.render()):this.doit(v,i,b.dataset.k));
    switch(v){
      case'send':this.send();break;
      case'attach':this.attach=!this.attach;this.q=null;this.aim=this.attach?'.from3 button':'.plus';this.render();break;
      case'pinsopen':this.pinsOpen=!this.pinsOpen;this.attach=false;this.pinK=null;this.render();this.tight();break;
      case'files':$('.f1',this.root).click();break;case'photos':$('.f2',this.root).click();break;case'dir':$('.f3',this.root).click();break;
      case'pendyes':if(!this.pend.busy)this.push(this.pend.fs,this.pend.folder);break;case'pendno':this.pend=null;this.render();break;
      case'more':{const o=this.open===id;this.open=o?null:id;this.asking=null;this.free=null;if(!e.detail)this.aim=o?sel4(id):`${sel4(id)} .more .act,${sel4(id)} .stubmore .act`;this.pop=id;this.render();this.pop=null;break}
      case'full':{const f=this.full.has(id);f?this.full.delete(id):this.full.add(id);this.render();if(f)this.nodes.get('i'+id)?.scrollIntoView({block:'nearest'});break}
      case'delyes':this.remove([id],this.keepFile);break;
      case'delno':this.asking=null;this.aim=sel4(id);this.render();break;
      case'retry':this.tell(this.io.retry(id));break;
      case'cancel':this.tell(this.io.cancel(id),'Cancelled '+cutMid(i.folder||label(i),50));break;
      case'unpin':this.pin(id);break;
      case'undopin':{const u=this.undo;$('.note',this.root).hidden=true;if(!this.item(u)?.pinned)this.pin(u);break}
      case'unfold':{const k=b.dataset.k,on=this.unfolded.has(k);on?this.unfolded.delete(k):this.unfolded.add(k);this.render();break}
      case'pinned':this.prime(i);break;
      case'jump':this.toNew();break;
      case'home':this.home();break;case'find':this.find();break;
      case'media':case'settings':this.room(v);break;
      case'clean':this.room('settings');$('.store',this.root)?.scrollIntoView();break;
      case'min':case'max':case'hide':this.tell(this.io.window(v));break;case'restart':this.tell(this.io.restart());break;
      case'theme':theme(b.dataset.v);this.render();break;
      case'cut':this.pick.cut=b.dataset.v;this.pick.sure=0;this.render();if(b.dataset.v==='c')$('[name=days]',this.root).select();break;
      case'sweep':this.pick.sure=1;this.aim='[data-do=sweepno]';this.render();break;case'sweepno':this.pick.sure=0;this.aim='[data-do=sweep]';this.render();break;
      case'sweepyes':{const o=this.old||[];this.pick.sure=0;this.tell(this.io.cleanup(o.flatMap(ids)),'Deleted '+plural(o.reduce((s,i)=>s+(i.files?.length||1),0),'file'));break}
      case'copyurl':this.io.copy(this.url).then(()=>{this.copied=true;this.render();setTimeout(()=>{this.copied=false;this.render()},1300)},()=>this.say('Could not copy. Select the link instead.'));break;
      case'newcode':this.pick.newcode=1;this.aim='[data-do=codeno]';this.render();break;case'codeno':this.pick.newcode=0;this.aim='[data-do=newcode]';this.render();break;
      case'codeyes':this.pick.newcode=0;this.tell(this.io.newCode());break;
      case'unpair':if(this.pick.unpair){this.pick.unpair=0;this.mode='list';this.tell(this.io.unpair())}else{this.pick.unpair=1;this.render()}break;
      case'join':{const f=$('[name=join]',this.root),u=f.value.trim();this.pick.link=u;this.io.pair(u).catch(()=>false).then(ok=>{if(ok){this.pick.bad=0;this.pick.link='';this.render()}else{this.pick.bad=1;this.render();$('[name=join]',this.root)?.select()}});break}
      case'manycopy':{const l=this.S.items.filter(i=>this.sel.has(i.id)&&i.text);this.io.copy(l.map(i=>i.text).join('\n')).then(()=>{l.forEach(i=>this.pickup(i.id));this.sel.clear();this.render();this.say(`Copied ${plural(l.length,'text')}`)},()=>this.say(FAIL.copy));break}
      case'manysave':{const l=this.S.items.filter(i=>this.sel.has(i.id)&&isFile(i)&&!i.gone),no=this.why('save',l[0]);if(no)return this.say(no);Promise.all(l.map(i=>this.io.act('save',i))).then(()=>{l.forEach(i=>this.pickup(i.id));this.sel.clear();this.render();this.say(`Saved ${plural(l.length,'item')}`)},()=>this.say(FAIL.save));break}
      case'manydel':{const no=this.why('del',{});if(no)return this.say(no);this.asking=ALL;this.keepFile=true;this.barK=null;this.aim='[data-do=manyno]';this.render();break}
      case'manyno':this.closeTop();break;case'manyyes':this.remove([...this.sel],this.keepFile);break;
      case'manyoff':this.sel.clear();this.render();break;
      case'vx':this.vclose();break;case'vp':this.vstep(-1);break;case'vn':this.vstep(1);break;
      case'vsave':case'vfolder':case'vcopy':this.vact(v);break;
      case'vplay':this.film();break;
    }
  }
  /* the browser's own player takes the place of the still picture */
  film(){
    const p=this.pics[this.vat()],pic=$('.pic',this.over),u=p&&this.io.film?.(p.i,p.id);if(!u)return this.say(FAIL.play);
    const m=document.createElement('video');m.controls=m.autoplay=m.playsInline=true;m.setAttribute('aria-label',p.name);
    m.onerror=()=>{if(m.isConnected){this.vdraw();this.say(FAIL.play)}};m.src=u;
    $('img',pic).replaceWith(m);$('.play',pic).remove();$('.film',pic).remove();m.focus({preventScroll:true});
  }
  async vact(v){const p=this.pics[this.vat()],b=$(`[data-do=${v}]`,this.over);if(!p||!b||b.dataset.w)return;if(v==='vsave'&&this.why('save',p.i))return this.vsync();const w=b.dataset.w=b.textContent,t={vsave:['saveas','Saving…','Saved'],vfolder:['folder','Opening…','Shown in folder'],vcopy:['copyimage','Copying…','Copied']}[v];
    b.textContent=t[1];try{if(await this.io.act(t[0],p.i,p.id)==='cancelled'){b.textContent=w;delete b.dataset.w;return}b.textContent=t[2]}catch{b.textContent='Failed';this.live(FAIL.save)}setTimeout(()=>{b.textContent=w;delete b.dataset.w},1400)}
  key(e){
    const t=e.target,typing=/INPUT|TEXTAREA/.test(t.tagName)&&t.type!=='checkbox',c=e.ctrlKey||e.metaKey,row=t.closest('.row'),i=row&&this.item(row.dataset.id),k=e.key,L=this.dev==='L';
    if(t.closest('.pins li')&&((c&&k.toLowerCase()==='p')||k==='Delete')){e.preventDefault();this.pin(t.dataset.id);this.ta.focus();return}
    if(this.vi){
      if(k==='Escape')this.vclose();else if(k==='ArrowRight')this.vstep(1);else if(k==='ArrowLeft')this.vstep(-1);else if(c&&k.toLowerCase()==='c'&&L)this.vact('vcopy');
      else if(k==='Tab'){const f=$$('button:not([hidden]):not([disabled]),video',this.over).filter(b=>b.offsetParent),n=f.indexOf(document.activeElement);f[(n+(e.shiftKey?-1:1)+f.length)%f.length].focus()}else return;
      e.preventDefault();return;
    }
    if(c&&!e.altKey){
      const l=k.toLowerCase();
      if(l==='f'){e.preventDefault();this.find();return}
      if(l===','){e.preventDefault();this.room('settings');return}
      if(l==='p'&&i){e.preventDefault();this.pin(i.id);return}
      if(k===' '&&i){e.preventDefault();this.select(i.id);return}
      if(l==='c'&&!String(getSelection())&&!(typing&&t.selectionStart!==t.selectionEnd)){
        if(this.sel.size){e.preventDefault();$('[data-do=manycopy]',this.root)?.click();return}
        const m=i||(!typing||!t.value?this.S.items.filter(i=>i.from!==this.dev&&i.text&&!i.x).pop():null);
        if(m&&m.text){e.preventDefault();this.run(this.looks(m)==='link'?'copylink':'copy',m)}
      }
      return;
    }
    if(e.altKey)return;
    if(t===this.ta&&k==='Enter'&&L&&!e.shiftKey&&!e.isComposing){e.preventDefault();this.send();return}
    if(k==='Escape'){e.preventDefault();if(!this.closeTop()&&L)this.ta.focus();return}
    const inside=row&&t!==row&&!typing;
    if(inside&&/^Arrow/.test(k)){e.preventDefault();const b=$$('button,input',row).filter(b=>b.offsetParent&&!b.disabled),n=b.indexOf(t);b[(n+(/Right|Down/.test(k)?1:-1)+b.length)%b.length].focus();return}
    if(k==='ArrowDown'||k==='ArrowUp'||((k==='Home'||k==='End')&&row)){
      const rs=$$('.row',row?row.parentNode:this.list),at=rs.indexOf(row);
      if(row){e.preventDefault();const u=row.parentNode;if(k==='Home')this.goTo(u,0);else if(k==='End')this.goTo(u,1/0,-1);else if(at===0&&k==='ArrowUp'&&!u.win?.lo)this.ta.focus();else rs[at+(k==='ArrowDown'?1:-1)]?.focus();return}
      if(k==='ArrowDown'&&(t.type==='search'||t===this.ta&&t.selectionStart===t.value.length)&&!this.list.hidden){e.preventDefault();this.goTo(this.list,0)}
      return;
    }
    if(t===row&&(k==='ArrowLeft'||k==='ArrowRight')&&this.wide){e.preventDefault();$('.row[tabindex="0"]',k==='ArrowLeft'?this.stubs:this.list)?.focus();return}
    if(t===row&&i){
      if(k==='Enter'){e.preventDefault();if(this.sel.size)this.select(i.id);else if(i.from===this.dev)$('.line',row).click();else this.prime(i);return}
      if(k===' '){e.preventDefault();if(this.sel.size)this.select(i.id);else $('[data-do=more],[data-do=unfold]',row)?.click();return}
      if(k==='Delete'&&!i.x){e.preventDefault();if(this.sel.size)$('[data-do=manydel]',this.root)?.click();else this.doit('del',i);return}
    }
    if(!typing&&k.length===1&&k!==' '&&this.mode==='list'&&L&&!this.sel.size&&!t.closest('button'))this.ta.focus();
  }
  drag(){
    let d=0;const r=this.root,file=e=>[...e.dataTransfer.types].includes('Files');
    r.addEventListener('dragstart',e=>{const n=e.target.closest?.('.row'),i=n&&this.item(n.dataset.id);if(!i)return;e.dataTransfer.effectAllowed='copy';if(i.text)return e.dataTransfer.setData('text/plain',i.text);
      /* inside a group, the picture or the name under the pointer is the file */
      const k=(this.grab&&n.contains(this.grab)?this.grab:e.target).closest('.pics [data-k],.names [data-k]')?.dataset.k;
      if(!this.io.dragOut(e,i,i.files&&k!=null?kid(i,+k):i.files?null:String(i.id))){e.preventDefault();if(i.files)this.say(i.pics?'Drag one photo at a time.':'Show the files, then drag one of them.')}});
    r.addEventListener('dragenter',e=>{if(file(e)){e.preventDefault();if(!d++&&!this.vi)this.over.innerHTML=`<div class="drop"><p class="shout">Drop to send to ${esc(this.who('P'))}</p></div>`}});
    r.addEventListener('dragover',e=>{if(file(e))e.preventDefault()});
    r.addEventListener('dragleave',e=>{if(file(e)&&!--d&&!this.vi)this.over.innerHTML=''});
    r.addEventListener('drop',e=>{if(!file(e))return;e.preventDefault();d=0;if(this.vi)this.vclose();this.over.innerHTML='';this.files([...e.dataTransfer.files])});
  }
}

/* ---------- theme ---------- */
function theme(t,keep=true){if(keep)mem.set('theme',t);const d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme:dark)').matches);document.documentElement.className=d?'t-dark':'t-light'}
matchMedia('(prefers-color-scheme:dark)').addEventListener('change',()=>theme(mem.get('theme')||'system',false));
/* ---------- start: the only call a page needs. back = the functions of the real server and Windows, see bridge.js ---------- */
function start({dev,root,S={},back={},io,unseen=[],shell=true,keepTheme}={}){
  dev??=/Android|iPhone|iPad/i.test(navigator.userAgent)?'P':'L';
  for(const[k,v]of Object.entries({items:[],link:'on',paired:true,names:{},code:'',urls:[],limit:2048*MB,version:''}))S[k]??=v;
  S.names.L??='laptop';S.names.P??='phone';
  if(keepTheme!==false)theme(mem.get('theme')||'system',false);
  if(!root){root=document.createElement('div');document.body.prepend(root)}
  if(shell){const s=document.createElement('div');s.className='shell';root.replaceWith(s);s.append(root)}
  const app=new App({dev,root,S,io:io||Ferry.bridge(dev,back)});app.reset(unseen);
  if(dev==='L')app.ta.focus({preventScroll:true});return app;
}
return{App,start,web,ids,kid,theme,join,pack,kindOf,label,isFile,short,cutMid,size,esc,mem,MARK,other,savedTheme:()=>mem.get('theme')||'system'};
})();

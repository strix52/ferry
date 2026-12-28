'use strict';
/* PART 2 OF 3: every call that leaves the page, to the server or to Windows.
   ui.js calls only this object. The real app keeps ui.js and style.css as they are and
   gives this file a real backend. index.html adds demo.js and demo.css; app.html does not.

   START     const app=Ferry.start({dev:'L'|'P', S, back, unseen:[ids], root?, shell?})
             Every part of S has a default, so Ferry.start({back}) shows an empty, paired list.

   STATE that ui.js reads (S), newest item last:
     items   [{id, from:'L'|'P', at?:ms, d:days ago, h:'14:20', kind:'text'|'link'|'code'|'image'|'video'|'pdf'|'file'|'set'|'batch',
              text  or  name,size,src(thumbnail),  pinned, gone(file deleted, name kept),
              pics:[[name,src]] for a set, files:[{id,name,size,kind,src}] for a set or batch, folder(sender only),
              x: present while it moves {s:'wait'|'move'|'fail', p:0..1 of the bytes, why:'Connection lost.', done:files done, cur:name now}}]
     link    'on' | 're' (reconnecting) | 'away' (other device not connected) | 'off' (no network)
     paired, names:{L,P}, code, urls:['10.0.0.4:9000', …], limit:bytes, version, server:'failed'?, keyTaken?

   IDS are opaque strings. Nothing sorts, adds or parses them. A number is turned into a string once, when it is read;
   send large integer IDs as JSON strings, because JSON itself rounds them.

   EVENTS    app.put(row) new or changed, app.drop(id) deleted, app.merge(rows) a full fresh list,
             app.resync(async()=>rows) after a reconnect: events that come while it loads are applied on top.
             All match by ID, so the same row twice counts once, and what was seen stays seen.
             Rows are one per file. Files from one sender within 4 s become one ticket (Ferry.join);
             the ticket keeps its rows in `parts`, and each file keeps its own ID.
             app.changed() after any other change of S. app.progress() while bytes move.
             A backend that keeps S.items itself calls app.arrived(item) in place of put.

   ANSWERS   Every call returns a promise. sendText and sendFiles resolve when the item is accepted; until then the
             writing area keeps the text and the file sheet keeps the files. The page says "Opened", "Deleted" and so on
             only after the promise resolves, and shows the failure sentence when it rejects.
             pin(ids,on), remove(ids,{keepFile}), cancel(ids), retry(ids), cleanup(ids) get a list: one ID for each stored row.
             file(verb,item,fileId) gets the ID of one file inside a ticket, or undefined for the whole ticket.

   DRAGGING A FILE OUT needs one of these two, on the laptop only:
             back.dragOut(event,item,fileId) starts a drag of the real file in the Windows shell and returns true, or
             back.url(item,fileId) returns the address of the original file; Chromium then downloads it where it is dropped.

   WINDOWS DRAWS THESE ITSELF, so they are not in style.css: the tray icon and its menu, the notification,
   the file, folder and "Save as" dialogs, and the drag image. demo.css has stand-ins for the first two. */
Ferry.bridge=(dev,back)=>{
  const need=n=>async(...a)=>back[n]?back[n](...a):Promise.reject(new Error('no backend for '+n));
  /* The phone page runs on plain http, where navigator.clipboard does not exist. The old command works there after a tap. */
  const copy=async t=>{
    if(back.copy)return back.copy(t);
    if(navigator.clipboard&&isSecureContext)try{return await navigator.clipboard.writeText(t)}catch{}
    const had=document.activeElement,a=document.createElement('textarea');a.value=t;a.readOnly=true;a.style.cssText='position:fixed;top:0;opacity:0;font-size:16px';document.body.append(a);a.select();a.setSelectionRange(0,t.length);
    const ok=document.execCommand('copy');a.remove();had?.focus?.({preventScroll:true});if(!ok)throw new Error('copy');
  };
  /* only http and https leave the page */
  const link=async u=>{if(!Ferry.web(u))throw new Error('not a web address');return back.link?back.link(u):void window.open(u,'_blank','noopener')};
  const MIME={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',heic:'image/heic',mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',pdf:'application/pdf',txt:'text/plain',zip:'application/zip'};
  /* fileId is null for a whole group: only a native drag can carry that */
  const dragOut=(e,i,id)=>{
    if(back.dragOut)return back.dragOut(e,i,id)!==false;
    const u=id!=null&&back.url?.(i,id);if(!u)return false;
    const full=new URL(u,document.baseURI).href;if(!Ferry.web(full))return false;
    const f=i.files?.find((f,k)=>Ferry.kid(i,k)===id)||i,name=String(f.name).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
    e.dataTransfer.setData('DownloadURL',`${MIME[/\.(\w+)$/.exec(name)?.[1].toLowerCase()]||'application/octet-stream'}:${name}:${full}`);return true;
  };
  return{
    copy,link,
    act(v,i,id){
      if(v==='copy'||v==='copylink')return copy(i.text);
      if(v==='open'&&i.kind==='link')return link(i.text);
      return need('file')(v,i,id); /* open, there (open on laptop), folder, save, saveas, path, copyimage */
    },
    pin:need('pin'),remove:need('remove'),cleanup:need('cleanup'),
    sendText:need('sendText'),sendFiles:need('sendFiles'),cancel:need('cancel'),retry:need('retry'),
    pair:need('pair'),unpair:need('unpair'),newCode:need('newCode'),rename:need('rename'),
    window:need('window'),restart:need('restart'),
    dragOut,
    /* the address the viewer plays a video from, or nothing */
    film:(i,id)=>back.film?.(i,id),
    preview:f=>f instanceof Blob?URL.createObjectURL(f):undefined,
    /* seen marks count only while a person can see the page */
    active:()=>back.active?back.active():!document.hidden&&document.hasFocus(),
    canFolder:'webkitdirectory' in HTMLInputElement.prototype&&(dev==='L'||!/iPhone|iPad/.test(navigator.userAgent))
  };
};

// Slugs are validated by the registry before rendering.
export function shareButton(slug: string) {
  return `<button class="btn share" data-share="${slug}" title="Copy a public, read-only link valid for 72 hours" aria-label="Share ${slug} · Copy public link for 72 hours">
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M5 12H3v9h18v-9h-2"/></svg> Share · 72h</button>`;
}

export const sharing = `
<style>
.share{color:var(--lead);border-color:var(--edge);background:var(--surface-soft)}
.share:hover{background:var(--surface-hover);border-color:var(--lead);color:var(--lead-hover)}
.share:disabled{opacity:.65;cursor:progress}
#share-note{position:fixed;z-index:120;bottom:18px;left:50%;transform:translateX(-50%);width:min(480px,92vw);padding:15px 18px;background:var(--surface);color:var(--ink);border:1px solid var(--edge);box-shadow:var(--shadow-float);border-radius:var(--radius-card);line-height:1.45;font-size:13.5px}
#share-note input{width:100%;margin:10px 0 4px;background:var(--surface-soft);color:var(--ink);border:1px solid var(--line-strong);border-radius:var(--radius-control);padding:8px 10px;font-family:var(--font-mono);font-size:12px}
#share-note .btn{margin:10px 8px 0 0}
</style>
<div id="share-note" hidden role="status" aria-live="polite"></div>
<script>
(() => {
 const note = document.getElementById('share-note');
 const hide = () => { note.hidden=true; note.replaceChildren() };
 const action = (name, click) => {
   const b = document.createElement('button');
   b.textContent=name; b.className='btn'; b.onclick=click; note.append(b);
 };
 function show(message,slug,manual) {
   note.hidden=false; note.textContent=message;
   if (manual) {
     const field=document.createElement('input');
     field.readOnly=true; field.value=manual; field.setAttribute('aria-label','Guest link');
     note.append(field); field.focus(); field.select();
   }
   note.append(document.createElement('br'));
   if(slug) action('Revoke all for '+slug,()=>revoke(slug));
   action('Close', hide);
 }
 async function request(slug,method){
   const r=await fetch('/api/platform/apps/'+encodeURIComponent(slug)+'/share',
     {method,headers:{'X-Agent-App-Hub-Share':'1'},redirect:'error',cache:'no-store'});
   const data=await r.json().catch(()=>null);
   if(!r.ok || !data) throw new Error(data?.error || 'Sharing unavailable. Enable Tailscale Funnel and configure /etc/agent-app-hub/funnel-key.');
   return data;
 }
 async function revoke(slug){
   if(!confirm('Disable every active link for '+slug+'?'))return;
   try {const data=await request(slug,'DELETE');show('Links revoked for '+slug+' · '+data.revoked)}
   catch(err){show(err.message)}
 }
 for(const btn of document.querySelectorAll('[data-share]')){
   btn.onclick=async()=>{
     const slug=btn.dataset.share;
     btn.disabled=true;
     show('Creating a 72-hour link for '+slug+'…');
     try {
       const result=request(slug,'POST');
       const text=result.then(data=>new Blob([data.url],{type:'text/plain'}));
       text.catch(()=>{});
       let copied=false;
       try{
         if(window.ClipboardItem && navigator.clipboard?.write)
           await navigator.clipboard.write([new ClipboardItem({'text/plain':text})]);
         else await navigator.clipboard.writeText((await result).url);
         copied=true;
       }catch{}
       const data=await result;
       show((copied?'Link copied. ':'Copy this link. ')+'Anyone with it can view '+slug+' until '+new Date(data.expiresAt).toLocaleString()+'.',slug,copied?null:data.url);
     }catch(err){show(err.message,slug)}
     finally{btn.disabled=false}
   };
 }
 for(const btn of document.querySelectorAll('[data-revoke]'))btn.onclick=()=>revoke(btn.dataset.revoke);
})();
</script>`;

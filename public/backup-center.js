/* Broker-only Backup Center UI. Server independently checks current broker role and password. */
(() => {
  'use strict';
  const section=document.getElementById('sec-storage');
  if(!section) return;
  function mount(){
    const wrap=section.querySelector('#sto-wrap');
    const old=section.querySelector('#bc-backup-center');
    if(typeof isOwner!=='function' || !isOwner()) { if(old) old.remove(); return; }
    if(!wrap || old) return;
    const panel=document.createElement('section');
    panel.id='bc-backup-center';
    panel.style.cssText='border:1px solid #D7DEEA;border-radius:8px;padding:18px;margin:16px 0;background:#fff;color:#122949;max-width:760px';
    panel.innerHTML='<h3 style="margin:0 0 8px;color:#23447B">Backup Center</h3>'+
      '<p style="margin:0 0 12px">Download an encrypted copy of brokerage records and uploaded files. Keep the backup and its separate recovery passphrase safe. No server-side copy is retained after a normal download.</p>'+
      '<form style="display:grid;gap:10px;max-width:500px">'+
      '<label>Confirm broker password<input type="password" required autocomplete="current-password" maxlength="256" style="display:block;width:100%;padding:9px"></label>'+
      '<label>Backup passphrase (20+ characters)<input type="password" required minlength="20" maxlength="256" autocomplete="new-password" style="display:block;width:100%;padding:9px"></label>'+
      '<label>Confirm backup passphrase<input type="password" required minlength="20" maxlength="256" autocomplete="new-password" style="display:block;width:100%;padding:9px"></label>'+
      '<button type="submit" style="background:#23447B;color:white;padding:12px;border:0;border-radius:5px;font-weight:bold;cursor:pointer">Create encrypted backup</button>'+
      '</form><p role="status" aria-live="polite" style="margin:12px 0 0"></p>'+
      '<p style="margin:10px 0 0"><a href="/backup-verify.html" target="_blank" rel="noopener noreferrer">Verify a downloaded backup</a></p>'+
      '<p style="font-size:12px;color:#52627A;margin-bottom:0">Export only; database schema and hosting settings are not included. Restores require a separate tested procedure. No automatic schedule.</p>';
    const form=panel.querySelector('form'), fields=form.querySelectorAll('input'), btn=form.querySelector('button'), status=panel.querySelector('[role=status]');
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      if(btn.disabled) return;
      const password=fields[0].value, passphrase=fields[1].value;
      if(passphrase!==fields[2].value || passphrase===password) {
        status.textContent='Use a separate passphrase and make sure both entries match.'; return;
      }
      if(typeof isOwner!=='function' || !isOwner() || !window.AUTH_TOKEN) {
        status.textContent='Sign in as the broker first.'; return;
      }
      btn.disabled=true; status.textContent='Preparing encrypted backup. Keep this page open.';
      form.reset();
      try {
        const response=await fetch('/api/backup-center/download',{
          method:'POST',cache:'no-store',headers:{'Content-Type':'application/json','Authorization':'Bearer '+window.AUTH_TOKEN},
          body:JSON.stringify({password,passphrase})
        });
        if(!response.ok) {
          let message='Backup was not completed.';
          try { const body=await response.json(); if(typeof body.error==='string') message=body.error; } catch(_){}
          throw new Error(message);
        }
        if(!(response.headers.get('content-disposition')||'').includes('.bcbackup')) throw new Error('Backup file was not returned.');
        const blob=await response.blob();
        if(blob.size<50) throw new Error('Backup file is incomplete.');
        const url=URL.createObjectURL(blob), a=document.createElement('a');
        a.href=url;a.download='BamaCoast-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bcbackup';
        document.body.appendChild(a);a.click();a.remove();
        setTimeout(()=>URL.revokeObjectURL(url),60000);
        status.textContent='Download started. Verify the saved file before relying on it.';
      } catch(error){status.textContent=error.message||'Backup failed.';}
      finally{btn.disabled=false;}
    });
    wrap.insertBefore(panel,wrap.firstChild);
  }
  new MutationObserver(mount).observe(section,{childList:true});
  mount();
})();

/* Private, broker-only download of retained source documents plus existing reports. */
let yearEndArchiveInventory=null,yearEndDownloadInProgress=false;
function yearEndDownloadControls(id){
 const now=new Date().getFullYear(),years=new Set([now,now-1,now-2,now-3,now-4,now-5,now-6,now-7,cdYear,...(cdData.deals||[]).flatMap(d=>[taxCalendarYear(d.closeDate),referralRecordedYear(d)]),...(exData||[]).map(e=>taxCalendarYear(e.date))]);
 const choices=[...years].filter(y=>Number.isInteger(y)&&y>=1900&&y<=now).sort((a,b)=>b-a);
 const selected=choices.includes(cdYear)?cdYear:now;
 return '<label style="font-size:12px;">Year <select id="'+id+'" class="stage-select">'+choices.map(y=>'<option value="'+y+'" '+(y===selected?'selected':'')+'>'+y+'</option>').join('')+'</select></label><button type="button" class="btn-sm primary" data-year-select="'+id+'" onclick="downloadCompleteYearEndPackage(document.getElementById(this.dataset.yearSelect).value)" style="font-weight:700;padding:10px 14px;">Download complete year-end package (ZIP)</button>';
}
function yearEndDocumentInventoryHtml(inv,referralOnly){
 const esc=v=>escapeHtml(String(v??'')),byId=new Map((inv.reportInputs?.deals||[]).map(d=>[d.id,d]));
 const docLink=path=>/^Transactions\//.test(path)&&!path.split('/').includes('..')?'<a href="../'+esc(path.split('/').map(encodeURIComponent).join('/'))+'">'+esc(path.split('/').at(-1))+'</a>':esc(path);
 const docs=(inv.docs||[]).filter(d=>!referralOnly||hasReferralActivity(byId.get(d.dealId)||{}));
 return '<h2 style="font-size:17px;margin:30px 0 0;">'+(referralOnly?'Referral W-9 and source document index':'Supporting transaction documents')+'</h2><p>Automatically listed from the private retained documents. An attached W-9 does not by itself establish signed status, legal name, taxpayer ID, or actual payment. Open the originals from the accompanying ZIP and reconcile before filing.</p><table><thead><tr><th>Property / closing</th><th>Scope</th><th>W-9 recorded</th><th>W-9 attachments</th><th>Other retained files / archive paths</th></tr></thead><tbody>'+
  (docs.length?docs.map(d=>'<tr><td>'+esc(d.address)+'<br>'+esc(d.closed)+'</td><td>'+esc(d.scope)+'</td><td>'+(d.referralApplicable?(d.referralW9?'Confirmed on ledger':'Not confirmed'):'No referral recorded')+'</td><td>'+(d.files.filter(f=>f.category==='w9').map(f=>docLink(f.archivePath)).join('<br>')||'None')+'</td><td>'+(d.files.filter(f=>f.category!=='w9').map(f=>docLink(f.archivePath)).join('<br>')||'None')+'</td></tr>').join(''):'<tr><td colspan="5">No matching retained documents.</td></tr>')+'</tbody></table>'+
  (referralOnly?'':'<p>Expense receipt files included: '+Number(inv.receiptCount||0)+'. See the accompanying expense ledger and receipt folder.</p>')+((inv.unassignedClosings||inv.unassignedExpenses)?'<p><strong>Review unassigned dates:</strong> '+Number(inv.unassignedClosings||0)+' closing records and '+Number(inv.unassignedExpenses||0)+' expenses lack a valid date. They were not automatically assigned to this year.</p>':'');
}
async function downloadCompleteYearEndPackage(value){
 if(!isOwner()||typeof brokerIdentity!=='undefined'&&brokerIdentity||yearEndDownloadInProgress)return;
 const year=Number(value);if(!Number.isInteger(year)||year<1900||year>new Date().getFullYear()){showToast('Select a valid year.');return;}
 yearEndDownloadInProgress=true;
 const owner=String(currentAgent.id),oldOverflow=document.body.style.overflow,controller=new AbortController();
 const saved={cdData,cdYear,cdTab,exData,exYear,exTab,CLOSED_YEARS,capture:window.__captureReport};
 const overlay=document.createElement('div');overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','Preparing confidential year-end package');overlay.style.cssText='position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;background:#0d2435b0;padding:16px;color:#173d48;';
 overlay.innerHTML='<div style="background:white;border-radius:12px;max-width:420px;width:100%;padding:22px;"><h3>Preparing '+year+' year-end ZIP</h3><p id="bc-package-status" role="status" style="margin:10px 0;line-height:1.5">Checking the private ledger and documents…</p><p style="font-size:12px;">No email is sent. Keep the downloaded W-9s and paperwork confidential.</p><button type="button" class="btn-sm" id="bc-package-cancel">Cancel download</button></div>';
 document.body.style.overflow='hidden';document.body.append(overlay);
 const status=overlay.querySelector('#bc-package-status');const cancel=overlay.querySelector('#bc-package-cancel');cancel.onclick=()=>{controller.abort();cancel.disabled=true;status.textContent='Canceling…';};
 try{
  const m=await fetch('/api/crm/year-end-package/manifest?year='+year,{cache:'no-store',signal:controller.signal}),inv=await m.json();
  if(!m.ok||!inv.ok||inv.year!==year||!inv.version||!inv.reportInputs)throw Error(inv.error||'Could not verify all retained records.');
  status.textContent='Populating financial reports and indexing '+inv.docCount+' transaction files and '+inv.receiptCount+' expense receipts…';
  const r=inv.reportInputs;
  // Reports use the exact authorized snapshot from the archive manifest.
  cdData={deals:r.deals,agents:r.agents,plans:r.plans,planHistory:r.planHistory,subs:[]};cdYear=year;cdTab='all';exData=r.expenses;exYear=year;exTab='all';CLOSED_YEARS=r.closedYears;yearEndArchiveInventory=inv;
  const reports=[];
  for(const kind of ['yearend','1099','commissions','expenses']){
   if(controller.signal.aborted)throw Error('Download canceled.');const doc=await buildTaxDoc(kind,year);if(!doc?.b64)throw Error('Could not populate '+kind+' report. The complete package was not downloaded.');
   reports.push({kind,dataBase64:doc.b64});
  }
  if(controller.signal.aborted)throw Error('Download canceled.');if(!isOwner()||String(currentAgent.id)!==owner)throw Error('Broker session changed.');
  status.textContent='Downloading the complete ZIP. Keep this window open…';
  const res=await fetch('/api/crm/year-end-package',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({year,version:inv.version,reports}),signal:controller.signal});
  if(!res.ok){const err=await res.json().catch(()=>({}));throw Error(err.error||'Could not verify the complete download.');}
  const blob=await res.blob(),expected=Number(res.headers.get('X-Package-Entry-Count'));
  if(blob.size<22||!Number.isInteger(expected)||expected<11)throw Error('The download was incomplete. Try again.');
  const end=new DataView(await blob.slice(-22).arrayBuffer());
  if(end.getUint32(0,true)!==0x06054b50||end.getUint16(10,true)!==expected||end.getUint32(12,true)+end.getUint32(16,true)+22!==blob.size)throw Error('The ZIP file did not pass the completeness check. Nothing was saved.');
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='BamaCoast-year-end-'+year+'.zip';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  showToast('Complete confidential year-end package downloaded.');
 }catch(e){showToast(controller.signal.aborted?'Download canceled.':e.message||'Could not prepare the complete year-end package.');}
 finally{cdData=saved.cdData;cdYear=saved.cdYear;cdTab=saved.cdTab;exData=saved.exData;exYear=saved.exYear;exTab=saved.exTab;CLOSED_YEARS=saved.CLOSED_YEARS;window.__captureReport=saved.capture;yearEndArchiveInventory=null;overlay.remove();document.body.style.overflow=oldOverflow;yearEndDownloadInProgress=false;}
}

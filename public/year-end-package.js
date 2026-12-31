/* Private, broker-only download of retained source documents plus existing reports. */
let yearEndArchiveInventory=null,yearEndDownloadInProgress=false;
function yearEndDownloadControls(id){
 const now=new Date().getFullYear(),years=new Set([now,now-1,now-2,now-3,now-4,now-5,now-6,now-7,cdYear,...(cdData.deals||[]).flatMap(d=>[taxCalendarYear(d.closeDate),referralRecordedYear(d)]),...(exData||[]).map(e=>taxCalendarYear(e.date))]);
 const choices=[...years].filter(y=>Number.isInteger(y)&&y>=1900&&y<=now).sort((a,b)=>b-a);
 const selected=choices.includes(cdYear)?cdYear:now;
 return '<label style="font-size:12px;">Year <select id="'+id+'" class="stage-select">'+choices.map(y=>'<option value="'+y+'" '+(y===selected?'selected':'')+'>'+y+'</option>').join('')+'</select></label><button type="button" class="btn-sm primary" data-year-select="'+id+'" onclick="downloadCompleteYearEndPackage(document.getElementById(this.dataset.yearSelect).value)" style="font-weight:700;padding:10px 14px;">Download year-end PDF</button><button type="button" class="btn-sm" data-year-select="'+id+'" onclick="downloadCompleteYearEndPackage(document.getElementById(this.dataset.yearSelect).value,\'email\')" style="font-weight:700;padding:10px 14px;">Email complete PDF to CPA</button>';
}
function yearEndDocumentInventoryHtml(inv,referralOnly){
 const esc=v=>escapeHtml(String(v??'')),byId=new Map((inv.reportInputs?.deals||[]).map(d=>[d.id,d]));
 const docLink=path=>esc(String(path||'').split('/').at(-1));
 const docs=(inv.docs||[]).filter(d=>!referralOnly||hasReferralActivity(byId.get(d.dealId)||{}));
 return '<h2 style="font-size:17px;margin:30px 0 0;">'+(referralOnly?'Referral W-9 and source document index':'Supporting transaction documents')+'</h2><p>Automatically listed from the private retained documents. An attached W-9 does not by itself establish signed status, legal name, taxpayer ID, or actual payment. Copies of the retained paperwork follow these reports in the combined PDF. The originals remain in the CRM; reconcile before filing.</p><table><thead><tr><th>Property / closing</th><th>Scope</th><th>W-9 recorded</th><th>W-9 attachments</th><th>Other retained files</th></tr></thead><tbody>'+
  (docs.length?docs.map(d=>'<tr><td>'+esc(d.address)+'<br>'+esc(d.closed)+'</td><td>'+esc(d.scope)+'</td><td>'+(d.referralApplicable?(d.referralW9?'Confirmed on ledger':'Not confirmed'):'No referral recorded')+'</td><td>'+(d.files.filter(f=>f.category==='w9').map(f=>docLink(f.archivePath)).join('<br>')||'None')+'</td><td>'+(d.files.filter(f=>f.category!=='w9').map(f=>docLink(f.archivePath)).join('<br>')||'None')+'</td></tr>').join(''):'<tr><td colspan="5">No matching retained documents.</td></tr>')+'</tbody></table>'+
  (referralOnly?'':'<p>Expense receipt files included: '+Number(inv.receiptCount||0)+'. See the expense report and appended receipt pages.</p>')+((inv.unassignedClosings||inv.unassignedExpenses)?'<p><strong>Review unassigned dates:</strong> '+Number(inv.unassignedClosings||0)+' closing records and '+Number(inv.unassignedExpenses||0)+' expenses lack a valid date. They were not automatically assigned to this year.</p>':'');
}
async function downloadCompleteYearEndPackage(value,mode='download'){
 if(!isOwner()||typeof brokerIdentity!=='undefined'&&brokerIdentity||yearEndDownloadInProgress)return;
 const year=Number(value);if(!Number.isInteger(year)||year<1900||year>new Date().getFullYear()){showToast('Select a valid year.');return;}
 if(!['download','email'].includes(mode))return;
 yearEndDownloadInProgress=true;
 let to='';
 if(mode==='email'){
  try{
   const visibleTaxInput=typeof crmSection!=='undefined'&&crmSection==='sec-taxes'?document.getElementById('tx-cpa'):null;
   to=String(visibleTaxInput?.value||await storeGet('settings:cpaEmail')||'').trim();
   if(!to)to=String(prompt('Your CPA email address (one authorized recipient):')||'').trim();
   if(!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)){showToast('Enter one valid CPA email address.');yearEndDownloadInProgress=false;return;}
   if(!confirm('Email the complete confidential '+year+' PDF to '+to+'? It includes retained W-9s and transaction paperwork. Confirm your authorized CPA address; ordinary email attachments are not end-to-end encrypted.')){yearEndDownloadInProgress=false;return;}
  }catch{yearEndDownloadInProgress=false;showToast('Could not confirm the CPA email address.');return;}
 }
 const owner=String(currentAgent.id),oldOverflow=document.body.style.overflow,controller=new AbortController();
 const saved={cdData,cdYear,cdTab,exData,exYear,exTab,CLOSED_YEARS,capture:window.__captureReport};
 const overlay=document.createElement('div');overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','Preparing confidential year-end package');overlay.style.cssText='position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;background:#0d2435b0;padding:16px;color:#173d48;';
 overlay.innerHTML='<div style="background:white;border-radius:12px;max-width:420px;width:100%;padding:22px;"><h3>Preparing '+year+' year-end PDF</h3><p id="bc-package-status" role="status" style="margin:10px 0;line-height:1.5">Checking the private ledger and documents…</p><p style="font-size:12px;">'+(mode==='email'?'Only your confirmed CPA address will receive the complete PDF.':'No email is sent. Keep the downloaded W-9s and paperwork confidential.')+'</p><button type="button" class="btn-sm" id="bc-package-cancel">Cancel</button></div>';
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
  status.textContent=mode==='email'?'Preparing and sending the complete PDF to your confirmed CPA. Keep this window open…':'Downloading the complete PDF. Keep this window open…';
  if(mode==='email')cancel.disabled=true;
  const res=await fetch('/api/crm/year-end-package/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({year,version:inv.version,reports,mode,...(mode==='email'?{to,confirmRecipient:to}:{})}),signal:controller.signal});
  if(!res.ok){const err=await res.json().catch(()=>({}));throw Error(err.error||'Could not verify the complete PDF.');}
  if(mode==='email'){
   const sent=await res.json();if(!sent.ok||sent.status!=='accepted')throw Error('Email acceptance could not be confirmed. Check before retrying.');
   showToast('Complete year-end PDF accepted by the mail service for '+to+'.');return;
  }
  const blob=await res.blob(),pages=Number(res.headers.get('X-Package-Page-Count')),files=Number(res.headers.get('X-Package-File-Count'));
  if(blob.size<12||!Number.isInteger(pages)||pages<5||files!==Number(inv.docCount)+Number(inv.receiptCount))throw Error('The PDF was incomplete. Nothing was saved.');
  const front=await blob.slice(0,5).text(),end=await blob.slice(-1024).text();
  if(front!=='%PDF-'||!end.includes('%%EOF'))throw Error('The PDF did not pass the completeness check. Nothing was saved.');
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='BamaCoast-year-end-'+year+'.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  showToast('Complete confidential year-end PDF downloaded.');
 }catch(e){showToast(controller.signal.aborted?'Download canceled.':mode==='email'&&e instanceof TypeError?'Email acceptance could not be confirmed. Check with your CPA before trying again.':e.message||'Could not prepare the complete year-end PDF.');}
 finally{cdData=saved.cdData;cdYear=saved.cdYear;cdTab=saved.cdTab;exData=saved.exData;exYear=saved.exYear;exTab=saved.exTab;CLOSED_YEARS=saved.CLOSED_YEARS;window.__captureReport=saved.capture;yearEndArchiveInventory=null;overlay.remove();document.body.style.overflow=oldOverflow;yearEndDownloadInProgress=false;}
}

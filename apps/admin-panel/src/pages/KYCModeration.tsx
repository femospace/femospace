import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, Eye, FileText, User, CheckCircle2, XCircle, Loader2, X, AlertTriangle } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { adminAuthService } from '../services/adminAuth.service';

type KycDocument = { _id:string; type:string; status?:string; uploadedAt?:string; originalName?:string; mimeType?:string };
type KycRecord = {
  _id:string; userId?:any; status:string; level?:number; riskScore?:number; createdAt?:string; updatedAt?:string;
  extractedData?:{fullName?:string;country?:string;dob?:string}; rejectionReason?:string; documents:KycDocument[];
};
type Preview = { url:string; mimeType:string; title:string };

const labels:Record<string,string> = {
  DRIVING_LICENSE_FRONT:'Driving license · Front', DRIVING_LICENSE_BACK:'Driving license · Back',
  PASSPORT:'Passport', NIC_FRONT:'NIC · Front', NIC_BACK:'NIC · Back', SELFIE:'Live selfie',
  TAX_FORM:'Tax form', BANK_STATEMENT:'Bank statement', UTILITY_BILL:'Utility bill',
};

export const KYCModeration: React.FC = () => {
  const [items,setItems]=useState<KycRecord[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null);
  const [previewing,setPreviewing]=useState('');
  const [reviewing,setReviewing]=useState('');
  const [filter,setFilter]=useState('ALL');

  const load=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const token=adminAuthService.getToken();
      if(!token)throw new Error('Admin session expired. Please sign in again.');
      const response=await fetch(`${API_BASE_URL}/admin/verifications`,{headers:{Authorization:`Bearer ${token}`}});
      const result=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(result.message||`KYC records unavailable (${response.status})`);
      if(result.source!=='mongodb'||!Array.isArray(result.kyc))throw new Error('MongoDB did not return KYC records.');
      setItems(result.kyc);
    }catch(e){setError(e instanceof Error?e.message:'Unable to load KYC records');}
    finally{setLoading(false);}
  },[]);

  useEffect(()=>{void load();},[load]);
  useEffect(()=>()=>{if(preview?.url)URL.revokeObjectURL(preview.url);},[preview]);

  const openDocument=async(doc:KycDocument)=>{
    setPreviewing(doc._id);setError('');
    try{
      const token=adminAuthService.getToken();
      if(!token)throw new Error('Admin session expired. Please sign in again.');
      const response=await fetch(`${API_BASE_URL}/kyc/admin/document/${encodeURIComponent(doc._id)}`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});
      if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.message||`Document could not be opened (${response.status})`);}
      const blob=await response.blob();
      const url=URL.createObjectURL(blob);
      setPreview({url,mimeType:blob.type||doc.mimeType||'application/octet-stream',title:labels[doc.type]||doc.type});
    }catch(e){setError(e instanceof Error?e.message:'Could not open KYC document');}
    finally{setPreviewing('');}
  };

  const review=async(item:KycRecord,decision:'APPROVED'|'REJECTED')=>{
    const userId=typeof item.userId==='object'&&item.userId?String(item.userId._id||'') : String(item.userId||'');
    if(!userId){setError('This KYC record has no valid user reference.');return;}
    const reason=decision==='REJECTED'?window.prompt('Enter the reason to send to the user:')?.trim(): '';
    if(decision==='REJECTED'&&!reason)return;
    if(decision==='APPROVED'&&!window.confirm('Approve this KYC verification?'))return;
    setReviewing(item._id);setError('');setNotice('');
    try{
      const token=adminAuthService.getToken();
      const response=await fetch(`${API_BASE_URL}/kyc/admin/review/${encodeURIComponent(userId)}`,{
        method:'PUT',headers:{Authorization:`Bearer ${token||''}`,'Content-Type':'application/json'},
        body:JSON.stringify({status:decision,reason}),
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(result.message||`Review failed (${response.status})`);
      setNotice(decision==='APPROVED'?'KYC approved. The user has been notified.':'KYC rejected. The user has been notified.');
      await load();
    }catch(e){setError(e instanceof Error?e.message:'Unable to submit KYC decision');}
    finally{setReviewing('');}
  };

  const visible=items.filter(item=>filter==='ALL'||item.status===filter);
  const closePreview=()=>{if(preview?.url)URL.revokeObjectURL(preview.url);setPreview(null);};
  const nameOf=(item:KycRecord)=>{
    const u=item.userId&&typeof item.userId==='object'?item.userId:{};
    return item.extractedData?.fullName||[u.profile?.firstName,u.profile?.lastName].filter(Boolean).join(' ')||u.username||u.email||'FemoSpace member';
  };

  return <div className="space-y-6 animate-fade-in pb-16">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-2xl font-black text-white">KYC document review</h2><p className="mt-1 text-sm text-slate-400">Live identity submissions retrieved from MongoDB. Files are encrypted at rest and decrypted only for authorized review.</p></div>
      <button onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-50"><RefreshCw size={16} className={loading?'animate-spin':''}/>Refresh</button>
    </div>
    {notice&&<p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">{notice}</p>}
    {error&&<p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">{error}</p>}
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[['Total records',items.length],['Pending',items.filter(x=>['PENDING','DOCUMENTS_SUBMITTED','IN_REVIEW','ADDITIONAL_DOCUMENTS_REQUESTED'].includes(x.status)).length],['Approved',items.filter(x=>x.status==='APPROVED').length],['Needs attention',items.filter(x=>['REJECTED','REQUIRES_RESUBMISSION'].includes(x.status)).length]].map(([label,value])=><div key={String(label)} className="rounded-2xl border border-slate-700/60 bg-slate-900 p-5"><p className="text-xs font-bold uppercase tracking-wide text-slate-400">{label}</p><p className="mt-2 text-3xl font-black text-white">{value}</p></div>)}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-sm text-slate-300"><ShieldCheck size={17} className="text-blue-400"/>MongoDB KYC collection</div>
      <select value={filter} onChange={e=>setFilter(e.target.value)} className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-white"><option value="ALL">All statuses</option><option value="PENDING">Pending</option><option value="DOCUMENTS_SUBMITTED">Documents submitted</option><option value="IN_REVIEW">In review</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option><option value="REQUIRES_RESUBMISSION">Resubmission required</option></select>
    </div>
    {loading?<div className="rounded-2xl bg-slate-900 p-8 text-center text-slate-300"><Loader2 className="mx-auto mb-2 animate-spin"/>Loading real KYC records…</div>:visible.length===0?<div className="rounded-2xl border border-slate-700 bg-slate-900 p-10 text-center text-slate-400"><FileText className="mx-auto mb-3" size={30}/>{items.length?'No records match this status.':'No KYC records have been submitted yet.'}</div>:<div className="space-y-4">
      {visible.map(item=>{
        const user=item.userId&&typeof item.userId==='object'?item.userId:{};
        const docs=item.documents||[];
        const hasSelfie=docs.some(d=>d.type==='SELFIE');
        const hasPassport=docs.some(d=>d.type==='PASSPORT');
        const hasDriver=docs.some(d=>d.type==='DRIVING_LICENSE_FRONT')&&docs.some(d=>d.type==='DRIVING_LICENSE_BACK');
        const hasNic=docs.some(d=>d.type==='NIC_FRONT')&&docs.some(d=>d.type==='NIC_BACK');
        const complete=(hasPassport||hasDriver||hasNic)&&hasSelfie;
        return <article key={item._id} className="overflow-hidden rounded-2xl border border-slate-700/70 bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-700/60 p-5">
            <div className="flex min-w-0 items-start gap-3"><div className="rounded-xl bg-blue-500/10 p-3 text-blue-300"><User size={20}/></div><div><h3 className="font-bold text-white">{nameOf(item)}</h3><p className="mt-1 text-xs text-slate-400">{user.email||'Email unavailable'} · @{user.username||'unknown'}</p><p className="mt-1 text-xs text-slate-500">Country: {item.extractedData?.country||'—'} · Level: {item.level??'—'} · Risk score: {item.riskScore??0}</p></div></div>
            <span className="rounded-full bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-200">{item.status}</span>
          </div>
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold text-slate-200">Submitted documents ({docs.length})</p><span className={complete?'text-xs font-bold text-emerald-300':'text-xs font-bold text-amber-300'}>{complete?'Identity + selfie present':'Required identity/selfie incomplete'}</span></div>
            {docs.length===0?<p className="rounded-xl bg-slate-800 p-4 text-sm text-slate-400">No file records attached to this profile.</p>:<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {docs.map(doc=><div key={doc._id} className="rounded-xl border border-slate-700 bg-slate-800/70 p-4"><div className="flex items-start justify-between gap-2"><div><p className="text-sm font-bold text-white">{labels[doc.type]||doc.type}</p><p className="mt-1 text-[11px] text-slate-400">{doc.status||'PENDING'} · {doc.uploadedAt?new Date(doc.uploadedAt).toLocaleString():'date unavailable'}</p><p className="mt-1 truncate text-[11px] text-slate-500">{doc.originalName||'Securely stored in MongoDB'}</p></div><FileText size={18} className="shrink-0 text-blue-300"/></div><button onClick={()=>void openDocument(doc)} disabled={!!previewing} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{previewing===doc._id?<Loader2 size={14} className="animate-spin"/>:<Eye size={14}/>}View securely</button></div>)}
            </div>}
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-700 pt-4">
              <button onClick={()=>void review(item,'REJECTED')} disabled={!!reviewing||!docs.length} className="inline-flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-bold text-rose-200 disabled:opacity-40"><XCircle size={15}/>Request resubmission / Reject</button>
              <button onClick={()=>void review(item,'APPROVED')} disabled={!!reviewing||!complete||item.status==='APPROVED'} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-40">{reviewing===item._id?<Loader2 size={15} className="animate-spin"/>:<CheckCircle2 size={15}/>}Approve KYC</button>
            </div>
          </div>
        </article>;
      })}
    </div>}
    <p className="text-xs leading-relaxed text-slate-500"><AlertTriangle size={13} className="mr-1 inline"/>KYC image contents are stored encrypted in MongoDB using AES-256-GCM. Only authenticated administrators with KYC access can view decrypted files. Approval is recorded in the KYC profile and an in-app notification is sent to the member.</p>
    {preview&&<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-3 sm:p-6" onClick={closePreview}><div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-950" onClick={e=>e.stopPropagation()}><div className="flex items-center justify-between border-b border-slate-800 p-4"><h3 className="font-bold text-white">{preview.title}</h3><button onClick={closePreview} className="rounded-lg p-2 text-slate-300 hover:bg-white/10"><X size={20}/></button></div><div className="min-h-0 flex-1 overflow-auto p-3">{preview.mimeType==='application/pdf'?<iframe title={preview.title} src={preview.url} className="h-[78vh] w-full rounded-lg bg-white"/>:preview.mimeType.startsWith('image/')?<img src={preview.url} alt={preview.title} className="mx-auto max-h-[78vh] max-w-full rounded-lg object-contain"/>:<p className="p-8 text-center text-slate-300">This file type cannot be previewed in the browser.</p>}</div></div></div>}
  </div>;
};

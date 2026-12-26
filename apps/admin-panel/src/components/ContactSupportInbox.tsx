import React, { useCallback, useEffect, useState } from 'react';
import { Inbox, RefreshCw, Send, CheckCircle2, Clock3 } from 'lucide-react';

type SupportRequest = {
  _id: string; referenceId: string; name: string; email: string; femoId?: string; femoMail?: string;
  category: string; subcategory: string; message: string; status: string; assignedAdminName?: string;
  createdAt: string; replies?: Array<{ senderName: string; message: string; createdAt: string }>;
};

const API_BASE = String(import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || 'https://femospace.onrender.com').replace(/\/$/, '');

export const ContactSupportInbox: React.FC = () => {
  const [items, setItems] = useState<SupportRequest[]>([]);
  const [selected, setSelected] = useState<SupportRequest | null>(null);
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const token = localStorage.getItem('femo_access_token') || localStorage.getItem('token') || localStorage.getItem('admin_token') || '';

  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const response = await fetch(API_BASE + path, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(init.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || 'Support inbox request failed');
    return data;
  }, [token]);

  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try { const query = status === 'all' ? '' : '?status=' + encodeURIComponent(status); setItems(await request('/contact-support/admin/requests' + query)); }
    catch (e: any) { setError(e.message || 'Unable to load support requests'); }
    finally { setLoading(false); }
  }, [request, status]);

  useEffect(() => { void refresh(); }, [refresh]);

  const open = async (item: SupportRequest) => {
    try { setSelected(await request('/contact-support/admin/requests/' + item._id)); }
    catch (e: any) { setError(e.message); }
  };

  const accept = async () => {
    if (!selected) return;
    try { const updated = await request('/contact-support/admin/requests/' + selected._id + '/accept', { method: 'POST' }); setSelected(updated); await refresh(); }
    catch (e: any) { setError(e.message); }
  };

  const sendReply = async (event: React.FormEvent) => {
    event.preventDefault(); if (!selected || !reply.trim()) return;
    try { const result = await request('/contact-support/admin/requests/' + selected._id + '/replies', { method: 'POST', body: JSON.stringify({ message: reply.trim() }) }); setSelected(result.request); setReply(''); await refresh(); }
    catch (e: any) { setError(e.message); }
  };

  const updateStatus = async (next: string) => {
    if (!selected) return;
    try { const updated = await request('/contact-support/admin/requests/' + selected._id + '/status', { method: 'PUT', body: JSON.stringify({ status: next }) }); setSelected(updated); await refresh(); }
    catch (e: any) { setError(e.message); }
  };

  return <section className="glass-card overflow-hidden">
    <div className="p-6 border-b border-white/10 flex flex-wrap gap-3 items-center justify-between">
      <div className="flex items-center gap-3"><Inbox className="text-blue-400" size={22}/><div><h3 className="text-lg font-black text-white">Contact Us Support Inbox</h3><p className="text-xs text-slate-400">Requests submitted before or after login</p></div></div>
      <div className="flex gap-2"><select value={status} onChange={e=>setStatus(e.target.value)} className="bg-slate-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"><option value="all">All requests</option><option value="new">New</option><option value="accepted">Accepted</option><option value="in_progress">In progress</option><option value="answered">Answered</option><option value="resolved">Resolved</option></select><button onClick={()=>void refresh()} className="p-2 rounded-lg bg-blue-600 text-white" aria-label="Refresh"><RefreshCw size={17} className={loading?'animate-spin':''}/></button></div>
    </div>
    {error && <p role="alert" className="m-4 rounded-lg bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
    <div className="grid grid-cols-1 xl:grid-cols-5 min-h-[420px]">
      <div className="xl:col-span-2 divide-y divide-white/5 max-h-[650px] overflow-y-auto">
        {items.map(item=><button key={item._id} onClick={()=>void open(item)} className={'w-full text-left p-4 hover:bg-white/5 '+(selected?._id===item._id?'bg-blue-500/10':'')}>
          <div className="flex justify-between gap-2"><b className="text-sm text-white">{item.name}</b><span className="text-[10px] uppercase text-blue-300">{item.status}</span></div>
          <p className="text-xs text-slate-400 mt-1">{item.referenceId} · {item.category}</p><p className="text-xs text-slate-300 mt-2 line-clamp-2">{item.message}</p><p className="text-[10px] text-slate-500 mt-2">{new Date(item.createdAt).toLocaleString()}</p>
        </button>)}
        {!loading && items.length===0 && <p className="p-6 text-sm text-slate-400">No support requests found.</p>}
      </div>
      <div className="xl:col-span-3 p-5 border-t xl:border-t-0 xl:border-l border-white/10">
        {!selected ? <div className="h-full flex flex-col items-center justify-center text-slate-500"><Inbox size={34}/><p className="mt-3 text-sm">Select a support request to view details</p></div> : <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><h4 className="text-lg font-bold text-white">{selected.referenceId}</h4><p className="text-xs text-slate-400">{selected.name} · {selected.email}</p></div><span className="text-xs rounded-full bg-blue-500/10 text-blue-300 px-3 py-1">{selected.status}</span></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-300 bg-white/5 rounded-xl p-3"><p><b>Femo ID:</b> {selected.femoId || 'Not provided'}</p><p><b>Femo Mail:</b> {selected.femoMail || 'Not provided'}</p><p><b>Category:</b> {selected.category}</p><p><b>Subcategory:</b> {selected.subcategory}</p><p><b>Assigned:</b> {selected.assignedAdminName || 'Not assigned'}</p></div>
          <div className="rounded-xl bg-slate-950/60 p-4"><p className="text-xs text-slate-400 mb-2">Customer message</p><p className="text-sm text-white whitespace-pre-wrap break-words">{selected.message}</p></div>
          <div className="space-y-2 max-h-52 overflow-y-auto">{(selected.replies||[]).map((item,i)=><div key={i} className="rounded-lg bg-white/5 p-3"><p className="text-xs text-blue-300">{item.senderName} · {new Date(item.createdAt).toLocaleString()}</p><p className="text-sm text-white whitespace-pre-wrap mt-1">{item.message}</p></div>)}</div>
          <div className="flex flex-wrap gap-2"><button onClick={()=>void accept()} className="px-3 py-2 rounded-lg bg-blue-600 text-white text-xs font-bold"><CheckCircle2 size={14} className="inline mr-1"/>Accept request</button><button onClick={()=>void updateStatus('in_progress')} className="px-3 py-2 rounded-lg bg-white/10 text-white text-xs"><Clock3 size={14} className="inline mr-1"/>In progress</button><button onClick={()=>void updateStatus('resolved')} className="px-3 py-2 rounded-lg bg-emerald-600/20 text-emerald-300 text-xs">Resolve</button></div>
          <form onSubmit={sendReply} className="space-y-2"><textarea value={reply} onChange={e=>setReply(e.target.value)} rows={4} maxLength={12000} placeholder="Write an email reply to the customer..." className="w-full rounded-xl bg-slate-950/60 border border-white/10 p-3 text-sm text-white"/><button disabled={!reply.trim()} className="px-4 py-3 rounded-lg bg-blue-600 disabled:opacity-50 text-white text-sm font-bold"><Send size={15} className="inline mr-2"/>Submit & email reply</button></form>
        </div>}
      </div>
    </div>
  </section>;
};

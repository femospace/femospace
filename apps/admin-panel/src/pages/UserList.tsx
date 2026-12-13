import React, { useCallback, useEffect, useState } from 'react';
import { Search, Edit3, RefreshCw, X, Save, ChevronLeft, ChevronRight } from 'lucide-react';
import { API_BASE_URL } from '../config';
import { adminAuthService } from '../services/adminAuth.service';
import { COUNTRIES } from '../data/countries';

type UserRow = any;
const ROLES = ['user', 'creator', 'vip', 'moderator'];
const inputClass = 'w-full rounded-xl border border-slate-700 bg-slate-900/70 px-3 py-2.5 text-sm text-white outline-none focus:border-blue-500';
const labelClass = 'mb-1.5 block text-xs font-bold text-slate-400';
const empty = (v: any) => v == null ? '' : String(v);

export const UserList: React.FC = () => {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const request = async (path: string, init: RequestInit = {}) => {
    const token = adminAuthService.getToken();
    if (!token) throw new Error('Admin session expired. Please sign in again.');
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || body.error || 'Request failed');
    return body;
  };

  const loadUsers = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (search.trim()) params.set('q', search.trim());
      const result = await request(`/admin/users?${params.toString()}`);
      if (result.source !== 'mongodb' || !Array.isArray(result.items)) throw new Error('Live MongoDB user data was not returned.');
      setUsers(result.items); setTotal(Number(result.total || 0));
    } catch (e: any) { setError(e.message || 'Could not load users'); setUsers([]); setTotal(0); }
    finally { setLoading(false); }
  }, [page, search]);

  useEffect(() => { const timer = window.setTimeout(() => { void loadUsers(); }, 250); return () => window.clearTimeout(timer); }, [loadUsers]);

  const openEditor = (u: UserRow) => {
    setEditing(u);
    setForm({
      username: u.username || '',
      roles: Array.isArray(u.roles) ? u.roles : ['user'],
      vipExpiresAt: u.vipExpiresAt ? new Date(u.vipExpiresAt).toISOString().slice(0, 10) : '',
      firstName: u.profile?.firstName || '', lastName: u.profile?.lastName || '',
      city: u.profile?.city || '', country: u.profile?.country || '',
      birthday: u.profile?.birthday ? new Date(u.profile.birthday).toISOString().slice(0, 10) : '',
      gender: u.profile?.gender || '', avatarUrl: u.profile?.avatarUrl || '',
      coverImage: u.profile?.coverImage || '', skills: Array.isArray(u.profile?.skills) ? u.profile.skills.join(', ') : '',
      socials: JSON.stringify(u.profile?.socials || {}, null, 2),
      fieldVisibility: JSON.stringify(u.profile?.fieldVisibility || {}, null, 2),
      bio: u.profile?.bio || '', countryCode: u.phone?.countryCode || '+94',
      phoneNumber: u.phone?.number || '', isEmailVerified: !!u.isEmailVerified,
      isPhoneVerified: !!u.isPhoneVerified, isVip: !!u.isVip,
      isCreatorCertified: !!u.isCreatorCertified, isOnboardingCompleted: !!u.isOnboardingCompleted,
      termsAccepted: !!u.termsAccepted, privacyAccepted: !!u.privacyAccepted,
      languageCode: u.preferences?.languageCode || 'en', theme: u.preferences?.theme || 'auto',
    });
    setNotice('');
  };

  const set = (key: string, value: any) => setForm((prev: any) => ({ ...prev, [key]: value }));
  const toggleRole = (role: string) => set('roles', form.roles.includes(role) ? form.roles.filter((r: string) => r !== role) : [...form.roles, role]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!editing) return;
    setSaving(true); setNotice('');
    try {
      let socials: any, fieldVisibility: any;
      try { socials = JSON.parse(form.socials || '{}'); } catch { throw new Error('Social links must be valid JSON.'); }
      try { fieldVisibility = JSON.parse(form.fieldVisibility || '{}'); } catch { throw new Error('Profile visibility must be valid JSON.'); }
      if (!socials || Array.isArray(socials) || typeof socials !== 'object') throw new Error('Social links must be a JSON object.');
      if (!fieldVisibility || Array.isArray(fieldVisibility) || typeof fieldVisibility !== 'object') throw new Error('Profile visibility must be a JSON object.');
      const payload = {
        username: form.username, roles: form.roles,
        vipExpiresAt: form.vipExpiresAt || null, isVip: form.isVip,
        isEmailVerified: form.isEmailVerified, isPhoneVerified: form.isPhoneVerified,
        isCreatorCertified: form.isCreatorCertified, isOnboardingCompleted: form.isOnboardingCompleted,
        termsAccepted: form.termsAccepted, privacyAccepted: form.privacyAccepted,
        profile: {
          firstName: form.firstName, lastName: form.lastName, city: form.city, country: form.country,
          birthday: form.birthday || null, gender: form.gender, avatarUrl: form.avatarUrl,
          coverImage: form.coverImage, skills: form.skills.split(',').map((v: string) => v.trim()).filter(Boolean),
          socials, fieldVisibility, bio: form.bio,
        },
        phone: { countryCode: form.countryCode, number: form.phoneNumber },
        preferences: { languageCode: form.languageCode, theme: form.theme },
      };
      const result = await request(`/admin/users/${editing._id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      if (result.source !== 'mongodb' || !result.success) throw new Error('MongoDB did not confirm the update.');
      setEditing(null); setNotice('User profile updated in MongoDB. Field-change notifications have been requested.'); await loadUsers();
    } catch (e: any) { setNotice(e.message || 'Could not save user'); }
    finally { setSaving(false); }
  };

  const totalPages = Math.max(1, Math.ceil(total / 25));
  return <div className="space-y-6 animate-fade-in">
    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
      <div><h1 className="text-2xl font-black text-white">User Management</h1><p className="mt-1 text-sm text-slate-400">Live user records from MongoDB</p></div>
      <div className="relative w-full md:w-[26rem]"><Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" size={18}/><input className={inputClass + ' pl-10'} placeholder="Search Femo ID, username, Femo Mail, name, phone..." value={search} onChange={e => { setPage(1); setSearch(e.target.value); }}/></div>
    </div>
    {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">{error}</div>}
    {notice && <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-300">{notice}</div>}
    <div className="overflow-hidden rounded-2xl border border-slate-700/50 bg-slate-900/40">
      <div className="flex items-center justify-between border-b border-slate-700/50 p-4 text-sm text-slate-400"><span>{loading ? 'Loading live records…' : `${total} users found`}</span><button onClick={() => void loadUsers()} className="flex items-center gap-2 rounded-lg bg-slate-800 px-3 py-2 text-white"><RefreshCw size={15}/> Refresh</button></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-slate-950/70 text-xs uppercase tracking-wider text-slate-500"><tr><th className="p-4">User</th><th className="p-4">Femo ID / Mail</th><th className="p-4">Phone</th><th className="p-4">Roles</th><th className="p-4">Status</th><th className="p-4 text-right">Action</th></tr></thead>
        <tbody className="divide-y divide-slate-800">{users.map(u => <tr key={u._id} className="hover:bg-white/[.025]">
          <td className="p-4"><div className="flex items-center gap-3">{u.profile?.avatarUrl ? <img src={u.profile.avatarUrl} className="h-10 w-10 rounded-xl object-cover" /> : <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 text-white">{(u.username || '?')[0]?.toUpperCase()}</div>}<div><div className="font-bold text-white">{u.profile?.firstName || ''} {u.profile?.lastName || ''}</div><div className="text-xs text-slate-400">@{u.username} · {u.email}</div></div></div></td>
          <td className="p-4 text-slate-300"><div>{u.femoId || '—'}</div><div className="text-xs text-slate-500">{u.femoMail || '—'}</div></td>
          <td className="p-4 text-slate-300">{u.phone?.countryCode || ''} {u.phone?.number || '—'}</td>
          <td className="p-4 text-slate-300">{(u.roles || []).join(', ') || 'user'}</td>
          <td className="p-4"><span className={`rounded-full px-2.5 py-1 text-xs ${u.status === 'banned' || u.status === 'suspended' ? 'bg-red-500/10 text-red-300' : 'bg-emerald-500/10 text-emerald-300'}`}>{u.status || 'active'}</span></td>
          <td className="p-4 text-right"><button onClick={() => openEditor(u)} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-3 py-2 font-bold text-white hover:bg-blue-500"><Edit3 size={15}/> Edit profile</button></td>
        </tr>)}</tbody>
      </table></div>
      {!loading && users.length === 0 && !error && <div className="p-12 text-center text-slate-500">No users found.</div>}
      <div className="flex items-center justify-between border-t border-slate-700/50 p-4 text-xs text-slate-400"><span>Page {page} of {totalPages}</span><div className="flex gap-2"><button disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="rounded-lg bg-slate-800 p-2 disabled:opacity-30"><ChevronLeft size={17}/></button><button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="rounded-lg bg-slate-800 p-2 disabled:opacity-30"><ChevronRight size={17}/></button></div></div>
    </div>
    {editing && <div className="fixed inset-0 z-[100] overflow-y-auto bg-black/80 p-3 backdrop-blur-sm md:p-8"><form onSubmit={save} className="mx-auto my-4 max-w-5xl rounded-2xl border border-slate-700 bg-slate-950 p-5 shadow-2xl md:p-8">
      <div className="mb-6 flex items-center justify-between"><div><h2 className="text-xl font-black text-white">Edit user profile</h2><p className="text-xs text-slate-400">Changes save directly to MongoDB and generate in-app field notifications.</p></div><button type="button" onClick={() => setEditing(null)} className="rounded-lg bg-slate-800 p-2 text-white"><X/></button></div>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {([['Username','username'],['First name','firstName'],['Last name','lastName'],['City','city'],['Avatar image URL','avatarUrl'],['Cover image URL','coverImage'],['Birthday','birthday'],['Bio','bio'],['VIP expiry date','vipExpiresAt'],['Phone number','phoneNumber'],['Language code','languageCode']] as string[][]).map(([title,key])=><label key={key}><span className={labelClass}>{title}</span><input className={inputClass} type={key==='birthday'||key==='vipExpiresAt'?'date':'text'} value={empty(form[key])} onChange={e=>set(key,e.target.value)}/></label>)}
        <label><span className={labelClass}>Country</span><select className={inputClass} value={form.country} onChange={e=>set('country',e.target.value)}><option value="">Select country</option>{COUNTRIES.map(c=><option key={c.code} value={c.name}>{c.flag} {c.name}</option>)}</select></label>
        <label><span className={labelClass}>Gender</span><select className={inputClass} value={form.gender} onChange={e=>set('gender',e.target.value)}><option value="">Not set</option>{['Male','Female','Non-binary','Other','Prefer not to say'].map(v=><option key={v}>{v}</option>)}</select></label>
        <label><span className={labelClass}>Phone country code</span><select className={inputClass} value={form.countryCode} onChange={e=>set('countryCode',e.target.value)}>{COUNTRIES.map(c=><option key={c.code} value={c.dialCode}>{c.flag} {c.name} ({c.dialCode})</option>)}</select></label>
        <label><span className={labelClass}>Skills (comma separated)</span><input className={inputClass} value={form.skills} onChange={e=>set('skills',e.target.value)}/></label>
        <label><span className={labelClass}>Theme</span><select className={inputClass} value={form.theme} onChange={e=>set('theme',e.target.value)}>{['light','dark','auto'].map(v=><option key={v}>{v}</option>)}</select></label>
      </div>
      <div className="mt-5"><span className={labelClass}>Roles (select multiple)</span><div className="flex flex-wrap gap-2">{ROLES.map(role=><button type="button" key={role} onClick={()=>toggleRole(role)} className={`rounded-lg border px-3 py-2 text-xs font-bold ${form.roles?.includes(role)?'border-blue-400 bg-blue-500/20 text-blue-200':'border-slate-700 bg-slate-900 text-slate-400'}`}>{role}</button>)}</div></div>
      <div className="mt-5 grid gap-4 md:grid-cols-2"><label><span className={labelClass}>Social links (JSON object)</span><textarea rows={5} className={inputClass} value={form.socials} onChange={e=>set('socials',e.target.value)}/></label><label><span className={labelClass}>Profile field visibility (JSON object)</span><textarea rows={5} className={inputClass} value={form.fieldVisibility} onChange={e=>set('fieldVisibility',e.target.value)}/></label></div>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{([['VIP enabled','isVip'],['Email verified','isEmailVerified'],['Phone verified','isPhoneVerified'],['Creator certified','isCreatorCertified'],['Onboarding completed','isOnboardingCompleted'],['Terms accepted','termsAccepted'],['Privacy accepted','privacyAccepted']] as string[][]).map(([title,key])=><label key={key} className="flex items-center gap-3 rounded-xl border border-slate-800 p-3 text-sm text-slate-300"><input type="checkbox" checked={!!form[key]} onChange={e=>set(key,e.target.checked)}/>{title}</label>)}</div>
      <div className="mt-7 flex flex-col-reverse justify-end gap-3 sm:flex-row"><button type="button" onClick={()=>setEditing(null)} className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-bold text-slate-300">Cancel</button><button disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-6 py-3 text-sm font-black text-white disabled:opacity-50"><Save size={16}/>{saving?'Saving…':'Save changes'}</button></div>
    </form></div>}
  </div>;
};

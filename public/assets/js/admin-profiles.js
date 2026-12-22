(async () => {
  const root = document.getElementById('adminProfilesContent');
  if (!root) return;
  try {
    const response = await fetch('/api/admin/profiles', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error((await response.json()).error || 'Profiles unavailable');
    const data = await response.json();
    root.innerHTML = data.profiles.map(p => `<article><strong>${p.full_name}</strong> <span>@${p.username || ''}</span><br><label>Approval <select data-profile-approval="${p.id}"><option ${p.profile_approval_status==='PENDING'?'selected':''}>PENDING</option><option ${p.profile_approval_status==='APPROVED'?'selected':''}>APPROVED</option><option ${p.profile_approval_status==='REJECTED'?'selected':''}>REJECTED</option></select></label> <label>Visibility <select data-profile-visibility="${p.id}"><option ${p.profile_visibility==='PRIVATE'?'selected':''}>PRIVATE</option><option ${p.profile_visibility==='MEMBERS'?'selected':''}>MEMBERS</option><option ${p.profile_visibility==='PUBLIC'?'selected':''}>PUBLIC</option></select></label></article>`).join('');
  } catch (error) {
    root.textContent = error.message;
  }
})();

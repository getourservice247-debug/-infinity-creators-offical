(async function(){
  const status=document.getElementById('profileStatus');
  async function api(url,options={}){const response=await fetch(url,options);const body=await response.json();if(!response.ok)throw new Error(body.error||'Request failed');return body;}
  try{
    const profile=await api('/api/profile');
    for(const name of ['fullName','username','phone','country','city','biography']){
      const key=name==='fullName'?'full_name':name==='profileVisibility'?'profile_visibility':name;
      const value=profile[key]??profile[name]??'';
      if(document.querySelector(`[name="${name}"]`))document.querySelector(`[name="${name}"]`).value=value;
    }
    document.querySelector('[name="profileVisibility"]').value=profile.profile_visibility||'PRIVATE';
    const csrf=await api('/api/auth/csrf');
    document.getElementById('profileForm').addEventListener('submit',async event=>{
      event.preventDefault();
      try{
        await api('/api/profile',{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken},body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))});
        status.textContent='Profile updated.';
      }catch(error){status.textContent=error.message;}
    });
  }catch(error){status.textContent=error.message;}
})();

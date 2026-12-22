document.getElementById('unifiedLogin').addEventListener('submit',async event=>{
  event.preventDefault();
  const status=document.getElementById('loginStatus');
  try{
    const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))});
    const body=await response.json();
    if(!response.ok)throw new Error(body.error||'Login failed');
    location.href=body.redirect||'/dashboard';
  }catch(error){status.textContent=error.message;}
});

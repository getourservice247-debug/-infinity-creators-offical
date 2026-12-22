(function(){
  const form=document.getElementById('verifyForm');
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const identifier=document.getElementById('identifier').value.trim();
    const status=document.getElementById('verifyStatus');
    const result=document.getElementById('verifyResult');
    status.textContent='Checking official records…';
    try{
      const response=await fetch('/api/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier})});
      const body=await response.json();
      status.textContent=body.status||'No result';
      result.textContent=body.message||'';
    }catch(error){
      status.textContent='The verification service is unavailable.';
      result.textContent='Start the Node server and try again.';
    }
  });
})();

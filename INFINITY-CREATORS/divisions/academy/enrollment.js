(async function(){
  const slug=new URLSearchParams(location.search).get('course');
  const status=document.getElementById('enrollmentStatus');
  const form=document.getElementById('academyEnrollmentForm');
  const actions=document.getElementById('enrollmentActions');
  if(!slug){status.textContent='Choose a course before enrolling.';return;}
  try{
    const courseResponse=await fetch('/api/academy/courses/'+encodeURIComponent(slug));
    const courseBody=await courseResponse.json();
    if(!courseResponse.ok)throw new Error(courseBody.error||'Course unavailable');
    status.textContent=courseBody.course.access_type==='FREE'
      ?'This course is free. Sign in to your account to enroll.'
      :'This course requires separate approval or payment configuration.';
    if(courseBody.course.access_type==='FREE')form.hidden=false;
    await showExistingEnrollment().catch(error=>{status.textContent=error.message;});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      status.textContent='Checking account and enrolling…';
      try{
        const me=await fetch('/api/recipient/me');
        if(me.status===401){status.textContent='Sign in to your recipient account before enrolling.';return;}
        const csrfResponse=await fetch('/api/auth/csrf');
        const csrf=await csrfResponse.json();
        if(!csrfResponse.ok)throw new Error(csrf.error||'Unable to verify enrollment request');
        const response=await fetch('/api/recipient/academy/enroll',{
          method:'POST',
          headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken},
          body:JSON.stringify({courseSlug:slug})
        });
        const body=await response.json();
        if(!response.ok)throw new Error(body.error||'Enrollment failed');
        status.textContent=body.alreadyEnrolled
          ?'You are already enrolled. Your existing course progress has been kept.'
          :'Enrollment successful. Your course is now active.';
        form.hidden=true;
        showLearningLink();
      }catch(error){status.textContent=error.message;}
    });
  }catch(error){status.textContent=error.message;}

  async function showExistingEnrollment(){
    const me=await fetch('/api/recipient/me');
    if(me.status===401)return;
    if(!me.ok)throw new Error('Unable to verify your account status');
    const response=await fetch('/api/recipient/academy');
    if(!response.ok)throw new Error('Unable to verify existing course enrollment');
    const body=await response.json();
    const enrollment=body.enrollments?.find(item=>item.slug===slug&&['ACTIVE','COMPLETED'].includes(item.status));
    if(!enrollment)return;
    status.textContent=enrollment.status==='COMPLETED'
      ?'You have completed this course. Your existing record and progress are preserved.'
      :'You are already enrolled. Continue from your saved learning progress.';
    form.hidden=true;
    showLearningLink();
  }

  function showLearningLink(){
    actions.innerHTML='<a class="ic-button primary" href="/INFINITY-CREATORS/divisions/academy/student-dashboard.html">Open student dashboard</a>';
  }
})();

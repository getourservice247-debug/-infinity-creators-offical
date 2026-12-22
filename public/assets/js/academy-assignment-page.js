(async function(){
  const id = decodeURIComponent(location.pathname.split('/').pop());
  let csrfToken='';
  const status = document.getElementById('assignmentStatusMessage');
  function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));}
  async function jsonFetch(url,options={}){const response=await fetch(url,options);const body=await response.json();if(!response.ok)throw new Error(body.error||'Unable to complete request');return body;}
  try{
    const csrf=await jsonFetch('/api/auth/csrf');csrfToken=csrf.csrfToken;
    const data=await jsonFetch(`/api/recipient/academy/assignments/${encodeURIComponent(id)}`);
    document.getElementById('assignmentTitle').textContent=data.assignment.title;
    document.getElementById('assignmentCourse').textContent=data.assignment.course_title+(data.assignment.instructor_name?' · '+data.assignment.instructor_name:'');
    document.getElementById('assignmentDeadline').textContent=data.deadline?'Deadline: '+new Date(data.deadline).toLocaleString():'No deadline';
    document.getElementById('assignmentStatus').textContent=`Maximum: ${data.assignment.max_score} · Passing: ${data.assignment.passing_marks}`;
    document.getElementById('assignmentDetails').innerHTML=`<p>${escapeHtml(data.assignment.description||data.assignment.instructions)}</p><h2>Instructions</h2><p>${escapeHtml(data.assignment.instructions).replace(/\n/g,'<br>')}</p>`;
    const submissionHistory=data.submissions.map(submission=>`
      <article class="admin-panel"><h3>Version ${submission.attempt_number}</h3>
      <p>Status: ${escapeHtml(submission.status)} · Submitted: ${escapeHtml(submission.submitted_at)}</p>
      ${submission.response_text?`<p>${escapeHtml(submission.response_text)}</p>`:''}
      ${submission.files?.length?`<p><strong>Attachments:</strong> ${submission.files.map(file=>`<a href="${escapeHtml(file.downloadUrl)}" target="_blank" rel="noopener">${escapeHtml(file.original_filename)}</a>`).join(', ')}</p>`:''}
      ${submission.grading_status==='PUBLISHED'?`<p><strong>Grade:</strong> ${submission.obtained_marks}/${submission.maximum_marks} (${submission.percentage.toFixed(1)}%) · ${escapeHtml(submission.letter_grade)} · ${escapeHtml(submission.pass_status)}</p><p><strong>Feedback:</strong> ${escapeHtml(submission.feedback||'-')}</p>`:''}
      </article>`).join('');
    document.getElementById('submissionHistory').innerHTML=data.submissions.length?`<h2>Submission History</h2>${submissionHistory}`:'<h2>Submission History</h2><p>No submissions yet.</p>';
  }catch(error){status.textContent=error.message;}
  document.getElementById('assignmentForm').addEventListener('submit',async event=>{
    event.preventDefault();
    try{
      const form=new FormData(event.currentTarget);
      form.set('submitFinal','true');
      await jsonFetch(`/api/recipient/academy/assignments/${encodeURIComponent(id)}/submissions`,{method:'POST',headers:{'X-CSRF-Token':csrfToken},body:form});
      status.textContent='Submission successful.';
      location.reload();
    }catch(error){status.textContent=error.message;}
  });
})();

(async function () {
  const grid=document.getElementById('courseGrid');
  const status=document.getElementById('academyStatus');
  try {
    const response=await fetch('/api/academy/courses');
    const body=await response.json();
    if (!response.ok) throw new Error(body.error||'Unable to load courses');
    if (!body.courses.length) {
      status.textContent='No published courses are available yet.';
      return;
    }
    status.textContent='';
    grid.innerHTML=body.courses.map(course=>`
      <article class="ic-card">
        <span class="ic-eyebrow">${escapeHtml(course.category_name)}</span>
        <h2>${escapeHtml(course.title)}</h2>
        <p>${escapeHtml(course.description)}</p>
        <p>${escapeHtml(course.difficulty)} · ${course.duration_minutes ? Math.ceil(course.duration_minutes/60)+' hours' : 'Duration to be confirmed'}</p>
        <a class="ic-button" href="./course-details.html?course=${encodeURIComponent(course.slug)}">View Course</a>
      </article>`).join('');
  } catch (error) {
    status.textContent=error.message||'The Academy service is unavailable.';
  }
  function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));}
})();

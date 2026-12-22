(async function(){
  const slug=new URLSearchParams(location.search).get('course');
  const status=document.getElementById('courseStatus');
  if(!slug){status.textContent='Choose a course from the catalogue.';return;}
  try{
    const response=await fetch('/api/academy/courses/'+encodeURIComponent(slug));
    const body=await response.json();
    if(!response.ok)throw new Error(body.error||'Course not found');
    const course=body.course;
    document.getElementById('courseTitle').textContent=course.title;
    document.getElementById('courseDescription').textContent=course.description;
    const instructors=course.instructors?.map(instructor=>instructor.full_name).filter(Boolean);
    document.getElementById('courseMeta').textContent=[
      course.category_name,
      course.difficulty,
      course.duration_minutes?`${Math.ceil(course.duration_minutes/60)} hours`:'Duration to be confirmed',
      instructors?.length?`Instructor: ${instructors.join(', ')}`:'Instructor to be announced'
    ].join(' · ');
    document.getElementById('enrollButton').href='./enrollment.html?course='+encodeURIComponent(course.slug);
    document.getElementById('courseOutcomes').innerHTML=course.learning_objectives?.length
      ?course.learning_objectives.map(outcome=>`<li>${escapeHtml(outcome)}</li>`).join('')
      :'<li>Learning outcomes have not been published yet.</li>';
    document.getElementById('courseSyllabus').innerHTML=body.modules?.length
      ?body.modules.map(module=>`
        <section class="ic-card">
          <h3>${escapeHtml(module.title)}</h3>
          ${module.description?`<p>${escapeHtml(module.description)}</p>`:''}
          <ol>${module.lessons?.map(lesson=>`
            <li>${escapeHtml(lesson.title)}${lesson.duration_minutes?` · ${lesson.duration_minutes} min`:''}${lesson.summary?`<p>${escapeHtml(lesson.summary)}</p>`:''}</li>
          `).join('')||'<li>Lessons are being prepared.</li>'}</ol>
        </section>`).join('')
      :'<p>The course syllabus has not been published yet.</p>';
  }catch(error){status.textContent=error.message;}

  function escapeHtml(value){
    return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
  }
})();

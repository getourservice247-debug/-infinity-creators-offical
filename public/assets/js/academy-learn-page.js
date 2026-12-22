(async function () {
  const slug = decodeURIComponent(location.pathname.split('/').pop());
  let csrfToken = '';
  let data;
  let activeLessonId = null;
  const status = document.getElementById('learningStatus');
  const lessonPanel = document.getElementById('learningLesson');
  const completeButton = document.getElementById('learningComplete');
  const previousButton = document.getElementById('learningPrevious');
  const nextButton = document.getElementById('learningNext');

  async function jsonFetch(url, options = {}) {
    const response = await fetch(url, options);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to complete the request');
    return body;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
  }

  function renderNavigation() {
    const navigation = document.getElementById('learningNavigation');
    navigation.innerHTML = data.modules.map(module => {
      const lessons = data.lessons.filter(lesson => lesson.module_id === module.id);
      return `<section><h2>${escapeHtml(module.title)}</h2>${lessons.map(lesson => `
        <button type="button" data-lesson-id="${lesson.id}" class="${lesson.id === activeLessonId ? 'active' : ''} ${lesson.status === 'COMPLETED' ? 'completed' : ''}" ${lesson.blocked ? 'disabled' : ''}>
          ${lesson.status === 'COMPLETED' ? '✓ ' : ''}${escapeHtml(lesson.title)}
        </button>`).join('')}</section>`;
    }).join('');
    navigation.querySelectorAll('[data-lesson-id]').forEach(button => {
      button.addEventListener('click', () => openLesson(Number(button.dataset.lessonId)));
    });
  }

  async function openLesson(id) {
    const lesson = data.lessons.find(item => item.id === id);
    if (!lesson || lesson.blocked) return;
    activeLessonId = id;
    try {
      await jsonFetch(`/api/recipient/academy/lessons/${id}/access`, {
        method: 'POST',
        headers: {'Content-Type':'application/json','X-CSRF-Token':csrfToken},
        body: '{}'
      });
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    if (lesson.status !== 'COMPLETED') lesson.status = 'IN_PROGRESS';
    renderNavigation();
    const objectives = lesson.learning_objectives.length
      ? `<h3>Learning objectives</h3><ul>${lesson.learning_objectives.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '';
    const resources = lesson.resources.length
      ? `<h3>Downloadable resources</h3><ul>${lesson.resources.map(resource => `<li><a href="${escapeHtml(resource.downloadUrl)}" target="_blank" rel="noopener">${escapeHtml(resource.title)}</a></li>`).join('')}</ul>`
      : '';
    lessonPanel.innerHTML = `<p class="learning-eyebrow">${escapeHtml(lesson.module_title)}</p><h2>${escapeHtml(lesson.title)}</h2>${lesson.summary ? `<p class="learning-summary">${escapeHtml(lesson.summary)}</p>` : ''}${lesson.content || '<p>This lesson has no text content yet.</p>'}${objectives}${resources}`;
    completeButton.disabled = lesson.status === 'COMPLETED';
    completeButton.textContent = lesson.status === 'COMPLETED' ? 'Completed' : 'Mark as Complete';
    const index = data.lessons.findIndex(item => item.id === id);
    previousButton.disabled = index <= 0;
    nextButton.disabled = index < 0 || index >= data.lessons.length - 1;
    status.textContent = '';
  }

  try {
    const csrf = await jsonFetch('/api/auth/csrf');
    csrfToken = csrf.csrfToken;
    data = await jsonFetch(`/api/recipient/academy/courses/${encodeURIComponent(slug)}/learning`);
    document.getElementById('learningCourseCategory').textContent = data.course.category_name;
    document.getElementById('learningCourseTitle').textContent = data.course.title;
    document.getElementById('learningCourseDescription').textContent = data.course.description;
    document.getElementById('learningProgressText').textContent = `${data.progressPercent}% complete`;
    document.getElementById('learningProgressBar').style.width = `${data.progressPercent}%`;
    renderNavigation();
    if (data.resumeLesson) openLesson(data.resumeLesson.id);
  } catch (error) {
    status.textContent = error.message;
    lessonPanel.innerHTML = '<p>You must sign in and be enrolled in this course to access lessons.</p>';
  }

  completeButton.addEventListener('click', async () => {
    if (!activeLessonId) return;
    try {
      const result = await jsonFetch(`/api/recipient/academy/lessons/${activeLessonId}/complete`, {
        method: 'POST',
        headers: {'Content-Type':'application/json','X-CSRF-Token':csrfToken},
        body: '{}'
      });
      const lesson = data.lessons.find(item => item.id === activeLessonId);
      if (lesson) lesson.status = 'COMPLETED';
      data.completedLessons = data.lessons.filter(item => item.status === 'COMPLETED').length;
      data.progressPercent = data.totalLessons ? Math.round((data.completedLessons / data.totalLessons) * 100) : 0;
      document.getElementById('learningProgressText').textContent = `${data.progressPercent}% complete`;
      document.getElementById('learningProgressBar').style.width = `${data.progressPercent}%`;
      completeButton.disabled = true;
      completeButton.textContent = 'Completed';
      status.textContent = result.courseCompleted ? 'Course completed.' : 'Lesson marked complete.';
      renderNavigation();
    } catch (error) { status.textContent = error.message; }
  });

  previousButton.addEventListener('click', () => {
    const index = data.lessons.findIndex(item => item.id === activeLessonId);
    for (let i = index - 1; i >= 0; i -= 1) if (!data.lessons[i].blocked) { openLesson(data.lessons[i].id); break; }
  });
  nextButton.addEventListener('click', () => {
    const index = data.lessons.findIndex(item => item.id === activeLessonId);
    for (let i = index + 1; i < data.lessons.length; i += 1) if (!data.lessons[i].blocked) { openLesson(data.lessons[i].id); break; }
  });
})();

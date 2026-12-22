(async function () {
  const status = document.getElementById('studentDashboardStatus');
  const grid = document.getElementById('studentEnrollments');
  const summary = document.getElementById('studentLearningSummary');
  try {
    const response = await fetch('/api/recipient/academy');
    if (response.status === 401) {
      status.textContent = 'Sign in to your recipient account to view your enrolled courses.';
      return;
    }
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Unable to load student dashboard');
    if (!body.enrollments.length) {
      status.textContent = 'You are not enrolled in any published courses yet.';
      return;
    }
    status.textContent = '';
    grid.innerHTML = body.enrollments.map(enrollment => `
      <article class="ic-card">
        <span class="ic-eyebrow">${escapeHtml(enrollment.category_name)}</span>
        <h2>${escapeHtml(enrollment.title)}</h2>
        <p>${enrollment.progressPercent}% complete · ${enrollment.completedLessons}/${enrollment.totalLessons} lessons</p>
        <div class="ic-progress"><span style="width:${enrollment.progressPercent}%"></span></div>
        <p>${escapeHtml(enrollment.difficulty)} · ${enrollment.duration_minutes ? Math.ceil(enrollment.duration_minutes / 60) + ' hours' : 'Duration to be confirmed'}</p>
        ${enrollment.finalResult?`<p>Final result: ${escapeHtml(enrollment.finalResult.outcome)}${enrollment.finalResult.score!==null?` · ${enrollment.finalResult.score}%`:''}</p>`:''}
        <a class="ic-button" href="/academy/learn/${encodeURIComponent(enrollment.slug)}">${enrollment.lastLesson ? 'Continue Learning' : 'Start Learning'}</a>
      </article>`).join('');
    summary.innerHTML = `
      <article class="ic-card"><h2>Overall Learning Progress</h2><p>${body.overallProgressPercent}%</p><div class="ic-progress"><span style="width:${body.overallProgressPercent}%"></span></div></article>
      <article class="ic-card"><h2>Lesson Activity</h2><p>${body.completedLessons} completed · ${body.pendingLessons} pending</p></article>
      <article class="ic-card"><h2>Recently Accessed</h2>${body.recentlyAccessed.length
        ? body.recentlyAccessed.slice(0, 5).map(item => `<p>${escapeHtml(item.course_title)} — ${escapeHtml(item.title)}</p>`).join('')
        : '<p>No lesson activity yet.</p>'}</article>`;
    await loadAssignments('ALL');
    await loadMasterAcademySections();
    document.querySelectorAll('[data-assignment-filter]').forEach(button => button.addEventListener('click', () => {
      document.querySelectorAll('[data-assignment-filter]').forEach(item => item.classList.remove('active'));
      button.classList.add('active');
      loadAssignments(button.dataset.assignmentFilter);
    }));
  } catch (error) {
    status.textContent = error.message;
  }

  async function loadAssignments(filter) {
    const container = document.getElementById('studentAssignments');
    try {
      const response = await fetch(`/api/recipient/academy/assignments?filter=${encodeURIComponent(filter)}`);
      if (response.status === 401) {
        container.innerHTML = '<p>Sign in to view assignments.</p>';
        return;
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Unable to load assignments');
      container.innerHTML = body.assignments.length ? body.assignments.map(assignment => `
        <article class="ic-card">
          <span class="ic-eyebrow">${escapeHtml(assignment.course_title)}</span>
          <h3>${escapeHtml(assignment.title)}</h3>
          <p>Instructor: ${escapeHtml(assignment.instructor_name || 'Assigned instructor')}</p>
          <p>Deadline: ${assignment.deadline ? escapeHtml(new Date(assignment.deadline).toLocaleString()) : 'No deadline'}</p>
          <p>Maximum marks: ${assignment.max_score}</p><p>Status: ${escapeHtml(assignment.displayStatus)}</p>
          ${assignment.submitted_at ? `<p>Submitted: ${escapeHtml(assignment.submitted_at)}</p>` : ''}
          ${assignment.grading_status === 'PUBLISHED'
            ? `<p><strong>${assignment.obtained_marks}/${assignment.maximum_marks} · ${Number(assignment.percentage).toFixed(1)}% · ${escapeHtml(assignment.letter_grade)}</strong></p><p>${escapeHtml(assignment.feedback || 'No feedback provided.')}</p>`
            : ''}
          <a class="ic-button" href="/academy/assignments/${assignment.id}">Open Assignment</a>
        </article>`).join('') : '<p>No assignments match this filter.</p>';
    } catch (error) {
      container.innerHTML = `<p>${escapeHtml(error.message)}</p>`;
    }
  }

  async function loadMasterAcademySections() {
    try {
      const [exams, certificates, programmeProgress] = await Promise.all([
        getJson('/api/recipient/academy/exams'),
        getJson('/api/recipient/academy/certificates'),
        getJson('/api/recipient/academy/programme-progress')
      ]);
      document.getElementById('studentExams').innerHTML = exams.exams?.length
        ? exams.exams.map(exam => `
          <article class="ic-card">
            <h3>${escapeHtml(exam.title)}</h3>
            <p>${escapeHtml(exam.course_title)} · ${exam.duration_minutes} minutes · ${exam.attempt_count}/${exam.attempts_allowed} attempts</p>
            ${exam.latestAttempt?`<p>Latest result: ${escapeHtml(exam.latestAttempt.status)}${exam.latestAttempt.score!==null?` · ${exam.latestAttempt.score}/${exam.latestAttempt.max_score} · ${exam.latestAttempt.passed?'Passed':'Not passed'}`:''}</p>`:''}
            ${exam.canStart
              ? `<a class="ic-button" href="/academy/exam/${exam.id}">${exam.activeAttempt?'Resume':'Open'} examination</a>`
              : `<p>${escapeHtml(exam.unavailableReason||'Examination not available yet.')}</p>`}
          </article>`).join('')
        : '<p>No examinations available.</p>';
      const courseCertificates=(certificates.certificates||[]).filter(certificate=>certificate.certificate_type!=='PROGRAMME');
      const finalCertificates=(certificates.certificates||[]).filter(certificate=>certificate.certificate_type==='PROGRAMME');
      document.getElementById('studentCourseCertificates').innerHTML =
        `${courseCertificates.length
          ? courseCertificates.map(certificate => `
            <article class="ic-card">
              <h3>${escapeHtml(certificate.course_title)}</h3>
              <p>Certificate ID: ${escapeHtml(certificate.certificate_code)}</p>
              <p>Status: ${escapeHtml(certificate.status)} · Issued ${escapeHtml(certificate.issue_date||certificate.issued_at.slice(0,10))}</p>
              <a class="ic-button" target="_blank" rel="noopener" href="/api/recipient/academy/certificates/${certificate.id}/view">View certificate</a>
              <a class="ic-button" href="/api/recipient/academy/certificates/${certificate.id}/download">Download certificate</a>
              <a class="ic-button" href="/verify/${encodeURIComponent(certificate.document_id)}">Verify certificate</a>
            </article>`).join('')
          : '<p>No individual course certificates issued.</p>'}`;
      document.getElementById('studentProgrammeProgress').innerHTML =
        (programmeProgress.programmes||[]).length
          ? programmeProgress.programmes.map(programme=>`
            <article class="ic-card">
              <h3>${escapeHtml(programme.programme_name)}</h3>
              <p>${programme.completedRequired} of ${programme.totalRequired} required courses completed</p>
              <div class="ic-progress"><span style="width:${programme.progressPercent}%"></span></div>
              ${programme.remainingCourses.length
                ? `<p>Remaining required courses: ${programme.remainingCourses.map(course=>escapeHtml(course.title)).join(', ')}</p>`
                : programme.totalRequired
                  ? '<p>All required courses completed.</p>'
                  : '<p>This programme has no required courses configured.</p>'}
            </article>`).join('')
          : '<p>No Academy programme has been assigned to your account yet.</p>';
      document.getElementById('studentProgrammeCertificates').innerHTML =
        `${finalCertificates.length
          ? finalCertificates.map(certificate => `
            <article class="ic-card">
              <h3>${escapeHtml(certificate.certificate_title||'Skills Academy Program Completion Certificate')}</h3>
              <p>Programme: ${escapeHtml(certificate.programme_name)}</p>
              <p>Certificate ID: ${escapeHtml(certificate.certificate_code)}</p>
              <p>Status: ${escapeHtml(certificate.status)} · Completed ${escapeHtml(certificate.issue_date||certificate.issued_at.slice(0,10))}</p>
              <a class="ic-button" target="_blank" rel="noopener" href="/api/recipient/academy/certificates/${certificate.id}/view">View certificate</a>
              <a class="ic-button" href="/api/recipient/academy/certificates/${certificate.id}/download">Download PDF</a>
              <a class="ic-button" href="/verify/${encodeURIComponent(certificate.document_id)}">Verify certificate</a>
            </article>`).join('')
          : '<p>No final Academy certificates issued.</p>'}`;
    } catch (error) {
      document.getElementById('studentExams').innerHTML = `<p>${escapeHtml(error.message)}</p>`;
    }
  }

  async function getJson(url) {
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `Unable to load ${url}`);
    return body;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[character]);
  }
})();

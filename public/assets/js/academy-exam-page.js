(async function(){
  const examId=decodeURIComponent(location.pathname.split('/').pop());
  const status=document.getElementById('examStatus');
  const questionContainer=document.getElementById('examQuestions');
  const navigator=document.getElementById('questionNavigator');
  const progress=document.getElementById('questionProgress');
  let csrf='',attemptId=null,expiresAt=null,timer=null,questions=[],currentIndex=0;
  const savedAnswers=new Map();
  const pendingSaves=new Map();
  const saveTimers=new Map();

  function escapeHtml(value){
    return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
  }
  async function api(url,options={}){
    const response=await fetch(url,options);
    const body=await response.json();
    if(!response.ok)throw new Error(body.error||'Unable to complete request');
    return body;
  }

  try{
    const csrfResponse=await api('/api/auth/csrf');
    csrf=csrfResponse.csrfToken;
    const data=await api('/api/recipient/academy/exams');
    const exam=data.exams.find(item=>item.id===Number(examId));
    if(!exam)throw new Error('Examination not available');
    document.getElementById('examTitle').textContent=exam.title;
    document.getElementById('examInstructions').innerHTML=`
      <p>${escapeHtml(exam.instructions||'Read every question carefully. Your answers are saved as you work.')}</p>
      <p><strong>Course:</strong> ${escapeHtml(exam.course_title)}</p>
      <p><strong>Duration:</strong> ${exam.duration_minutes} minutes · <strong>Maximum marks:</strong> ${exam.total_marks} · <strong>Attempts:</strong> ${exam.attempt_count}/${exam.attempts_allowed}</p>
      ${exam.latestAttempt?`<p><strong>Latest attempt:</strong> ${escapeHtml(exam.latestAttempt.status)}${exam.latestAttempt.score!==null?` · ${exam.latestAttempt.score}/${exam.latestAttempt.max_score} · ${exam.latestAttempt.passed?'Passed':'Not passed'}`:''}</p>`:''}
      ${!exam.canStart?`<p>${escapeHtml(exam.unavailableReason||'This examination is not available yet.')}</p>`:''}`;
    const startButton=document.getElementById('startExam');
    startButton.disabled=!exam.canStart;
    if(exam.activeAttempt)startButton.textContent='Resume Examination';
    if(!exam.canStart)startButton.hidden=true;
  }catch(error){
    status.textContent=error.message;
    document.getElementById('startExam').hidden=true;
  }

  document.getElementById('startExam').addEventListener('click',async()=>{
    try{
      status.textContent='Starting examination…';
      const started=await api(`/api/recipient/academy/exams/${encodeURIComponent(examId)}/start`,{
        method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:'{}'
      });
      attemptId=started.attemptId;
      expiresAt=new Date(started.expiresAt);
      questions=started.questions||[];
      savedAnswers.clear();
      for(const saved of started.answers||[])savedAnswers.set(Number(saved.questionId),saved.answer);
      document.getElementById('startExam').hidden=true;
      document.getElementById('examNavigation').hidden=false;
      navigator.hidden=false;
      status.textContent=started.resumed?'Your examination has been resumed.':'Examination started. Answers are saved automatically.';
      renderQuestion();
      timer=setInterval(updateTimer,1000);
      updateTimer();
    }catch(error){status.textContent=error.message;}
  });

  function answerFor(question){
    const selected=questionContainer.querySelector(`input[name="q-${question.id}"]:checked`);
    if(selected)return selected.dataset.answer??selected.value;
    if(question.options?.length)return '';
    const input=questionContainer.querySelector(`[data-question="${question.id}"]`);
    return input?.value??'';
  }

  function queueSave(questionId,answer){
    const previous=pendingSaves.get(questionId)||Promise.resolve();
    const current=previous.catch(()=>{}).then(()=>api(`/api/recipient/academy/exam-attempts/${attemptId}/answers`,{
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
      body:JSON.stringify({questionId,answer})
    })).then(()=>{
      savedAnswers.set(questionId,answer);
      status.textContent='Answer saved.';
      updateNavigator();
    }).catch(error=>{
      status.textContent=`Answer could not be saved: ${error.message}`;
      throw error;
    });
    pendingSaves.set(questionId,current);
    return current;
  }

  function scheduleSave(questionId,answer){
    clearTimeout(saveTimers.get(questionId));
    const delay=questionContainer.querySelector(`textarea[data-question="${questionId}"]`)?400:0;
    saveTimers.set(questionId,setTimeout(()=>queueSave(questionId,answer).catch(()=>{}),delay));
  }

  function renderQuestion(){
    const question=questions[currentIndex];
    if(!question)return;
    const previous=savedAnswers.get(question.id);
    const input=question.options?.length
      ? question.options.map(option=>`<label class="exam-answer-option"><input type="radio" name="q-${question.id}" value="${option.id}" data-question="${question.id}" data-answer="${escapeHtml(option.option_text)}" ${String(previous??'')===option.option_text?'checked':''}> ${escapeHtml(option.option_text)}</label>`).join('')
      : question.question_type==='FILL_BLANK'
        ? `<label>Answer<input type="text" name="q-${question.id}" data-question="${question.id}" value="${escapeHtml(previous??'')}" autocomplete="off"></label>`
        : `<label>Your response<textarea name="q-${question.id}" data-question="${question.id}" rows="5">${escapeHtml(previous??'')}</textarea></label>`;
    questionContainer.innerHTML=`
      <section class="admin-panel" aria-labelledby="questionHeading">
        <h2 id="questionHeading">Question ${currentIndex+1} of ${questions.length}</h2>
        <p>${escapeHtml(question.prompt)}</p>
        <p><small>${escapeHtml(question.question_type.replaceAll('_',' '))} · ${question.marks} mark(s)</small></p>
        <div>${input}</div>
      </section>`;
    questionContainer.querySelectorAll('[data-question]').forEach(control=>{
      control.addEventListener('input',()=>scheduleSave(question.id,answerFor(question)));
      control.addEventListener('change',()=>scheduleSave(question.id,answerFor(question)));
    });
    document.getElementById('previousQuestion').disabled=currentIndex===0;
    document.getElementById('nextQuestion').disabled=currentIndex===questions.length-1;
    progress.textContent=`Question ${currentIndex+1} of ${questions.length}`;
    updateNavigator();
  }

  function updateNavigator(){
    if(!questions.length)return;
    const answered=questions.filter(question=>{
      const current=question.id===questions[currentIndex]?.id?answerFor(question):savedAnswers.get(question.id);
      return String(current??'').trim().length>0;
    }).length;
    progress.textContent=`Question ${currentIndex+1} of ${questions.length} · ${answered} answered`;
    navigator.innerHTML=questions.map((question,index)=>{
      const current=question.id===questions[currentIndex]?.id?answerFor(question):savedAnswers.get(question.id);
      const isAnswered=String(current??'').trim().length>0;
      return `<button type="button" data-question-index="${index}" aria-current="${index===currentIndex?'step':'false'}" aria-label="Question ${index+1}${isAnswered?', answered':', unanswered'}">${index+1}${isAnswered?' ✓':''}</button>`;
    }).join(' ');
    navigator.querySelectorAll('[data-question-index]').forEach(button=>button.addEventListener('click',async()=>{
      await flushCurrentAnswer();
      currentIndex=Number(button.dataset.questionIndex);
      document.getElementById('examReview').hidden=true;
      questionContainer.hidden=false;
      document.getElementById('examNavigation').hidden=false;
      document.getElementById('backToQuestions').hidden=true;
      document.getElementById('submitExam').hidden=true;
      renderQuestion();
    }));
  }

  async function flushCurrentAnswer(){
    const question=questions[currentIndex];
    if(!question)return;
    clearTimeout(saveTimers.get(question.id));
    await queueSave(question.id,answerFor(question));
  }

  async function flushAllAnswers(){
    await flushCurrentAnswer();
    await Promise.all([...pendingSaves.values()]);
  }

  document.getElementById('previousQuestion').addEventListener('click',async()=>{
    try{await flushCurrentAnswer();currentIndex=Math.max(0,currentIndex-1);renderQuestion();}
    catch(error){status.textContent=error.message;}
  });
  document.getElementById('nextQuestion').addEventListener('click',async()=>{
    try{await flushCurrentAnswer();currentIndex=Math.min(questions.length-1,currentIndex+1);renderQuestion();}
    catch(error){status.textContent=error.message;}
  });
  document.getElementById('reviewExam').addEventListener('click',async()=>{
    try{
      await flushAllAnswers();
      const unanswered=questions.filter(question=>!String(savedAnswers.get(question.id)??'').trim()).length;
      document.getElementById('examReview').innerHTML=`
        <h2>Review your answers</h2>
        <p>${questions.length-unanswered} of ${questions.length} answered · ${unanswered} unanswered</p>
        <ol>${questions.map((question,index)=>`<li><strong>Question ${index+1}:</strong> ${escapeHtml(String(savedAnswers.get(question.id)??'').trim()||'Unanswered')} <button type="button" data-review-index="${index}">Review</button></li>`).join('')}</ol>
        <p>Once submitted, your answers cannot be changed.</p>`;
      document.getElementById('examReview').hidden=false;
      questionContainer.hidden=true;
      document.getElementById('examNavigation').hidden=true;
      document.getElementById('backToQuestions').hidden=false;
      document.getElementById('submitExam').hidden=false;
      document.getElementById('examReview').querySelectorAll('[data-review-index]').forEach(button=>button.addEventListener('click',()=>{
        currentIndex=Number(button.dataset.reviewIndex);
        document.getElementById('examReview').hidden=true;
        questionContainer.hidden=false;
        document.getElementById('examNavigation').hidden=false;
        document.getElementById('backToQuestions').hidden=true;
        document.getElementById('submitExam').hidden=true;
        renderQuestion();
      }));
    }catch(error){status.textContent=error.message;}
  });
  document.getElementById('backToQuestions').addEventListener('click',()=>{
    document.getElementById('examReview').hidden=true;
    questionContainer.hidden=false;
    document.getElementById('examNavigation').hidden=false;
    document.getElementById('backToQuestions').hidden=true;
    document.getElementById('submitExam').hidden=true;
    renderQuestion();
  });

  async function submitExam(auto=false){
    if(!attemptId)return;
    try{
      await flushAllAnswers();
      const submitted=await api(`/api/recipient/academy/exam-attempts/${attemptId}/submit`,{
        method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:'{}'
      });
      if(timer)clearInterval(timer);
      status.textContent=auto?'The examination deadline was reached and your answers were submitted.':submitted.message;
      if(submitted.result){
        status.textContent+=` Score: ${submitted.result.score}/${submitted.result.maxScore} (${submitted.result.percentage.toFixed(1)}%). ${submitted.result.passed?'Passed.':'Not passed.'}`;
      }
      if(submitted.status==='SUBMITTED')status.textContent='Your examination was submitted and is waiting for instructor grading.';
      document.getElementById('examNavigation').hidden=true;
      document.getElementById('examReview').hidden=true;
      document.getElementById('backToQuestions').hidden=true;
      document.getElementById('submitExam').hidden=true;
      questionContainer.hidden=true;
      navigator.hidden=true;
      progress.textContent='';
      document.getElementById('examTimer').textContent='';
    }catch(error){status.textContent=`Submission failed: ${error.message}`;}
  }

  document.getElementById('submitExam').addEventListener('click',()=>submitExam(false));
  function updateTimer(){
    if(!expiresAt)return;
    const remaining=Math.max(0,expiresAt.getTime()-Date.now());
    const seconds=Math.floor(remaining/1000);
    document.getElementById('examTimer').textContent=`Time remaining: ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    if(remaining===0&&timer){clearInterval(timer);submitExam(true);}
  }
})();

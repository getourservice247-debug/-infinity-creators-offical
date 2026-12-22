(() => {
  const forgotForm = document.getElementById('forgotForm');
  if (forgotForm) {
    forgotForm.addEventListener('submit', async event => {
      event.preventDefault();
      const status = document.getElementById('forgotStatus');
      try {
        const response = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(new FormData(forgotForm)))
        });
        const body = await response.json();
        status.textContent = response.ok
          ? body.message || 'If the account exists, reset instructions were requested.'
          : body.error || 'Unable to request a password reset.';
      } catch (error) {
        status.textContent = error.message || 'Unable to request a password reset.';
      }
    });
  }

  const resetForm = document.getElementById('resetForm');
  if (resetForm) {
    const token = new URLSearchParams(window.location.search).get('token');
    if (token) resetForm.elements.token.value = token;
    resetForm.addEventListener('submit', async event => {
      event.preventDefault();
      const status = document.getElementById('resetStatus');
      try {
        const response = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(new FormData(resetForm)))
        });
        const body = await response.json();
        status.textContent = response.ok
          ? 'Password reset successfully.'
          : body.error || 'Reset failed.';
      } catch (error) {
        status.textContent = error.message || 'Reset failed.';
      }
    });
  }
})();

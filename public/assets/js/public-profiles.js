(() => {
  const search = document.getElementById('memberSearch');
  const membersList = document.getElementById('membersList');

  if (search && membersList) {
    let searchTimer;
    const loadMembers = async () => {
      membersList.replaceChildren();
      try {
        const response = await fetch(`/api/profiles?search=${encodeURIComponent(search.value)}`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Unable to load public profiles.');
        if (!body.profiles.length) {
          membersList.append(createMessage('No public members found.'));
          return;
        }
        for (const profile of body.profiles) {
          const article = document.createElement('article');
          article.className = 'category-card';
          const name = document.createElement('h3');
          name.textContent = profile.full_name;
          const username = document.createElement('p');
          username.textContent = `@${profile.username}`;
          article.append(name, username);
          if (profile.verified_member) {
            const verified = document.createElement('small');
            verified.textContent = 'Verified member';
            article.append(verified);
          }
          const linkWrap = document.createElement('p');
          const link = document.createElement('a');
          link.className = 'button';
          link.href = `/member-profile.html?username=${encodeURIComponent(profile.username)}`;
          link.textContent = 'View Profile';
          linkWrap.append(link);
          article.append(linkWrap);
          membersList.append(article);
        }
      } catch (error) {
        membersList.append(createMessage(error.message || 'Unable to load public profiles.'));
      }
    };
    search.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(loadMembers, 200);
    });
    loadMembers();
  }

  const memberName = document.getElementById('memberName');
  if (memberName) loadMemberProfile();

  async function loadMemberProfile() {
    const status = document.getElementById('memberStatus');
    const username = new URLSearchParams(window.location.search).get('username') ||
      decodeURIComponent(window.location.pathname.split('/').pop());
    try {
      const response = await fetch(`/api/profiles/${encodeURIComponent(username)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Member not found.');
      const profile = body.profile;
      memberName.textContent = profile.fullName;
      document.getElementById('memberUsername').textContent =
        `@${profile.username}${profile.verifiedMember ? ' · Verified member' : ''}`;
      document.getElementById('memberBiography').textContent =
        profile.biography || 'No public biography provided.';
      const roles = document.getElementById('memberRoles');
      roles.replaceChildren();
      if (profile.employee?.department || profile.employee?.position) {
        const details = document.createElement('span');
        details.className = 'status-pill';
        details.textContent = [profile.employee.position, profile.employee.department].filter(Boolean).join(' · ');
        roles.append(details);
      }
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message || 'Member not found.';
    }
  }

  function createMessage(text) {
    const message = document.createElement('p');
    message.textContent = text;
    return message;
  }
})();

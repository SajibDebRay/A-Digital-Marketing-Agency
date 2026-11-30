// Loads the current authenticated user's public account details.
// The server response contains no password hash, role or session secret.

document.addEventListener('DOMContentLoaded', async function () {
  const emailField = document.getElementById('referralLink');
  const usernameField = document.getElementById('username');

  try {
    const response = await fetch('/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });

    if (response.status === 401) {
      window.location.assign('/auth/login');
      return;
    }
    if (!response.ok) throw new Error('Account request failed with HTTP ' + response.status);

    const data = await response.json();
    if (emailField) emailField.value = data.email || '';
    if (usernameField) usernameField.value = data.username || '';
  } catch (error) {
    console.error('Failed to load account details:', error);
    if (emailField) emailField.placeholder = 'Unable to load account details';
    if (usernameField) usernameField.placeholder = 'Unable to load account details';
  }
});

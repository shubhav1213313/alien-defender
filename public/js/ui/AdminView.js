import { apiRequest } from '../api/apiClient.js';
import { el, formatDate } from './dom.js';

// Admin dashboard. Only shown to admins - but that is a convenience: every
// request below is checked again on the server (401/403), so hiding or
// showing this panel grants nothing.
export class AdminView {
  constructor({ container, account, api = apiRequest }) {
    this.container = container;
    this.account = account;
    this.api = api;
  }

  async load() {
    this.container.replaceChildren(el('p', { class: 'arena-loading' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Loading dashboard…'));
    try {
      const [overview, users, scores] = await Promise.all([
        this.api('/api/admin/overview'),
        this.api('/api/admin/users'),
        this.api('/api/admin/scores'),
      ]);
      this.render(overview, users, scores);
    } catch (err) {
      if (err.status === 401) this.account.sessionExpired(err.message);
      this.container.replaceChildren(el('p', { class: 'form-error' }, err.message));
    }
  }

  render({ counts, apis }, users, scores) {
    const stat = (label, value) => el('div', { class: 'stat' }, el('strong', {}, value), el('span', {}, label));
    const api = (name, s) => (!s || !s.source ? `${name}: not used yet` : s.error ? `${name}: ${s.error}` : `${name}: ${s.latencyMs} ms`);
    this.message = el('p', { class: 'arena-note', 'aria-live': 'polite' });

    this.container.replaceChildren(
      el('div', { class: 'stats-grid' },
        stat('Players', counts.users), stat('Admins', counts.admins), stat('Games finished', counts.gamesFinished),
        stat('Games (24 h)', counts.gamesLast24h), stat('Arenas played', counts.arenasPlayed),
        stat('Puzzles solved', counts.puzzlesSolved), stat('Trophies unlocked', counts.trophiesUnlocked)),
      el('p', { class: 'arena-note' }, `External APIs - ${api('Banana', apis.banana)} · ${api('Open Trivia DB (backup)', apis.trivia)} · ${api('ZenQuotes', apis.quotes)}`),
      this.message,
      el('h3', {}, 'Add an admin'),
      this.renderAddAdminForm(),
      el('h3', {}, 'Players'),
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {}, ['Pilot', 'Email', 'Role', 'Games', 'Best', 'Joined', '', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, users.map((u) => el('tr', { 'data-user-row': u.id },
          el('td', {}, u.username), el('td', {}, u.email), el('td', {}, u.role),
          el('td', {}, u.gamesPlayed), el('td', {}, u.bestScore.toLocaleString()), el('td', {}, formatDate(u.createdAt)),
          el('td', {}, u.id === this.account.user.id ? '(you)' : el('button', {
            class: 'btn small', type: 'button',
            onclick: () => this.changeRole(u, u.role === 'admin' ? 'player' : 'admin'),
          }, u.role === 'admin' ? 'Make player' : 'Make admin')),
          el('td', {}, el('button', { class: 'btn small', type: 'button', onclick: (e) => this.toggleEditForm(u, e.currentTarget.closest('tr')) }, 'Edit login')))))),
      el('h3', {}, 'Recent scores'),
      scores.length
        ? el('table', { class: 'data-table' },
          el('thead', {}, el('tr', {}, ['Pilot', 'Difficulty', 'Result', 'Score', 'Time', ''].map((h) => el('th', {}, h)))),
          el('tbody', {}, scores.map((s) => el('tr', {},
            el('td', {}, s.username), el('td', {}, s.difficulty), el('td', {}, s.outcome),
            el('td', {}, s.score.toLocaleString()), el('td', {}, `${Math.round(s.durationSeconds / 60)} min`),
            el('td', {}, el('button', { class: 'btn small', type: 'button', onclick: () => this.deleteScore(s) }, 'Remove'))))))
        : el('p', { class: 'arena-note' }, 'No scores yet.'),
    );
  }

  // New admin credentials. The server validates them with the same rules
  // as registration and stores only a bcrypt hash of the password.
  renderAddAdminForm() {
    const field = (label, name, attrs = {}) => el('label', {}, label,
      el('input', { name, required: '', ...attrs }), el('small', { 'data-field-error': name }));
    const form = el('form', { class: 'auth-form admin-add-form', novalidate: '' },
      field('Username', 'username', { autocomplete: 'off', maxlength: '20' }),
      field('Email', 'email', { type: 'email', autocomplete: 'off', maxlength: '254' }),
      field('Password (8+ characters, a letter and a number)', 'password', { type: 'password', autocomplete: 'new-password' }),
      el('p', { class: 'form-error', 'data-form-error': '' }),
      el('button', { class: 'btn primary', type: 'submit' }, 'Create admin'));
    form.addEventListener('submit', (e) => { e.preventDefault(); this.addAdmin(form); });
    return form;
  }

  // Opens (or closes) an inline form under the player's row to change their
  // email and/or password. Blank fields are left unchanged.
  toggleEditForm(user, row) {
    const open = row.nextElementSibling && row.nextElementSibling.matches('[data-edit-row]') ? row.nextElementSibling : null;
    this.container.querySelectorAll('[data-edit-row]').forEach((r) => r.remove());
    if (open) return;
    const form = el('form', { class: 'auth-form admin-add-form', novalidate: '' },
      el('label', {}, 'New email', el('input', { name: 'email', type: 'email', autocomplete: 'off', maxlength: '254', placeholder: user.email }),
        el('small', { 'data-field-error': 'email' })),
      el('label', {}, 'New password (8+ characters, a letter and a number)',
        el('input', { name: 'password', type: 'password', autocomplete: 'new-password', placeholder: 'leave blank to keep' }),
        el('small', { 'data-field-error': 'password' })),
      el('p', { class: 'form-error', 'data-form-error': '' }),
      el('div', { class: 'form-actions' },
        el('button', { class: 'btn primary small', type: 'submit' }, 'Save changes'),
        el('button', { class: 'btn small', type: 'button', onclick: () => editRow.remove() }, 'Cancel')));
    form.addEventListener('submit', (e) => { e.preventDefault(); this.saveCredentials(user, form); });
    const editRow = el('tr', { 'data-edit-row': user.id },
      el('td', { colspan: '8' }, el('strong', {}, `Change login for ${user.username}`), form));
    row.after(editRow);
    form.querySelector('input').focus();
  }

  async saveCredentials(user, form) {
    const button = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector('[data-form-error]');
    form.querySelectorAll('[data-field-error]').forEach((n) => { n.textContent = ''; });
    errorBox.textContent = '';
    const body = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ''));
    if (!Object.keys(body).length) {
      errorBox.textContent = 'Enter a new email or a new password.';
      return;
    }
    button.disabled = true;
    try {
      const result = await this.api(`/api/admin/users/${user.id}/credentials`, { method: 'PATCH', body });
      const changed = [result.emailChanged && `email is now ${result.user.email}`, result.passwordChanged && 'password was changed (signed out everywhere)']
        .filter(Boolean).join(' and ');
      await this.load();
      this.message.textContent = `${user.username}: ${changed}.`;
    } catch (err) {
      if (err.status === 401) this.account.sessionExpired(err.message);
      errorBox.textContent = err.message;
      for (const [name, text] of Object.entries(err.details || {})) {
        const slot = form.querySelector(`[data-field-error="${name}"]`);
        if (slot) slot.textContent = text;
      }
      button.disabled = false;
    }
  }

  async addAdmin(form) {
    const button = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector('[data-form-error]');
    form.querySelectorAll('[data-field-error]').forEach((n) => { n.textContent = ''; });
    errorBox.textContent = '';
    button.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      const created = await this.api('/api/admin/admins', { method: 'POST', body });
      await this.load();
      this.message.textContent = `Admin account "${created.username}" created - they can now use "Login as Admin".`;
    } catch (err) {
      if (err.status === 401) this.account.sessionExpired(err.message);
      errorBox.textContent = err.message;
      for (const [name, text] of Object.entries(err.details || {})) {
        const slot = form.querySelector(`[data-field-error="${name}"]`);
        if (slot) slot.textContent = text;
      }
      button.disabled = false;
    }
  }

  async changeRole(user, role) {
    try {
      await this.api(`/api/admin/users/${user.id}/role`, { method: 'PATCH', body: { role } });
      await this.load();
      this.message.textContent = `${user.username} is now ${role === 'admin' ? 'an admin' : 'a player'}.`;
    } catch (err) {
      this.message.textContent = err.message;
    }
  }

  async deleteScore(score) {
    if (!window.confirm(`Remove ${score.username}'s score of ${score.score}? This cannot be undone.`)) return;
    try {
      await this.api(`/api/admin/scores/${score.id}`, { method: 'DELETE' });
      await this.load();
      this.message.textContent = 'Score removed from the leaderboard.';
    } catch (err) {
      this.message.textContent = err.message;
    }
  }
}

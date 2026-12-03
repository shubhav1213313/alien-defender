const { AppError } = require('../errors');

// Input rules for registration and login. All checks run on the server;
// the browser's own checks are only a convenience.
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
// Deliberately simple: something@something.tld, no spaces.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const AVATARS = ['falcon', 'nova', 'comet', 'nebula', 'pulsar'];
// bcrypt only uses the first 72 bytes of a password.
const PASSWORD_MAX_BYTES = 72;

function validatePassword(password) {
  if (typeof password !== 'string') return 'Password is required';
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) return 'Password must be at most 72 bytes';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Password must contain at least one letter and one number';
  return null;
}

function validateEmail(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL.test(email) ? null : 'Enter a valid email address';
}

function validateRegistration(body = {}) {
  const errors = {};
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const avatar = body.avatar === undefined ? 'falcon' : body.avatar;

  if (!USERNAME.test(username)) errors.username = 'Username must be 3-20 letters, numbers or underscores';
  const emailError = validateEmail(email);
  if (emailError) errors.email = emailError;
  const passwordError = validatePassword(body.password);
  if (passwordError) errors.password = passwordError;
  if (!AVATARS.includes(avatar)) errors.avatar = `Avatar must be one of: ${AVATARS.join(', ')}`;

  if (Object.keys(errors).length) throw new AppError('Please fix the highlighted fields', 400, errors);
  return { username, email, password: body.password, avatar };
}

function validateLogin(body = {}) {
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!identifier || identifier.length > 254 || !password || password.length > 200) {
    throw new AppError('Enter your username (or email) and password', 400);
  }
  return { identifier, password };
}

// Admin edit of a user's login details: email and/or password, at least one.
function validateCredentialChange(body = {}) {
  const errors = {};
  const change = {};
  if (body.email !== undefined && body.email !== '') {
    change.email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const emailError = validateEmail(change.email);
    if (emailError) errors.email = emailError;
  }
  if (body.password !== undefined && body.password !== '') {
    const passwordError = validatePassword(body.password);
    if (passwordError) errors.password = passwordError;
    change.password = body.password;
  }
  if (Object.keys(errors).length) throw new AppError('Please fix the highlighted fields', 400, errors);
  if (!Object.keys(change).length) throw new AppError('Enter a new email or a new password', 400);
  return change;
}

module.exports = { validateRegistration, validateLogin, validatePassword, validateCredentialChange, AVATARS };

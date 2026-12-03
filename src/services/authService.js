const bcrypt = require('bcrypt');
const { AppError } = require('../errors');
const { validateRegistration, validateLogin, validateCredentialChange } = require('../validation/authValidation');

// Registration and login. Passwords are hashed with bcrypt (salted, slow by
// design) and never stored or logged in plain text.
class AuthService {
  constructor({ users, bcryptRounds = 12 }) {
    this.users = users;
    this.rounds = bcryptRounds;
    // Used to spend the same time on unknown usernames as on wrong
    // passwords, so response time does not reveal which accounts exist.
    this.dummyHash = bcrypt.hashSync('timing-equaliser-password', bcryptRounds);
  }

  // role is decided by the CALLER (server code), never by the request body:
  // public registration always creates players; only an existing admin (or
  // the command-line script) can create another admin.
  async register(body, { role = 'player' } = {}) {
    const input = validateRegistration(body);
    const passwordHash = await bcrypt.hash(input.password, this.rounds);
    try {
      const id = await this.users.create({ ...input, passwordHash, role });
      return this.users.findById(id);
    } catch (err) {
      // The UNIQUE constraints in MySQL are the source of truth for duplicates.
      if (err.code === 'ER_DUP_ENTRY') {
        const field = /email/i.test(err.message) ? 'email' : 'username';
        const message = field === 'email' ? 'That email is already registered' : 'That username is already taken';
        throw new AppError(message, 409, { [field]: message });
      }
      throw err;
    }
  }

  // requireAdmin: used by "Login as Admin" - correct credentials for a
  // player account are refused, and no session is started.
  // Admin action: set a user's email and/or password. A new password is
  // hashed like any other, and every OTHER login session of that user is
  // ended, so whoever knew the old password is signed out. keepSessionId is
  // the acting admin's own session (relevant when editing yourself).
  async updateCredentials(userId, body, { keepSessionId = null } = {}) {
    const change = validateCredentialChange(body);
    if (!(await this.users.findById(userId))) throw new AppError('User not found', 404);
    if (change.email) {
      try {
        await this.users.updateEmail(userId, change.email);
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
          throw new AppError('That email is already registered', 409, { email: 'That email is already registered' });
        }
        throw err;
      }
    }
    let sessionsEnded = 0;
    if (change.password) {
      await this.users.updatePasswordHash(userId, await bcrypt.hash(change.password, this.rounds));
      sessionsEnded = await this.users.endSessions(userId, keepSessionId);
    }
    const user = await this.users.findById(userId);
    return { user, emailChanged: Boolean(change.email), passwordChanged: Boolean(change.password), sessionsEnded };
  }

  async login(body, { requireAdmin = false } = {}) {
    const { identifier, password } = validateLogin(body);
    const user = await this.users.findForLogin(identifier.toLowerCase().includes('@') ? identifier.toLowerCase() : identifier);
    const valid = await bcrypt.compare(password, user ? user.passwordHash : this.dummyHash);
    if (!user || !valid) {
      // Same message either way: do not reveal whether the username exists.
      throw new AppError('Invalid username or password', 401);
    }
    if (requireAdmin && user.role !== 'admin') {
      throw new AppError('This account does not have admin access', 403);
    }
    await this.users.updateLastLogin(user.id);
    const { passwordHash, ...safeUser } = user;
    return safeUser;
  }
}

module.exports = { AuthService };

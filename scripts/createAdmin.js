// Creates a NEW admin account from the command line. Use it once to make
// the first admin; after that, admins can add more admins from the Admin
// Dashboard in the game.
//
//   npm run admin:create -- <username> <email> <password>
//
// The same rules as registration apply (username 3-20 letters/numbers/_,
// password 8+ characters with a letter and a number). The password is
// hashed with bcrypt before it is stored.
require('dotenv').config({ quiet: true });
const config = require('../src/config/env');
const { getPool, closePool } = require('../src/db/pool');
const { UserRepository } = require('../src/repositories/userRepository');
const { AuthService } = require('../src/services/authService');

async function createAdmin(username, email, password, { users = new UserRepository(getPool()), bcryptRounds = config.bcryptRounds } = {}) {
  if (!username || !email || !password) throw new Error('Usage: npm run admin:create -- <username> <email> <password>');
  const auth = new AuthService({ users, bcryptRounds });
  try {
    const user = await auth.register({ username, email, password }, { role: 'admin' });
    return `Admin "${user.username}" created. Use "Login as Admin" on the main menu to sign in.`;
  } catch (err) {
    if (err.details) throw new Error(`${err.message}: ${Object.values(err.details).join('; ')}`);
    throw err;
  }
}

if (require.main === module) {
  const [username, email, password] = process.argv.slice(2);
  createAdmin(username, email, password)
    .then((message) => console.log(message))
    .catch((err) => { console.error(err.message); process.exitCode = 1; })
    .finally(() => closePool());
}

module.exports = { createAdmin };

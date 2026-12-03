// Role-based access control for the admin API (in-memory repositories).
const request = require('supertest');
const { createTestApp } = require('../helpers/testApp');

const ADMIN_ROUTES = [
  ['get', '/api/admin/overview'],
  ['get', '/api/admin/users'],
  ['patch', '/api/admin/users/1/role'],
  ['get', '/api/admin/scores'],
  ['delete', '/api/admin/scores/1'],
  ['post', '/api/admin/admins'],
  ['patch', '/api/admin/users/2/credentials'],
];

async function setup() {
  const { app, repositories } = createTestApp();
  const register = async (username) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ username, email: `${username}@example.com`, password: 'Passw0rd!' }).expect(201);
    return agent;
  };
  const admin = await register('chief_admin');
  const player = await register('plain_player');
  // Promote directly in the "database", exactly as `npm run admin:promote` does.
  repositories.data.users.find((u) => u.username === 'chief_admin').role = 'admin';
  return { app, repositories, admin, player };
}

describe('Admin API access control', () => {
  test.each(ADMIN_ROUTES)('guest %s %s -> 401', async (method, url) => {
    const { app } = await setup();
    const res = await request(app)[method](url).send({ role: 'admin' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  test.each(ADMIN_ROUTES)('player %s %s -> 403 Forbidden', async (method, url) => {
    const { player } = await setup();
    const res = await player[method](url).send({ role: 'admin' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ success: false, error: 'You do not have permission to do that', code: 'FORBIDDEN' });
  });

  test('a player cannot promote themselves, even by sending role in the body', async () => {
    const { player, repositories } = await setup();
    await player.patch('/api/admin/users/2/role').send({ role: 'admin' }).expect(403);
    expect(repositories.data.users.find((u) => u.username === 'plain_player').role).toBe('player');
  });

  test('roles are checked against the database on every request', async () => {
    const { admin, repositories } = await setup();
    await admin.get('/api/admin/overview').expect(200);
    repositories.data.users.find((u) => u.username === 'chief_admin').role = 'player';
    await admin.get('/api/admin/overview').expect(403); // demotion is immediate
  });

  test('admin can view the overview, users and recent scores', async () => {
    const { admin } = await setup();
    const overview = await admin.get('/api/admin/overview').expect(200);
    expect(overview.body.data.counts).toMatchObject({ users: 2, admins: 1 });
    expect(overview.body.data.apis).toHaveProperty('banana');
    const users = await admin.get('/api/admin/users').expect(200);
    expect(users.body.data.map((u) => u.username).sort()).toEqual(['chief_admin', 'plain_player']);
    expect(JSON.stringify(users.body)).not.toMatch(/password/i);
    await admin.get('/api/admin/scores').expect(200);
  });
});

describe('Admin actions', () => {
  test('promote and demote another user', async () => {
    const { admin, player } = await setup();
    const promoted = await admin.patch('/api/admin/users/2/role').send({ role: 'admin' });
    expect(promoted.status).toBe(200);
    expect(promoted.body.data.role).toBe('admin');
    await player.get('/api/admin/overview').expect(200); // takes effect immediately
    await admin.patch('/api/admin/users/2/role').send({ role: 'player' }).expect(200);
    await player.get('/api/admin/overview').expect(403);
  });

  test.each([
    [1, { role: 'player' }, 400, 'own role'],
    [2, { role: 'superuser' }, 400, 'role must be'],
    [99, { role: 'admin' }, 404, 'not found'],
    ['abc', { role: 'admin' }, 400, 'positive integer'],
  ])('PATCH user %s %o -> %i', async (id, body, status, message) => {
    const { admin } = await setup();
    const res = await admin.patch(`/api/admin/users/${id}/role`).send(body);
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(new RegExp(message, 'i'));
  });

  test('the last admin cannot be demoted', async () => {
    const { app, repositories, admin } = await setup();
    // A second admin tries to demote the first; then the first is the only admin left.
    await admin.patch('/api/admin/users/2/role').send({ role: 'admin' }).expect(200);
    const second = request.agent(app);
    await second.post('/api/auth/login').send({ identifier: 'plain_player', password: 'Passw0rd!' }).expect(200);
    await second.patch('/api/admin/users/1/role').send({ role: 'player' }).expect(200);
    repositories.data.users[1].role = 'admin';
    repositories.data.users[0].role = 'player';
    // Only user 2 is admin now; user 2 cannot demote itself (own role) - and nobody else can.
    const res = await second.patch('/api/admin/users/2/role').send({ role: 'player' });
    expect(res.status).toBe(400);
  });

  test('admin can delete a score; players cannot', async () => {
    const { admin, player, repositories } = await setup();
    const { body } = await player.post('/api/games').send({ difficulty: 'normal' });
    repositories.data.sessions[0].startedAt = new Date(Date.now() - 120000);
    await player.post(`/api/games/${body.data.gameSessionId}/result`).send({
      outcome: 'destroyed', score: 500, waveReached: 1, wavesCleared: 0, enemiesDestroyed: 3, maxCombo: 1,
      shotsFired: 30, shotsHit: 5, abilitiesUsed: 0, bossDefeated: false,
    }).expect(201);
    const scoreId = repositories.data.scores[0].id;
    await player.delete(`/api/admin/scores/${scoreId}`).expect(403);
    await admin.delete(`/api/admin/scores/${scoreId}`).expect(200);
    expect(repositories.data.scores).toHaveLength(0);
    await admin.delete(`/api/admin/scores/${scoreId}`).expect(404);
  });
});

describe('Login as Admin and adding admins', () => {
  test('an admin can log in through /api/auth/admin-login', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/auth/admin-login').send({ identifier: 'chief_admin', password: 'Passw0rd!' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ username: 'chief_admin', role: 'admin' });
  });

  test('a player with the right password is refused admin login and gets no session', async () => {
    const { app } = await setup();
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/admin-login').send({ identifier: 'plain_player', password: 'Passw0rd!' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/admin access/);
    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.data.user).toBeNull();
  });

  test('wrong password gives the usual 401', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/auth/admin-login').send({ identifier: 'chief_admin', password: 'nope12345' });
    expect(res.status).toBe(401);
  });

  test('an admin can create a new admin account that can then log in as admin', async () => {
    const { app, admin, repositories } = await setup();
    const res = await admin.post('/api/admin/admins').send({ username: 'second_admin', email: 'second@example.com', password: 'Command3r', role: 'player' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ username: 'second_admin', role: 'admin' });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
    expect(repositories.data.users.find((u) => u.username === 'second_admin').passwordHash).not.toBe('Command3r');
    await request(app).post('/api/auth/admin-login').send({ identifier: 'second_admin', password: 'Command3r' }).expect(200);
  });

  test('new admin credentials are validated and duplicates rejected', async () => {
    const { admin } = await setup();
    const bad = await admin.post('/api/admin/admins').send({ username: 'x', email: 'nope', password: 'short' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.details).sort()).toEqual(['email', 'password', 'username']);
    const dup = await admin.post('/api/admin/admins').send({ username: 'plain_player', email: 'new@example.com', password: 'Passw0rd!' });
    expect(dup.status).toBe(409);
  });

  test('public registration can never create an admin', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/auth/register').send({ username: 'sneaky', email: 's@example.com', password: 'Passw0rd!', role: 'admin' });
    expect(res.body.data.user.role).toBe('player');
  });
});

describe('Admin changes a user\'s email and password', () => {
  test('new email and password take effect; the old password stops working', async () => {
    const { app, admin, repositories } = await setup();
    const res = await admin.patch('/api/admin/users/2/credentials').send({ email: 'New.Mail@Example.com', password: 'Fresh1234' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ emailChanged: true, passwordChanged: true, user: { id: 2, email: 'new.mail@example.com' } });
    expect(JSON.stringify(res.body)).not.toMatch(/Fresh1234|passwordHash/);
    expect(repositories.data.users[1].passwordHash).not.toBe('Fresh1234');
    await request(app).post('/api/auth/login').send({ identifier: 'plain_player', password: 'Passw0rd!' }).expect(401);
    await request(app).post('/api/auth/login').send({ identifier: 'new.mail@example.com', password: 'Fresh1234' }).expect(200);
    // The user is signed out everywhere, except the admin's own session.
    expect(repositories.data.endedSessions).toEqual([{ id: 2, keepSessionId: expect.any(String) }]);
  });

  test('email only leaves the password alone and signs nobody out', async () => {
    const { app, admin, repositories } = await setup();
    const res = await admin.patch('/api/admin/users/2/credentials').send({ email: 'only@example.com', password: '' });
    expect(res.body.data).toMatchObject({ emailChanged: true, passwordChanged: false });
    await request(app).post('/api/auth/login').send({ identifier: 'only@example.com', password: 'Passw0rd!' }).expect(200);
    expect(repositories.data.endedSessions).toEqual([]);
  });

  test.each([
    [2, {}, 400, 'new email or a new password'],
    [2, { email: 'not-an-email' }, 400, 'fix the highlighted'],
    [2, { password: 'short' }, 400, 'fix the highlighted'],
    [2, { email: 'chief_admin@example.com' }, 409, 'already registered'],
    [99, { password: 'Fresh1234' }, 404, 'not found'],
    ['abc', { password: 'Fresh1234' }, 400, 'positive integer'],
  ])('PATCH user %s credentials %o -> %i', async (id, body, status, message) => {
    const { admin } = await setup();
    const res = await admin.patch(`/api/admin/users/${id}/credentials`).send(body);
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(new RegExp(message, 'i'));
  });

  test('a player cannot change anyone\'s login details', async () => {
    const { player, repositories } = await setup();
    await player.patch('/api/admin/users/1/credentials').send({ password: 'Hijack123' }).expect(403);
    expect(repositories.data.users[0].email).toBe('chief_admin@example.com');
  });
});

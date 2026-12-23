/** Mobile-app sign-in that stays (refresh tokens) and self-service account deletion. */
import { bearer, bootApp, makeOrgWithEvent, makeUser, systemRoleId, TestCtx } from './helpers';

describe('Refresh tokens and account deletion (e2e)', () => {
  let ctx: TestCtx;
  const api = (p: string) => `/api/v1${p}`;
  beforeAll(async () => {
    ctx = await bootApp();
  });
  afterAll(() => ctx.app.close());

  const login = (identifier: string, keepSignedIn?: boolean) =>
    ctx.http().post(api('/auth/login')).send({ identifier, password: 'Password@123', ...(keepSignedIn === undefined ? {} : { keepSignedIn }) });
  const refresh = (refreshToken: string) => ctx.http().post(api('/auth/refresh')).send({ refreshToken });
  const me = (token: string) => ctx.http().get(api('/auth/me')).set('Authorization', `Bearer ${token}`);

  describe('refresh tokens', () => {
    it('are only handed out when asked for, and rotate on every use', async () => {
      const u = await makeUser(ctx.prisma);
      expect((await login(u.mobile)).body.refreshToken).toBeUndefined();
      const first = await login(u.mobile, true);
      expect(first.status).toBe(200);
      expect(typeof first.body.refreshToken).toBe('string');
      const r = await refresh(first.body.refreshToken);
      expect(r.status).toBe(200);
      expect(r.body.refreshToken).not.toBe(first.body.refreshToken);
      expect((await me(r.body.accessToken)).status).toBe(200);
      // Only the hash is stored.
      const rows = await ctx.prisma.refreshToken.findMany({ where: { userId: u.id } });
      expect(rows.some((x) => x.tokenHash === first.body.refreshToken)).toBe(false);
    });

    it('a used token presented again ends the whole sign-in', async () => {
      const u = await makeUser(ctx.prisma);
      const first = (await login(u.mobile, true)).body.refreshToken;
      const second = (await refresh(first)).body.refreshToken;
      const replay = await refresh(first);
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('REFRESH_INVALID');
      expect((await refresh(second)).status).toBe(401);
    });

    it('dies with sign-out, a password change or an expiry', async () => {
      const u = await makeUser(ctx.prisma);
      const a = (await login(u.mobile, true)).body.refreshToken;
      expect((await ctx.http().post(api('/auth/logout')).send({ refreshToken: a })).status).toBe(204);
      expect((await refresh(a)).status).toBe(401);

      const b = await login(u.mobile, true);
      await ctx.http().post(api('/auth/change-password')).set('Authorization', `Bearer ${b.body.accessToken}`)
        .send({ currentPassword: 'Password@123', newPassword: 'Password@123' });
      expect((await refresh(b.body.refreshToken)).status).toBe(401);

      const c = (await login(u.mobile, true)).body.refreshToken;
      await ctx.prisma.refreshToken.updateMany({ where: { userId: u.id, usedAt: null, revokedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await refresh(c)).status).toBe(401);
    });
  });

  describe('account deletion', () => {
    const check = (auth: string) => ctx.http().get(api('/auth/me/deletion-check')).set('Authorization', auth);
    const del = (auth: string, body: Record<string, unknown> = { password: 'Password@123', confirm: 'DELETE' }) =>
      ctx.http().post(api('/auth/me/delete')).set('Authorization', auth).send(body);

    it('needs the password and the word DELETE', async () => {
      const u = await makeUser(ctx.prisma);
      const auth = bearer(ctx, u);
      expect((await del(auth, { password: 'Password@123', confirm: 'yes' })).status).toBe(400);
      const wrong = await del(auth, { password: 'nope', confirm: 'DELETE' });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('WRONG_PASSWORD');
    });

    it('is refused for the only mandal admin and a super admin, until that is sorted', async () => {
      const { org, admin } = await makeOrgWithEvent(ctx.prisma);
      const auth = bearer(ctx, admin);
      const c = await check(auth);
      expect(c.body.canDelete).toBe(false);
      expect(c.body.blockers.map((b: { code: string }) => b.code)).toEqual(['ONLY_MANDAL_ADMIN']);
      const r = await del(auth);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('ACCOUNT_DELETE_BLOCKED');

      const second = await makeUser(ctx.prisma);
      await ctx.prisma.organizationMember.create({ data: { organizationId: org.id, userId: second.id, roleId: await systemRoleId(ctx.prisma, 'MANDAL_ADMIN') } });
      expect((await check(auth)).body).toEqual({ canDelete: true, blockers: [] });

      const sa = await makeUser(ctx.prisma, { isSuperAdmin: true });
      expect((await check(bearer(ctx, sa))).body.blockers[0].code).toBe('SUPER_ADMIN');
    });

    it('is refused while agent earnings are still due', async () => {
      const agent = await ctx.prisma.agent.create({ data: { name: 'Rakesh', phone: '9000000001', email: 'rakesh@test.dev', code: `AG${Date.now()}` } });
      const u = await makeUser(ctx.prisma);
      await ctx.prisma.user.update({ where: { id: u.id }, data: { agentId: agent.id } });
      await ctx.prisma.agentLedgerEntry.create({ data: { agentId: agent.id, type: 'EARNED', kind: 'COMMISSION', amountPaise: 50000 } });
      const c = await check(bearer(ctx, u));
      expect(c.body.blockers[0]).toMatchObject({ code: 'AGENT_DUE' });
      expect(c.body.blockers[0].message).toContain('₹500.00');
      await ctx.prisma.agentLedgerEntry.create({ data: { agentId: agent.id, type: 'PAID', kind: 'PAYOUT', amountPaise: 50000 } });
      expect((await del(bearer(ctx, u))).status).toBe(200);
      const a = await ctx.prisma.agent.findUniqueOrThrow({ where: { id: agent.id }, include: { ledger: true } });
      expect(a).toMatchObject({ name: 'Deleted agent', phone: '', email: '', status: 'SUSPENDED' });
      expect(a.ledger).toHaveLength(2);
    });

    it('removes the personal details, keeps the records, and frees the mobile number', async () => {
      const { org, event, admin } = await makeOrgWithEvent(ctx.prisma);
      const u = await makeUser(ctx.prisma, { name: 'Sunita Rao' });
      await ctx.prisma.organizationMember.create({ data: { organizationId: org.id, userId: u.id, roleId: await systemRoleId(ctx.prisma, 'TREASURER') } });
      const donation = await ctx.prisma.donation.create({
        data: { eventId: event.id, donorName: 'Mohan Lal', amount: '2500', method: 'CASH', paymentStatus: 'SUCCESS', createdById: u.id },
      });
      const keep = await login(u.mobile, true);
      const auth = bearer(ctx, u);

      expect((await del(auth)).status).toBe(200);

      const after = await ctx.prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      expect(after).toMatchObject({ name: 'Deleted user', email: null, status: 'DELETED', isSuperAdmin: false });
      expect(after.mobile).not.toBe(u.mobile);
      expect(after.deletedAt).not.toBeNull();
      expect(await ctx.prisma.refreshToken.count({ where: { userId: u.id } })).toBe(0);
      expect((await ctx.prisma.organizationMember.findFirstOrThrow({ where: { userId: u.id } })).status).toBe('INACTIVE');

      // The donation they recorded is untouched — donor details included — and now shows "Deleted user".
      const d = await ctx.prisma.donation.findUniqueOrThrow({ where: { id: donation.id }, include: { createdBy: true } });
      expect(d.donorName).toBe('Mohan Lal');
      expect(d.createdBy?.name).toBe('Deleted user');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'account.deleted', entityId: u.id } })).toBe(1);

      // Every way back in is closed.
      expect((await ctx.http().get(api('/auth/me')).set('Authorization', auth)).status).toBe(401);
      expect((await login(u.mobile)).status).toBe(401);
      expect((await refresh(keep.body.refreshToken)).status).toBe(401);
      const sa = await makeUser(ctx.prisma, { isSuperAdmin: true });
      const reenable = await ctx.http().patch(api(`/users/${u.id}`)).set('Authorization', bearer(ctx, sa)).send({ status: 'ACTIVE' });
      expect(reenable.status).toBe(409);
      expect(reenable.body.code).toBe('ACCOUNT_DELETED');

      // The mobile number can be used for a new account.
      const again = await ctx.http().post(api('/auth/register')).send({ name: 'Sunita Rao', mobile: u.mobile, email: `again-${u.id.slice(0, 6)}@test.dev`, password: 'Password@123' });
      expect(again.status).toBe(201);
      expect(admin).toBeDefined();
    });

    it('a blogger loses their contact details and their referral links stop', async () => {
      const { org, event } = await makeOrgWithEvent(ctx.prisma);
      const blogger = await ctx.prisma.blogger.create({ data: { name: 'Priya', email: 'priya@test.dev', phone: '9000000002', bio: 'Food', status: 'ACTIVE' } });
      const promo = await ctx.prisma.bloggerPromotion.create({ data: { bloggerId: blogger.id, eventId: event.id, organizationId: org.id, status: 'APPROVED', code: `PR${Date.now()}` } });
      const u = await makeUser(ctx.prisma);
      await ctx.prisma.user.update({ where: { id: u.id }, data: { bloggerId: blogger.id } });
      expect((await del(bearer(ctx, u))).status).toBe(200);
      expect(await ctx.prisma.blogger.findUniqueOrThrow({ where: { id: blogger.id } })).toMatchObject({ name: 'Deleted blogger', email: '', phone: '', bio: null, status: 'SUSPENDED' });
      expect((await ctx.prisma.bloggerPromotion.findUniqueOrThrow({ where: { id: promo.id } })).status).toBe('REVOKED');
    });
  });
});

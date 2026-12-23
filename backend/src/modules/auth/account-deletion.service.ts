import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestUser } from '../../common/auth/request-user';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

function formatPaise(paise: number) {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const DELETED_USER_NAME = 'Deleted user';
const REMOVED = 'Removed';

export interface DeletionBlocker {
  code: 'SUPER_ADMIN' | 'ONLY_MANDAL_ADMIN' | 'AGENT_DUE' | 'BLOGGER_DUE' | 'PARTNER_WALLET';
  message: string;
}

/**
 * Self-service account deletion (Apple 5.1.1(v), DPDP erasure).
 *
 * What goes: the person's name, mobile, email and password on the user row; their push
 * subscriptions, sign-in codes and refresh tokens; their access to every mandal and festival;
 * pending volunteer applications and mandal registrations; and — when no one else signs in
 * for it — the personal contact details on their agent / blogger / vendor / partner profile.
 *
 * What stays: every record they made or that names them by id (donations they recorded and the
 * 80G / Form 10BD records, tokens issued and scanned, expenses, audit rows, stall bookings,
 * ledger and payout rows). Those now show "Deleted user". Donors are not users, so donation
 * records keep the donor's own details.
 *
 * Refused while it would strand a mandal or money: a super admin, the only mandal admin of a
 * mandal, or an agent / blogger / partner profile that still has money due or in its wallet.
 */
@Injectable()
export class AccountDeletionService {
  constructor(private readonly prisma: PrismaService) {}

  async check(actor: RequestUser) {
    const blockers = await this.blockers(actor.id, this.prisma);
    return { canDelete: blockers.length === 0, blockers };
  }

  async delete(actor: RequestUser, password: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { passwordHash: true } });
    if (!(await bcrypt.compare(password, user.passwordHash))) {
      throw new BadRequestException({ statusCode: 400, message: 'Password is incorrect', code: 'WRONG_PASSWORD' });
    }
    await this.prisma.$transaction(async (tx) => {
      // Serialises with a concurrent delete / role change on this user.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id} FOR UPDATE`;
      const blockers = await this.blockers(actor.id, tx);
      if (blockers.length) {
        throw new ConflictException({ statusCode: 409, message: blockers[0].message, code: 'ACCOUNT_DELETE_BLOCKED', blockers });
      }
      await this.erase(actor.id, tx);
    });
    return { deleted: true };
  }

  private async blockers(userId: string, db: Db): Promise<DeletionBlocker[]> {
    const u = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { isSuperAdmin: true, agentId: true, bloggerId: true, partnerId: true },
    });
    const out: DeletionBlocker[] = [];
    if (u.isSuperAdmin) {
      out.push({ code: 'SUPER_ADMIN', message: 'Super admin accounts can’t be deleted. Ask another super admin to remove your super-admin access first.' });
    }

    const adminOf = await db.organizationMember.findMany({
      where: { userId, status: 'ACTIVE', role: { key: 'MANDAL_ADMIN' } },
      select: { organizationId: true, organization: { select: { name: true } } },
    });
    for (const m of adminOf) {
      const others = await db.organizationMember.count({
        where: { organizationId: m.organizationId, status: 'ACTIVE', role: { key: 'MANDAL_ADMIN' }, userId: { not: userId }, user: { status: 'ACTIVE' } },
      });
      if (others === 0) {
        out.push({ code: 'ONLY_MANDAL_ADMIN', message: `You are the only mandal admin of ${m.organization.name}. Make someone else a mandal admin first.` });
      }
    }

    if (u.agentId && !(await this.othersSignIn(db, userId, { agentId: u.agentId }))) {
      const due = await this.agentDue(db, u.agentId);
      if (due > 0) out.push({ code: 'AGENT_DUE', message: `${formatPaise(due)} in agent earnings is still due to you. Ask Parvsetu to pay it out first.` });
    }
    if (u.bloggerId && !(await this.othersSignIn(db, userId, { bloggerId: u.bloggerId }))) {
      const due = await this.bloggerDue(db, u.bloggerId);
      if (due > 0) out.push({ code: 'BLOGGER_DUE', message: `${formatPaise(due)} in referral commission is still due to you. Ask Parvsetu to pay it out first.` });
    }
    if (u.partnerId && !(await this.othersSignIn(db, userId, { partnerId: u.partnerId }))) {
      const p = await db.partner.findUniqueOrThrow({ where: { id: u.partnerId }, select: { walletBalancePaise: true } });
      if (p.walletBalancePaise > 0) out.push({ code: 'PARTNER_WALLET', message: `Your brand wallet still holds ${formatPaise(p.walletBalancePaise)}. Ask Parvsetu to refund or use it first.` });
    }
    return out;
  }

  /** Another active login still uses this agent / blogger / vendor / partner profile. */
  private othersSignIn(db: Db, userId: string, link: Prisma.UserWhereInput) {
    return db.user.count({ where: { ...link, id: { not: userId }, status: 'ACTIVE' } }).then((n) => n > 0);
  }

  private async agentDue(db: Db, agentId: string) {
    const g = await db.agentLedgerEntry.groupBy({ by: ['type'], where: { agentId }, _sum: { amountPaise: true } });
    const sum = (t: string) => g.find((x) => x.type === t)?._sum.amountPaise ?? 0;
    return sum('EARNED') - sum('REVERSED') - sum('PAID');
  }

  private async bloggerDue(db: Db, bloggerId: string) {
    const g = await db.referralLedgerEntry.groupBy({ by: ['type'], where: { bloggerId }, _sum: { amountPaise: true } });
    const sum = (t: string) => g.find((x) => x.type === t)?._sum.amountPaise ?? 0;
    return sum('EARNED') - sum('REVERSED') - sum('PAID');
  }

  private async erase(userId: string, tx: Tx) {
    const now = new Date();
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { agentId: true, bloggerId: true, vendorId: true, partnerId: true } });

    // Access.
    await tx.organizationMember.updateMany({ where: { userId }, data: { status: 'INACTIVE' } });
    await tx.eventAssignment.updateMany({ where: { userId }, data: { status: 'INACTIVE' } });
    await tx.volunteerApplication.updateMany({
      where: { userId, status: 'PENDING' },
      data: { status: 'REJECTED', reviewNote: 'Withdrawn: account deleted', reviewedAt: now },
    });

    // Mandal registrations: open ones are withdrawn; every one loses the applicant's contact details.
    await tx.mandalRegistration.updateMany({
      where: { applicantUserId: userId, status: { in: ['PENDING_VERIFICATION', 'PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
      data: { status: 'REJECTED', reviewNote: 'Withdrawn: account deleted', reviewedAt: now },
    });
    await tx.mandalRegistration.updateMany({
      where: { applicantUserId: userId },
      data: { contactName: DELETED_USER_NAME, contactMobile: '', contactEmail: '' },
    });

    // Profiles nobody else signs in for: personal details out, profile switched off, money rows kept.
    if (u.agentId && !(await this.othersSignIn(tx, userId, { agentId: u.agentId }))) {
      await tx.agent.update({ where: { id: u.agentId }, data: { name: 'Deleted agent', phone: '', email: '', status: 'SUSPENDED' } });
    }
    if (u.bloggerId && !(await this.othersSignIn(tx, userId, { bloggerId: u.bloggerId }))) {
      await tx.blogger.update({
        where: { id: u.bloggerId },
        data: {
          name: 'Deleted blogger', email: '', phone: '', city: null, bio: null, youtubeUrl: null,
          instagramHandle: null, blogUrl: null, audience: null, status: 'SUSPENDED',
        },
      });
      // Referral links stop earning.
      await tx.bloggerPromotion.updateMany({
        where: { bloggerId: u.bloggerId, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'REVOKED', reviewNote: 'Blogger account deleted', reviewedAt: now },
      });
    }
    // Vendor / partner: the business name and GSTIN stay (they're on invoices); the person's contact goes.
    if (u.vendorId && !(await this.othersSignIn(tx, userId, { vendorId: u.vendorId }))) {
      await tx.vendor.update({
        where: { id: u.vendorId },
        data: { contactName: REMOVED, contactEmail: '', contactPhone: '', status: 'SUSPENDED', statusNote: 'Account deleted by the vendor' },
      });
    }
    if (u.partnerId && !(await this.othersSignIn(tx, userId, { partnerId: u.partnerId }))) {
      await tx.partner.update({ where: { id: u.partnerId }, data: { contactName: REMOVED, contactEmail: '', contactPhone: '', status: 'SUSPENDED' } });
    }

    // Sign-in material and device links.
    await tx.pushSubscription.deleteMany({ where: { userId } });
    await tx.emailOtp.deleteMany({ where: { userId } });
    await tx.passwordSetupToken.deleteMany({ where: { userId } });
    await tx.refreshToken.deleteMany({ where: { userId } });

    // The user row stays so every record pointing at it still resolves — as "Deleted user".
    await tx.user.update({
      where: { id: userId },
      data: {
        name: DELETED_USER_NAME,
        mobile: `deleted-${userId}`,
        email: null,
        emailVerifiedAt: null,
        // Not a bcrypt hash, so no password ever matches it.
        passwordHash: '!deleted',
        isSuperAdmin: false,
        status: 'DELETED',
        deletedAt: now,
        tokenVersion: { increment: 1 },
      },
    });
    await tx.auditLog.create({
      data: { actorId: userId, action: 'account.deleted', entityType: 'User', entityId: userId, after: { deletedAt: now.toISOString() } },
    });
  }
}

import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

type Db = Prisma.TransactionClient | PrismaService;

/** Days a refresh token lives; every use hands out a new one with a fresh window. */
export function refreshTokenTtlDays() {
  const n = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

export function hashRefreshToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

const SESSION_EXPIRED = { statusCode: 401, message: 'Session expired. Please log in again.', code: 'REFRESH_INVALID' };

/**
 * Refresh tokens for the mobile app (the website keeps its 12-hour access token).
 * Opaque random strings; only their SHA-256 is stored. Rotation: each use marks the
 * row used and issues its successor in the same family. A used token presented
 * again means it was copied, so the whole family is revoked.
 */
@Injectable()
export class RefreshTokenService {
  constructor(private readonly prisma: PrismaService) {}

  async issue(userId: string, tokenVersion: number, familyId: string = randomUUID(), db: Db = this.prisma) {
    const token = randomBytes(32).toString('base64url');
    const row = await db.refreshToken.create({
      data: {
        userId, tokenVersion, familyId, tokenHash: hashRefreshToken(token),
        expiresAt: new Date(Date.now() + refreshTokenTtlDays() * 86_400_000),
      },
      select: { id: true, expiresAt: true },
    });
    return { refreshToken: token, refreshTokenExpiresAt: row.expiresAt, id: row.id };
  }

  /** Swaps a live refresh token for a new one; returns the user it belongs to. */
  async rotate(token: string) {
    const tokenHash = hashRefreshToken(token);
    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: { select: { id: true, name: true, status: true, tokenVersion: true, isSuperAdmin: true, partnerId: true, agentId: true, vendorId: true, bloggerId: true } } },
      });
      if (!row) return null;
      if (row.usedAt || row.revokedAt) {
        // Replayed: someone else has (had) this token. End every session of this sign-in.
        if (!row.revokedAt) await tx.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
        return { reused: true as const };
      }
      const u = row.user;
      if (row.expiresAt <= new Date() || u.status !== 'ACTIVE' || u.tokenVersion !== row.tokenVersion) return null;
      // Claim the row: a concurrent rotate of the same token loses here.
      const claimed = await tx.refreshToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
      if (claimed.count === 0) return { reused: true as const };
      const next = await this.issue(u.id, u.tokenVersion, row.familyId, tx);
      await tx.refreshToken.update({ where: { id: row.id }, data: { replacedById: next.id } });
      return { reused: false as const, user: u, refreshToken: next.refreshToken, refreshTokenExpiresAt: next.refreshTokenExpiresAt };
    });
    if (!result || result.reused) throw new UnauthorizedException(SESSION_EXPIRED);
    return result;
  }

  /** Signs this device out: revokes the token's family. Unknown tokens are ignored. */
  async revoke(token: string) {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hashRefreshToken(token) }, select: { familyId: true } });
    if (row) await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}

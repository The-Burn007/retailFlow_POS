import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from './firebase-admin.ts';
import { hashOpaqueToken, SESSION_TOKEN_PREFIX } from './crypto.ts';
import { hasPermission, type Permission } from '../shared/permissions.ts';
import type { SessionInfo, StaffMember, StaffRole } from '../shared/types.ts';
import * as defaultRepos from '../db/repositories.ts';

declare module 'fastify' {
  interface FastifyRequest {
    authToken?: DecodedIdToken;
    staffUser?: StaffMember;
    sessionInfo?: SessionInfo;
    sessionTokenHash?: string;
  }
}

export interface AuthGuardDeps {
  findSessionByTokenHash: typeof defaultRepos.findSessionByTokenHash;
  syncAuthenticatedStaff: typeof defaultRepos.syncAuthenticatedStaff;
  recordActivityLog: typeof defaultRepos.recordActivityLog;
  verifyFirebaseToken?: (token: string) => Promise<DecodedIdToken>;
}

export function createAuthGuards(deps: AuthGuardDeps) {
  const verifyFirebaseToken =
    deps.verifyFirebaseToken ?? ((token: string) => adminAuth.verifyIdToken(token));

  const buildRequireAuth = (options: { allowPendingPasswordChange: boolean }) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const authHeader = request.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        await reply.code(401).send({
          error: 'Unauthorized: Missing bearer token',
          code: 'AUTH_REQUIRED',
        });
        return;
      }

      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        await reply.code(401).send({
          error: 'Unauthorized: Empty bearer token',
          code: 'AUTH_REQUIRED',
        });
        return;
      }

      // 1. Server-managed RetailFlow password session token
      if (token.startsWith(SESSION_TOKEN_PREFIX)) {
        try {
          const tokenHash = hashOpaqueToken(token);
          const found = await deps.findSessionByTokenHash(tokenHash);
          if (!found) {
            await reply.code(401).send({
              error: 'Unauthorized: Invalid session',
              code: 'INVALID_SESSION',
            });
            return;
          }
          if (found.revoked) {
            await reply.code(401).send({
              error: 'Session has been signed out or revoked',
              code: 'SESSION_REVOKED',
            });
            return;
          }
          if (found.expired) {
            await reply.code(401).send({
              error: 'Session expired. Please sign in again.',
              code: 'SESSION_EXPIRED',
            });
            return;
          }
          if (!found.staff.isActive) {
            await reply.code(403).send({
              error: 'Forbidden: Staff account has been deactivated',
              code: 'ACCOUNT_DEACTIVATED',
            });
            return;
          }
          if (!options.allowPendingPasswordChange && found.staff.mustChangePassword) {
            await reply.code(403).send({
              error: 'Password change required before accessing this operation.',
              code: 'PASSWORD_CHANGE_REQUIRED',
            });
            return;
          }

          request.staffUser = found.staff;
          request.sessionInfo = found.session;
          request.sessionTokenHash = tokenHash;
          return;
        } catch (error) {
          console.error('Staff session verification failed:', error);
          await reply.code(401).send({
            error: 'Unauthorized: Unable to verify session',
            code: 'INVALID_SESSION',
          });
          return;
        }
      }

      // 2. Firebase Google Sign-In ID token (not password-authenticated)
      try {
        const decoded = await verifyFirebaseToken(token);
        request.authToken = decoded;

        const email = decoded.email ?? '';
        const displayName =
          typeof decoded.name === 'string' && decoded.name.trim().length > 0
            ? decoded.name.trim()
            : email.split('@')[0] || 'Staff';

        const staff = await deps.syncAuthenticatedStaff({
          uid: decoded.uid,
          email,
          displayName,
        });

        if (!staff) {
          await reply.code(403).send({
            error:
              'Forbidden: Staff account must be created by the shop owner before signing in.',
            code: 'STAFF_NOT_PROVISIONED',
          });
          return;
        }

        if (!staff.isActive) {
          await reply.code(403).send({
            error: 'Forbidden: Staff account has been deactivated',
            code: 'ACCOUNT_DEACTIVATED',
          });
          return;
        }

        if (!options.allowPendingPasswordChange && staff.mustChangePassword) {
          await reply.code(403).send({
            error: 'Password change required before accessing this operation.',
            code: 'PASSWORD_CHANGE_REQUIRED',
          });
          return;
        }

        request.staffUser = staff;
      } catch (error) {
        console.error('Firebase token verification failed:', error);
        await reply.code(401).send({
          error: 'Unauthorized: Invalid authentication token',
          code: 'INVALID_TOKEN',
        });
      }
    };
  };

  const requireAuth = buildRequireAuth({ allowPendingPasswordChange: false });
  const requireAuthAllowPasswordChange = buildRequireAuth({ allowPendingPasswordChange: true });

  const requirePermission = (permission: Permission) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const staff = request.staffUser;
      if (!staff) {
        await reply.code(401).send({
          error: 'Unauthorized: Sign-in required',
          code: 'AUTH_REQUIRED',
        });
        return;
      }

      if (!hasPermission(staff.role, permission)) {
        await deps.recordActivityLog({
          shopId: staff.shopId,
          actorStaffId: staff.id,
          actorEmail: staff.email,
          actorRole: staff.role,
          action: 'permission.denied',
          targetType: 'route',
          targetId: `${request.method} ${request.url}`,
          metadata: { requiredPermission: permission },
          ipAddress: request.ip,
        });

        await reply.code(403).send({
          error: 'Forbidden: Insufficient role permissions for this action',
          code: 'PERMISSION_DENIED',
          requiredPermission: permission,
          currentRole: staff.role,
        });
      }
    };
  };

  const requireRole = (allowedRoles: readonly StaffRole[]) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const role = request.staffUser?.role;
      if (!role || !allowedRoles.includes(role)) {
        await reply.code(403).send({
          error: 'Forbidden: Insufficient permissions',
          code: 'PERMISSION_DENIED',
          currentRole: role ?? null,
        });
      }
    };
  };

  return { requireAuth, requireAuthAllowPasswordChange, requirePermission, requireRole };
}

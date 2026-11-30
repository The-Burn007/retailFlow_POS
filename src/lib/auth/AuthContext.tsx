import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../firebase.ts';
import {
  ApiError,
  apiClient,
  type OwnerSetupPayload,
  type StaffLoginPayload,
} from '../api.ts';
import {
  getPermissionsForRole,
  hasPermission,
  type Permission,
} from '../../shared/permissions.ts';
import type { SessionInfo, ShopProfile, StaffMember } from '../../shared/types.ts';
import { indexedDbStorageAdapter } from '../offline/indexeddb-adapter.ts';

export type SessionNoticeReason = 'expired' | 'revoked' | 'deactivated' | null;

interface AuthContextValue {
  firebaseUser: User | null;
  staff: StaffMember | null;
  shop: ShopProfile | null;
  sessionInfo: SessionInfo | null;
  permissions: Permission[];
  isAuthenticated: boolean;
  authMode: 'session' | 'firebase' | null;
  requiresOwnerSetup: boolean;
  setupChecked: boolean;
  loading: boolean;
  signingIn: boolean;
  authError: string | null;
  sessionNotice: SessionNoticeReason;
  can: (permission: Permission) => boolean;
  setupFirstOwner: (payload: OwnerSetupPayload) => Promise<void>;
  loginWithPassword: (payload: StaffLoginPayload) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  getToken: () => Promise<string | null>;
  refreshProfile: () => Promise<void>;
  refreshSetupStatus: () => Promise<void>;
  handleApiAuthError: (error: unknown) => boolean;
  clearAuthNotices: () => void;
  setShopLocal: (next: ShopProfile) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  // Bearer session tokens are kept strictly in React memory (never localStorage/sessionStorage).
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const sessionTokenRef = useRef<string | null>(null);

  const [staff, setStaff] = useState<StaffMember | null>(null);
  const [shop, setShop] = useState<ShopProfile | null>(null);
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [requiresOwnerSetup, setRequiresOwnerSetup] = useState(false);
  const [setupChecked, setSetupChecked] = useState(false);

  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<SessionNoticeReason>(null);

  const setInMemoryToken = useCallback((token: string | null) => {
    sessionTokenRef.current = token;
    setSessionToken(token);
  }, []);

  const loadCachedShop = useCallback(async () => {
    try {
      const cached = await indexedDbStorageAdapter.getCachedShop();
      if (cached) {
        setShop(cached);
      }
    } catch {
      // Ignore IndexedDB unavailability in private mode
    }
  }, []);

  const refreshSetupStatus = useCallback(async () => {
    try {
      const status = await apiClient.getSetupStatus();
      setRequiresOwnerSetup(status.requiresOwnerSetup);
    } catch {
      // Leave previous state if offline
    } finally {
      setSetupChecked(true);
    }
  }, []);

  useEffect(() => {
    void refreshSetupStatus();
  }, [refreshSetupStatus]);

  const clearSessionState = useCallback(
    (reason: SessionNoticeReason) => {
      setInMemoryToken(null);
      setSessionInfo(null);
      setStaff(null);
      setPermissions([]);
      setSessionNotice(reason);
    },
    [setInMemoryToken]
  );

  const handleApiAuthError = useCallback(
    (error: unknown): boolean => {
      if (!(error instanceof ApiError)) return false;
      if (error.status === 401 && error.code === 'SESSION_EXPIRED') {
        clearSessionState('expired');
        return true;
      }
      if (error.status === 401 && error.code === 'SESSION_REVOKED') {
        clearSessionState('revoked');
        return true;
      }
      if (error.status === 403 && error.code === 'ACCOUNT_DEACTIVATED') {
        clearSessionState('deactivated');
        if (auth.currentUser) {
          void signOut(auth);
        }
        return true;
      }
      return false;
    },
    [clearSessionState]
  );

  // Enforce client-side countdown aligned with server-enforced session TTL
  useEffect(() => {
    if (!sessionToken || !sessionInfo?.expiresAt) return;
    const msRemaining = new Date(sessionInfo.expiresAt).getTime() - Date.now();
    if (msRemaining <= 0) {
      clearSessionState('expired');
      return;
    }
    const timer = window.setTimeout(() => {
      clearSessionState('expired');
    }, msRemaining);
    return () => window.clearTimeout(timer);
  }, [sessionToken, sessionInfo, clearSessionState]);

  const syncProfileWithToken = useCallback(
    async (token: string) => {
      try {
        const response = await apiClient.getMe(token);
        setStaff(response.staff);
        setShop(response.shop);
        setSessionInfo(response.session);
        setPermissions(response.permissions);
        setRequiresOwnerSetup(false);
        await indexedDbStorageAdapter.saveCachedShop(response.shop).catch(() => {});
      } catch (error) {
        if (!handleApiAuthError(error)) {
          console.error('Failed to sync authenticated profile:', error);
          await loadCachedShop();
        }
      }
    },
    [handleApiAuthError, loadCachedShop]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        try {
          const token = await user.getIdToken();
          await syncProfileWithToken(token);
        } catch {
          await loadCachedShop();
        }
      } else if (!sessionTokenRef.current) {
        setStaff(null);
        setSessionInfo(null);
        setPermissions([]);
        await loadCachedShop();
      }
      setLoading(false);
    });
    return unsubscribe;
  }, [loadCachedShop, syncProfileWithToken]);

  const setupFirstOwner = useCallback(
    async (payload: OwnerSetupPayload) => {
      setSigningIn(true);
      setAuthError(null);
      setSessionNotice(null);
      try {
        const res = await apiClient.setupOwner(payload);
        setInMemoryToken(res.token);
        setStaff(res.staff);
        setShop(res.shop);
        setSessionInfo(res.session);
        setPermissions(res.permissions);
        setRequiresOwnerSetup(false);
        await indexedDbStorageAdapter.saveCachedShop(res.shop).catch(() => {});
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to complete owner setup.';
        setAuthError(message);
        throw error;
      } finally {
        setSigningIn(false);
      }
    },
    [setInMemoryToken]
  );

  const loginWithPassword = useCallback(
    async (payload: StaffLoginPayload) => {
      setSigningIn(true);
      setAuthError(null);
      setSessionNotice(null);
      try {
        const res = await apiClient.login(payload);
        setInMemoryToken(res.token);
        setStaff(res.staff);
        setShop(res.shop);
        setSessionInfo(res.session);
        setPermissions(res.permissions);
        setRequiresOwnerSetup(false);
        await indexedDbStorageAdapter.saveCachedShop(res.shop).catch(() => {});
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Sign-in failed.';
        setAuthError(message);
        throw error;
      } finally {
        setSigningIn(false);
      }
    },
    [setInMemoryToken]
  );

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    setSessionNotice(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (error) {
      console.error('Google sign-in failed:', error);
      setAuthError('auth_failed');
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    const activeSessionToken = sessionTokenRef.current;
    if (activeSessionToken) {
      try {
        await apiClient.logout(activeSessionToken);
      } catch {
        // Ignore network failure during logout; always clear local state
      }
    }
    if (auth.currentUser) {
      await signOut(auth);
    }
    setInMemoryToken(null);
    setSessionInfo(null);
    setStaff(null);
    setPermissions([]);
    setAuthError(null);
    setSessionNotice(null);
  }, [setInMemoryToken]);

  const getToken = useCallback(async (): Promise<string | null> => {
    if (sessionTokenRef.current) {
      return sessionTokenRef.current;
    }
    if (auth.currentUser) {
      return auth.currentUser.getIdToken();
    }
    return null;
  }, []);

  const refreshProfile = useCallback(async () => {
    const token = await getToken();
    if (token) {
      await syncProfileWithToken(token);
    }
  }, [getToken, syncProfileWithToken]);

  const clearAuthNotices = useCallback(() => {
    setAuthError(null);
    setSessionNotice(null);
  }, []);

  const setShopLocal = useCallback((next: ShopProfile) => {
    setShop(next);
    indexedDbStorageAdapter.saveCachedShop(next).catch(() => {});
  }, []);

  const authMode: 'session' | 'firebase' | null = sessionToken
    ? 'session'
    : firebaseUser
      ? 'firebase'
      : null;

  const isAuthenticated = Boolean(staff && authMode);

  const can = useCallback(
    (permission: Permission): boolean => {
      if (!staff) return false;
      if (permissions.length > 0) {
        return permissions.includes(permission);
      }
      return hasPermission(staff.role, permission);
    },
    [staff, permissions]
  );

  const effectivePermissions = useMemo<Permission[]>(() => {
    if (permissions.length > 0) return permissions;
    if (staff) return getPermissionsForRole(staff.role);
    return [];
  }, [permissions, staff]);

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      staff,
      shop,
      sessionInfo,
      permissions: effectivePermissions,
      isAuthenticated,
      authMode,
      requiresOwnerSetup,
      setupChecked,
      loading,
      signingIn,
      authError,
      sessionNotice,
      can,
      setupFirstOwner,
      loginWithPassword,
      signInWithGoogle,
      logout,
      getToken,
      refreshProfile,
      refreshSetupStatus,
      handleApiAuthError,
      clearAuthNotices,
      setShopLocal,
    }),
    [
      firebaseUser,
      staff,
      shop,
      sessionInfo,
      effectivePermissions,
      isAuthenticated,
      authMode,
      requiresOwnerSetup,
      setupChecked,
      loading,
      signingIn,
      authError,
      sessionNotice,
      can,
      setupFirstOwner,
      loginWithPassword,
      signInWithGoogle,
      logout,
      getToken,
      refreshProfile,
      refreshSetupStatus,
      handleApiAuthError,
      clearAuthNotices,
      setShopLocal,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

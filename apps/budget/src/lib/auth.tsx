import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { can } from '@mqi/shared';
import type { SessionUser, WhoAmI } from '@mqi/shared';
import { AUTH_LOST, ApiCallError, api, getCachedUser, getSession, setCachedUser, setSession } from './api';

type Status = 'loading' | 'signedOut' | 'signedIn' | 'noAccess' | 'mustChange';

interface Auth {
  status: Status;
  user: SessionUser | null;
  signIn(email: string, password: string, remember: boolean): Promise<void>;
  signOut(): void;
}

const Ctx = createContext<Auth | null>(null);

/** W133: Zonal and Regional Operations get in too, to the shortlist review only. */
const siteAccess = (role: SessionUser['role']) => can(role, 'budget') || can(role, 'opsReview');

/** Same accounts as the survey app. Only Cost Managers and Admins get past the sign-in. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>(getSession() ? 'loading' : 'signedOut');
  const [user, setUser] = useState<SessionUser | null>(null);

  const accept = useCallback((w: WhoAmI, remember?: boolean) => {
    setSession(w.sessionToken, remember);
    setCachedUser(w);
    setUser(w.user);
    setStatus(w.mustChangePassword ? 'mustChange' : siteAccess(w.user.role) ? 'signedIn' : 'noAccess');
  }, []);

  useEffect(() => {
    if (!getSession()) return;
    api<WhoAmI>('auth.whoami')
      .then(accept)
      .catch((e: unknown) => {
        // W132: no connection is no reason to sign out: the last answer is used until the server is reached.
        const cached = getCachedUser<WhoAmI>();
        if (e instanceof ApiCallError && e.code === 'NETWORK' && cached) {
          setUser(cached.user);
          setStatus(cached.mustChangePassword ? 'mustChange' : siteAccess(cached.user.role) ? 'signedIn' : 'noAccess');
          return;
        }
        setSession(null);
        setStatus('signedOut');
      });
  }, [accept]);

  useEffect(() => {
    const lost = () => {
      setSession(null);
      setUser(null);
      setStatus('signedOut');
    };
    window.addEventListener(AUTH_LOST, lost);
    return () => window.removeEventListener(AUTH_LOST, lost);
  }, []);

  const value: Auth = {
    status,
    user,
    async signIn(email, password, remember) {
      accept(await api<WhoAmI>('auth.login', { email, password }), remember);
    },
    signOut() {
      setSession(null);
      setUser(null);
      setStatus('signedOut');
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): Auth {
  const a = useContext(Ctx);
  if (!a) throw new Error('useAuth outside AuthProvider');
  return a;
}

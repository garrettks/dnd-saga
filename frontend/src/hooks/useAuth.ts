'use client';

import { useEffect, useRef, useState } from 'react';
import { setToken, auth } from '@/lib/api';
import { useDndStore } from '@/store';

const TOKEN_KEY = 'dnd_token';
const BYPASS = process.env.NEXT_PUBLIC_AUTH_BYPASS === 'true';
const LOCAL_AUTH = process.env.NEXT_PUBLIC_AUTH_PROVIDER === 'local';

// Lazily configure Amplify only once and only when using Cognito
let amplifyConfigured = false;
function ensureAmplify() {
  if (amplifyConfigured || BYPASS || LOCAL_AUTH) return;
  amplifyConfigured = true;
  // Dynamic import keeps Amplify out of the bundle when not using Cognito
  import('aws-amplify').then(({ Amplify }) => {
    Amplify.configure({
      Auth: {
        Cognito: {
          userPoolId: process.env.NEXT_PUBLIC_USER_POOL_ID ?? '',
          userPoolClientId: process.env.NEXT_PUBLIC_USER_POOL_CLIENT_ID ?? '',
          loginWith: { email: true },
        },
      },
    });
  });
}

export interface UseAuthReturn {
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => Promise<void>;
  isRestoring: boolean;
  error: string | null;
  isLoading: boolean;
}

export function useAuth(): UseAuthReturn {
  const [isRestoring, setIsRestoring] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restored = useRef(false);

  // Session restore on mount
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;

    ensureAmplify();

    async function restore() {
      try {
        const token = localStorage.getItem(TOKEN_KEY);
        if (!token) return;
        setToken(token);
        const user = await auth.me();
        useDndStore.getState().setUser(user, token);
      } catch {
        localStorage.removeItem(TOKEN_KEY);
        setToken(null);
        useDndStore.getState().clearUser();
      } finally {
        setIsRestoring(false);
      }
    }

    restore();
  }, []);

  // Ensure isRestoring eventually resolves even if effect fires with existing ref
  useEffect(() => {
    const t = setTimeout(() => setIsRestoring(false), 5000);
    return () => clearTimeout(t);
  }, []);

  const signIn = async (email: string, password: string): Promise<void> => {
    setIsLoading(true);
    setError(null);
    try {
      if (BYPASS) {
        const token = 'dev-bypass-token';
        localStorage.setItem(TOKEN_KEY, token);
        setToken(token);
        const user = await auth.me();
        useDndStore.getState().setUser(user, token);
        return;
      }

      if (LOCAL_AUTH) {
        const { token, user } = await auth.localLogin({ email, password });
        localStorage.setItem(TOKEN_KEY, token);
        setToken(token);
        useDndStore.getState().setUser(user, token);
        return;
      }

      // Cognito path
      const { signIn: amplifySignIn, fetchAuthSession } = await import('aws-amplify/auth');
      await amplifySignIn({ username: email, password });
      const session = await fetchAuthSession();
      const idToken = session.tokens?.idToken?.toString();
      if (!idToken) throw new Error('No ID token returned from Cognito');
      localStorage.setItem(TOKEN_KEY, idToken);
      setToken(idToken);
      const user = await auth.me();
      useDndStore.getState().setUser(user, idToken);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign in failed';
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const signUp = async (email: string, password: string, displayName: string): Promise<void> => {
    setIsLoading(true);
    setError(null);
    try {
      if (BYPASS) {
        await signIn(email, password);
        return;
      }

      if (LOCAL_AUTH) {
        const { token, user } = await auth.localRegister({ email, password, displayName });
        localStorage.setItem(TOKEN_KEY, token);
        setToken(token);
        useDndStore.getState().setUser(user, token);
        return;
      }

      // Cognito path
      const { signUp: amplifySignUp, signIn: amplifySignIn, fetchAuthSession } = await import('aws-amplify/auth');
      await amplifySignUp({
        username: email,
        password,
        options: {
          userAttributes: {
            email,
            name: displayName,
          },
        },
      });
      // Auto sign-in after successful sign-up (assumes auto-confirm or pre-existing confirmation)
      await amplifySignIn({ username: email, password });
      const session = await fetchAuthSession();
      const idToken = session.tokens?.idToken?.toString();
      if (!idToken) throw new Error('No ID token returned from Cognito');
      localStorage.setItem(TOKEN_KEY, idToken);
      setToken(idToken);
      const user = await auth.me();
      useDndStore.getState().setUser(user, idToken);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign up failed';
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const signOut = async (): Promise<void> => {
    setIsLoading(true);
    setError(null);
    try {
      localStorage.removeItem(TOKEN_KEY);
      setToken(null);
      useDndStore.getState().clearUser();
      if (!BYPASS && !LOCAL_AUTH) {
        const { signOut: amplifySignOut } = await import('aws-amplify/auth');
        await amplifySignOut();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign out failed';
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  return { signIn, signUp, signOut, isRestoring, error, isLoading };
}

'use client';

import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';

type Mode = 'signin' | 'signup';

const inputClass =
  'w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function AuthPage() {
  const router = useRouter();
  const { signIn, signUp, isLoading, error } = useAuth();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      if (mode === 'signin') {
        await signIn(email, password);
      } else {
        await signUp(email, password, displayName);
      }
      router.push('/');
    } catch {
      // error is already captured in the hook state
    }
  }

  function toggleMode() {
    setMode((prev) => (prev === 'signin' ? 'signup' : 'signin'));
  }

  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full" style={{ maxWidth: 400 }}>
        {/* Brand heading */}
        <div className="text-center mb-6">
          <h1 className="font-display text-3xl font-bold tracking-wide text-foreground">
            D&amp;D Saga
          </h1>
        </div>

        <Card>
          <CardHeader className="pb-2">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={mode + '-header'}
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={{ duration: 0.18 }}
              >
                <CardTitle className="text-xl">
                  {mode === 'signin' ? 'Sign in' : 'Create account'}
                </CardTitle>
                <CardDescription>
                  {mode === 'signin'
                    ? 'Welcome back, adventurer.'
                    : 'Begin your campaign.'}
                </CardDescription>
              </motion.div>
            </AnimatePresence>
          </CardHeader>

          <CardContent>
            <form onSubmit={handleSubmit} noValidate>
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={mode}
                  initial={{ opacity: 0, x: mode === 'signup' ? 24 : -24 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: mode === 'signup' ? -24 : 24 }}
                  transition={{ duration: 0.22 }}
                  className="flex flex-col gap-4"
                >
                  {mode === 'signup' && (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="displayName" className="text-sm font-medium text-foreground">
                        Display name
                      </label>
                      <input
                        id="displayName"
                        type="text"
                        autoComplete="nickname"
                        required
                        disabled={isLoading}
                        placeholder="Aragorn"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="email" className="text-sm font-medium text-foreground">
                      Email
                    </label>
                    <input
                      id="email"
                      type="email"
                      autoComplete="email"
                      required
                      disabled={isLoading}
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="password" className="text-sm font-medium text-foreground">
                      Password
                    </label>
                    <input
                      id="password"
                      type="password"
                      autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                      required
                      disabled={isLoading}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  {error && (
                    <p className="text-sm text-destructive" role="alert">
                      {error}
                    </p>
                  )}

                  <Button type="submit" disabled={isLoading} className="w-full mt-1">
                    {isLoading ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        {mode === 'signin' ? 'Signing in…' : 'Creating account…'}
                      </>
                    ) : mode === 'signin' ? (
                      'Sign in'
                    ) : (
                      'Create account'
                    )}
                  </Button>
                </motion.div>
              </AnimatePresence>
            </form>

            <p className="mt-5 text-center text-sm text-muted-foreground">
              {mode === 'signin' ? (
                <>
                  No account?{' '}
                  <button
                    type="button"
                    onClick={toggleMode}
                    className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                  >
                    Sign up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={toggleMode}
                    className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                  >
                    Sign in
                  </button>
                </>
              )}
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

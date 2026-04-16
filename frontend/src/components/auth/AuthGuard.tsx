'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useDndStore } from '@/store';
import { useAuth } from '@/hooks/useAuth';

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const currentUser = useDndStore((s) => s.currentUser);
  const { isRestoring } = useAuth();

  useEffect(() => {
    if (!isRestoring && currentUser === null) {
      router.push('/auth');
    }
  }, [isRestoring, currentUser, router]);

  if (isRestoring) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 rounded-full border-2 border-primary border-t-transparent animate-spin" />
          <p className="text-sm text-muted-foreground">Restoring session…</p>
        </div>
      </div>
    );
  }

  if (currentUser === null) {
    // Redirect is in flight; render nothing to avoid a flash
    return null;
  }

  return <>{children}</>;
}

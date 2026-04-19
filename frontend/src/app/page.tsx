'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { campaigns, type Campaign, ApiError } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import { useDndStore } from '@/store';
import { GuidedPromptCard } from '@/components/campaign/GuidedPromptCard';

// ---- Sub-components --------------------------------------------------------

function CampaignCard({ campaign }: { campaign: Campaign }) {
  const modeColors: Record<string, string> = {
    adventuring: 'text-green-400',
    combat: 'text-red-400',
    rest: 'text-blue-400',
  };

  return (
    <Link
      href={`/campaigns/${campaign.campaignId}`}
      className="block rounded-lg border border-border bg-card p-5 hover:border-primary transition-colors"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-semibold truncate">{campaign.name}</h2>
          {campaign.description && (
            <p className="mt-1 text-sm text-muted-foreground line-clamp-2">{campaign.description}</p>
          )}
        </div>
        <span
          className={`shrink-0 text-xs font-medium capitalize ${modeColors[campaign.currentMode] ?? 'text-muted-foreground'}`}
        >
          {campaign.currentMode}
        </span>
      </div>
      <div className="mt-4 flex items-center gap-4 text-xs text-muted-foreground">
        <span className="capitalize">{campaign.role}</span>
        <span>{campaign.memberCount} member{campaign.memberCount !== 1 ? 's' : ''}</span>
      </div>
    </Link>
  );
}

function CreateCampaignForm({ onCreated }: { onCreated: (c: Campaign) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const campaign = await campaigns.create({ name: name.trim(), description: description.trim() || undefined });
      onCreated(campaign);
      setName('');
      setDescription('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create campaign');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <h3 className="font-semibold">New Campaign</h3>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <input
        type="text"
        placeholder="Campaign name"
        value={name}
        onChange={e => setName(e.target.value)}
        required
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <textarea
        placeholder="Description (optional)"
        value={description}
        onChange={e => setDescription(e.target.value)}
        rows={2}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring resize-none"
      />
      <button
        type="submit"
        disabled={loading || !name.trim()}
        className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
      >
        {loading ? 'Creating…' : 'Create Campaign'}
      </button>
    </form>
  );
}

function JoinCampaignForm({ onJoined }: { onJoined: () => void }) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function normalizeInviteCode(input: string): string {
    return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const normalized = normalizeInviteCode(code);
    if (!normalized) return;
    setLoading(true);
    setError(null);
    try {
      await campaigns.join(normalized);
      onJoined();
      setCode('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 404) {
          setError('Invite code is invalid or was regenerated. Ask your DM for the latest code.');
        } else if (err.status === 401) {
          setError('Your session expired. Sign out and sign in again.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Invalid invite code');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <h3 className="font-semibold">Join Campaign</h3>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <input
        type="text"
        placeholder="Invite code"
        value={code}
        onChange={e => setCode(normalizeInviteCode(e.target.value))}
        required
        maxLength={12}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring tracking-widest"
      />
      <button
        type="submit"
        disabled={loading || !code.trim()}
        className="w-full rounded-md border border-border bg-secondary px-4 py-2 text-sm font-medium hover:bg-secondary/80 disabled:opacity-50 transition-colors"
      >
        {loading ? 'Joining…' : 'Join Campaign'}
      </button>
    </form>
  );
}

// ---- Page ------------------------------------------------------------------

export default function HomePage() {
  const router = useRouter();
  const { isRestoring, signOut, isLoading: isAuthLoading } = useAuth();
  const currentUser = useDndStore(s => s.currentUser);
  const [campaignList, setCampaignList] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<'create' | 'join' | null>(null);

  // Redirect to /auth once session restore completes and there's no user
  useEffect(() => {
    if (!isRestoring && !currentUser) {
      router.replace('/auth');
    }
  }, [isRestoring, currentUser, router]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await campaigns.list();
      setCampaignList(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load campaigns');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isRestoring && currentUser) load();
  }, [isRestoring, currentUser]);

  function handleCreated(campaign: Campaign) {
    setCampaignList(prev => [campaign, ...prev]);
    setActivePanel(null);
  }

  function handleJoined() {
    setActivePanel(null);
    load();
  }

  if (isRestoring || !currentUser) {
    return <div className="min-h-screen bg-background" />;
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border">
        <div className="mx-auto max-w-4xl px-4 py-5 flex items-center justify-between gap-3">
          <h1 className="font-display text-2xl font-bold tracking-wide">D&amp;D Saga</h1>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setActivePanel(activePanel === 'join' ? null : 'join')}
              className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-secondary transition-colors"
            >
              Join
            </button>
            <button
              onClick={() => setActivePanel(activePanel === 'create' ? null : 'create')}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              New Campaign
            </button>
            <button
              onClick={() => { void signOut(); }}
              disabled={isAuthLoading}
              title={currentUser.email}
              className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-secondary disabled:opacity-50 transition-colors"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8 space-y-8">
        {/* Inline form panels */}
        {activePanel === 'create' && (
          <div className="rounded-lg border border-border bg-card p-6">
            <CreateCampaignForm onCreated={handleCreated} />
          </div>
        )}
        {activePanel === 'join' && (
          <div className="rounded-lg border border-border bg-card p-6">
            <JoinCampaignForm onJoined={handleJoined} />
          </div>
        )}

        {/* Campaign list */}
        {loading && (
          <div className="text-center text-muted-foreground py-16">Loading campaigns…</div>
        )}
        {error && (
          <div className="text-center text-destructive py-16">{error}</div>
        )}
        {!loading && !error && campaignList.length === 0 && (
          <div className="py-16 space-y-4">
            <div className="text-center space-y-2">
              <p className="text-muted-foreground">No campaigns yet.</p>
              <p className="text-sm text-muted-foreground">Create one or join with an invite code to get started.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <GuidedPromptCard
                title="Start a new adventure"
                description="Create a campaign first, then invite players when you're ready."
                ctaLabel="Open Create Campaign"
                onClick={() => setActivePanel('create')}
              />
              <GuidedPromptCard
                title="Already have an invite?"
                description="Join an existing campaign with the code from your DM."
                ctaLabel="Open Join Campaign"
                onClick={() => setActivePanel('join')}
              />
            </div>
          </div>
        )}
        {!loading && campaignList.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {campaignList.map(campaign => (
              <CampaignCard key={campaign.campaignId} campaign={campaign} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

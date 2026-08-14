'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { History, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { characters } from '@/lib/api';
import type { PersonalCurrency } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { toast } from '@/hooks/use-toast';

// ---- Types ------------------------------------------------------------------

type Denom = keyof PersonalCurrency;

interface CurrencyHistoryEntry {
  denomination?: string;
  amount?: number;
  note?: string;
  createdAt?: string;
}

// ---- 5e exchange rates (all in CP) ------------------------------------------
const RATES_IN_CP: Record<Denom, number> = {
  cp: 1,
  sp: 10,
  ep: 50,
  gp: 100,
  pp: 1000,
};

const DENOM_LABELS: Record<Denom, string> = {
  pp: 'Platinum',
  gp: 'Gold',
  ep: 'Electrum',
  sp: 'Silver',
  cp: 'Copper',
};

const DENOM_ORDER: Denom[] = ['pp', 'gp', 'ep', 'sp', 'cp'];

// ---- Inline adjustment form -------------------------------------------------

interface AdjustFormProps {
  denom: Denom;
  current: number;
  campaignId: string;
  characterId: string;
  onClose: () => void;
}

function AdjustForm({ denom, current, campaignId, characterId, onClose }: AdjustFormProps) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(1);
  const [amountStr, setAmountStr] = useState('1');
  const [mode, setMode] = useState<'receive' | 'spend'>('receive');
  const [note, setNote] = useState('');
  const [validationError, setValidationError] = useState('');

  const updateMutation = useMutation({
    mutationFn: (data: Partial<PersonalCurrency> & { note?: string }) =>
      characters.updateCurrency(campaignId, characterId, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.currency(campaignId, characterId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.currencyHistory(campaignId, characterId),
      });
      onClose();
    },
    onError: () => {
      toast({ title: 'Failed to update currency', variant: 'destructive' });
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const delta = mode === 'receive' ? amount : -amount;
    const next = current + delta;
    if (next < 0) {
      setValidationError(`Not enough ${DENOM_LABELS[denom]} to spend ${amount}.`);
      return;
    }
    setValidationError('');
    updateMutation.mutate({ [denom]: next, ...(note.trim() ? { note: note.trim() } : {}) });
  }

  return (
    <form onSubmit={handleSubmit} className="mt-3 space-y-3 bg-muted/50 rounded-lg p-3">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setMode('receive')}
          className={[
            'flex-1 rounded-md py-1.5 text-sm font-medium transition-colors',
            mode === 'receive'
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          Receive
        </button>
        <button
          type="button"
          onClick={() => setMode('spend')}
          className={[
            'flex-1 rounded-md py-1.5 text-sm font-medium transition-colors',
            mode === 'spend'
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          Spend
        </button>
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 w-8 p-0 shrink-0"
          onClick={() => { const n = Math.max(1, amount - 1); setAmount(n); setAmountStr(String(n)); }}
        >
          −
        </Button>
        <Input
          type="number"
          min={1}
          value={amountStr}
          onChange={(e) => {
            setAmountStr(e.target.value);
            const n = parseInt(e.target.value, 10);
            if (!isNaN(n) && n >= 1) setAmount(n);
          }}
          onBlur={() => {
            const n = parseInt(amountStr, 10);
            const clamped = isNaN(n) || n < 1 ? 1 : n;
            setAmount(clamped);
            setAmountStr(String(clamped));
          }}
          className="text-center h-8"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 w-8 p-0 shrink-0"
          onClick={() => { const n = amount + 1; setAmount(n); setAmountStr(String(n)); }}
        >
          +
        </Button>
      </div>

      <Input
        type="text"
        placeholder="What was this for? (optional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="h-8 text-sm"
      />

      {validationError && (
        <p className="text-xs text-destructive">{validationError}</p>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="sm" className="flex-1" disabled={updateMutation.isPending}>
          {updateMutation.isPending ? 'Saving…' : 'Confirm'}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---- Convert form -----------------------------------------------------------

interface ConvertFormProps {
  currency: PersonalCurrency;
  campaignId: string;
  characterId: string;
  onClose: () => void;
}

function ConvertForm({ currency, campaignId, characterId, onClose }: ConvertFormProps) {
  const queryClient = useQueryClient();
  const [from, setFrom] = useState<Denom>('gp');
  const [to, setTo] = useState<Denom>('sp');
  const [amount, setAmount] = useState(1);
  const [amountStr, setAmountStr] = useState('1');
  const [error, setError] = useState('');

  const updateMutation = useMutation({
    mutationFn: (data: Partial<PersonalCurrency>) =>
      characters.updateCurrency(campaignId, characterId, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.currency(campaignId, characterId),
      });
      onClose();
    },
    onError: () => {
      toast({ title: 'Failed to convert currency', variant: 'destructive' });
    },
  });

  function handleConvert(e: React.FormEvent) {
    e.preventDefault();
    if (from === to) {
      setError('Source and target must be different.');
      return;
    }
    const fromCp = amount * RATES_IN_CP[from];
    const toAmount = fromCp / RATES_IN_CP[to];
    if (!Number.isInteger(toAmount)) {
      setError(`Cannot convert ${amount} ${DENOM_LABELS[from]} to whole ${DENOM_LABELS[to]}.`);
      return;
    }
    const newFrom = currency[from] - amount;
    if (newFrom < 0) {
      setError(`Not enough ${DENOM_LABELS[from]} (have ${currency[from]}).`);
      return;
    }
    setError('');
    const newTo = currency[to] + toAmount;
    updateMutation.mutate({ [from]: newFrom, [to]: newTo });
  }

  const fromCp = amount * RATES_IN_CP[from];
  const toAmount = from !== to ? fromCp / RATES_IN_CP[to] : 0;
  const isWhole = Number.isInteger(toAmount);

  return (
    <form onSubmit={handleConvert} className="space-y-3">
      <div className="grid grid-cols-3 items-center gap-2">
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">From</label>
          <select
            value={from}
            onChange={(e) => setFrom(e.target.value as Denom)}
            className="w-full rounded-md bg-muted border border-border px-2 py-1.5 text-sm text-foreground"
          >
            {DENOM_ORDER.map((d) => (
              <option key={d} value={d}>{DENOM_LABELS[d]}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">Amount</label>
          <Input
            type="number"
            min={1}
            value={amountStr}
            onChange={(e) => {
              setAmountStr(e.target.value);
              const n = parseInt(e.target.value, 10);
              if (!isNaN(n) && n >= 1) setAmount(n);
            }}
            onBlur={() => {
              const n = parseInt(amountStr, 10);
              const clamped = isNaN(n) || n < 1 ? 1 : n;
              setAmount(clamped);
              setAmountStr(String(clamped));
            }}
            className="h-8 text-sm text-center"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">To</label>
          <select
            value={to}
            onChange={(e) => setTo(e.target.value as Denom)}
            className="w-full rounded-md bg-muted border border-border px-2 py-1.5 text-sm text-foreground"
          >
            {DENOM_ORDER.map((d) => (
              <option key={d} value={d}>{DENOM_LABELS[d]}</option>
            ))}
          </select>
        </div>
      </div>

      {from !== to && (
        <p className="text-xs text-muted-foreground text-center">
          {amount} {DENOM_LABELS[from]} →{' '}
          <span className={isWhole ? 'text-foreground font-medium' : 'text-destructive'}>
            {isWhole ? toAmount : 'not a whole number'} {DENOM_LABELS[to]}
          </span>
        </p>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}

      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          className="flex-1"
          disabled={updateMutation.isPending || !isWhole || from === to}
        >
          {updateMutation.isPending ? 'Converting…' : 'Convert'}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---- History sheet ----------------------------------------------------------

interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
}

function HistorySheet({ open, onClose, campaignId, characterId }: HistorySheetProps) {
  const { data: history, isLoading } = useQuery<CurrencyHistoryEntry[]>({
    queryKey: queryKeys.characters.currencyHistory(campaignId, characterId),
    queryFn: () =>
      characters.getCurrencyHistory(campaignId, characterId) as Promise<CurrencyHistoryEntry[]>,
    enabled: open,
  });

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[70dvh] overflow-y-auto rounded-t-2xl">
        <SheetHeader className="mb-4">
          <SheetTitle>Currency History</SheetTitle>
          <SheetDescription>Recent currency transactions</SheetDescription>
        </SheetHeader>

        {isLoading && (
          <div className="space-y-3">
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-12 w-full" />
            ))}
          </div>
        )}

        {!isLoading && (!history || history.length === 0) && (
          <p className="text-sm text-muted-foreground text-center py-6">No history yet.</p>
        )}

        {!isLoading && history && history.length > 0 && (
          <div className="divide-y divide-border">
            {history.map((entry, idx) => {
              const isPositive = (entry.amount ?? 0) >= 0;
              return (
                <div key={idx} className="flex items-center justify-between py-3">
                  <div>
                    <span className="text-sm font-medium text-foreground">
                      {entry.denomination ? DENOM_LABELS[entry.denomination as Denom] ?? entry.denomination : '—'}
                    </span>
                    {entry.note && (
                      <p className="text-xs text-muted-foreground mt-0.5">{entry.note}</p>
                    )}
                  </div>
                  <span
                    className={[
                      'text-sm font-semibold',
                      isPositive ? 'text-green-400' : 'text-red-400',
                    ].join(' ')}
                  >
                    {isPositive ? '+' : ''}{entry.amount ?? 0}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ---- CurrencyPanel ----------------------------------------------------------

interface CurrencyPanelProps {
  campaignId: string;
  characterId: string;
}

export function CurrencyPanel({ campaignId, characterId }: CurrencyPanelProps) {
  const [activeAdjust, setActiveAdjust] = useState<Denom | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showConvert, setShowConvert] = useState(false);

  const {
    data: currency,
    isLoading,
    isError,
    refetch,
  } = useQuery<PersonalCurrency>({
    queryKey: queryKeys.characters.currency(campaignId, characterId),
    queryFn: () => characters.getCurrency(campaignId, characterId),
    enabled: !!campaignId && !!characterId,
  });

  if (isLoading) {
    return (
      <div className="p-4 space-y-3">
        <Skeleton className="h-6 w-32" />
        {DENOM_ORDER.map((d) => (
          <Skeleton key={d} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  if (isError || !currency) {
    return (
      <div className="flex flex-col items-center gap-3 p-8 text-center">
        <p className="text-sm text-destructive">Failed to load currency.</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Currency
        </h2>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setShowConvert((v) => !v)}
          >
            Convert
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setShowHistory(true)}
          >
            <History className="h-3.5 w-3.5 mr-1" />
            History
          </Button>
        </div>
      </div>

      {showConvert && (
        <div className="bg-muted/50 rounded-lg p-3 border border-border">
          <h3 className="text-sm font-medium text-foreground mb-3">Convert Currency</h3>
          <ConvertForm
            currency={currency}
            campaignId={campaignId}
            characterId={characterId}
            onClose={() => setShowConvert(false)}
          />
        </div>
      )}

      <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
        {DENOM_ORDER.map((denom) => (
          <div key={denom}>
            <button
              type="button"
              onClick={() => setActiveAdjust(activeAdjust === denom ? null : denom)}
              className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/50 transition-colors text-left"
            >
              <span className="text-sm font-medium text-foreground">
                {DENOM_LABELS[denom]}
              </span>
              <span className="text-lg font-bold text-foreground tabular-nums">
                {currency[denom]}
              </span>
            </button>
            {activeAdjust === denom && (
              <div className="px-4 pb-3">
                <AdjustForm
                  denom={denom}
                  current={currency[denom]}
                  campaignId={campaignId}
                  characterId={characterId}
                  onClose={() => setActiveAdjust(null)}
                />
              </div>
            )}
          </div>
        ))}
      </div>

      <HistorySheet
        open={showHistory}
        onClose={() => setShowHistory(false)}
        campaignId={campaignId}
        characterId={characterId}
      />
    </div>
  );
}

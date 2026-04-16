'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { characters } from '@/lib/api';
import { useDndStore } from '@/store';
import { enqueueNote } from '@/lib/offlineQueue';

interface NotesEditorProps {
  campaignId: string;
  characterId: string;
  initialNotes: string;
}

export function NotesEditor({ campaignId, characterId, initialNotes }: NotesEditorProps) {
  const [value, setValue] = useState(initialNotes);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeSessionId = useDndStore((s) => s.activeSessionId);

  const [isQueued, setIsQueued] = useState(false);

  const saveMutation = useMutation({
    mutationFn: async (notes: string) => {
      if (!navigator.onLine) {
        // Persist to IndexedDB — will be flushed on reconnect
        await enqueueNote(campaignId, characterId, notes);
        setIsQueued(true);
        return;
      }
      setIsQueued(false);
      await characters.updateNotes(campaignId, characterId, notes);
    },
    onSuccess: () => {
      if (navigator.onLine) setLastSaved(new Date());
    },
  });

  const scheduleAutoSave = useCallback(
    (text: string) => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
      debounceRef.current = setTimeout(() => {
        saveMutation.mutate(text);
      }, 2000);
    },
    [saveMutation],
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const text = e.target.value;
    setValue(text);
    scheduleAutoSave(text);
  }

  function handleStampSession() {
    const el = textareaRef.current;
    if (!el) return;

    const today = new Date();
    const dateStr = today.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    const sessionLabel = activeSessionId ?? dateStr;
    const stamp = `\n## Session: ${sessionLabel} — ${dateStr}\n`;

    const start = el.selectionStart;
    const end = el.selectionEnd;
    const before = value.substring(0, start);
    const after = value.substring(end);
    const newValue = before + stamp + after;

    setValue(newValue);
    scheduleAutoSave(newValue);

    // Restore cursor position after React updates the textarea
    requestAnimationFrame(() => {
      const newCursorPos = start + stamp.length;
      el.selectionStart = newCursorPos;
      el.selectionEnd = newCursorPos;
      el.focus();
    });
  }

  function formatSavedTime(date: Date): string {
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }

  return (
    <div className="flex flex-col h-full p-4 gap-3">
      {/* Header */}
      <div className="flex items-center justify-between shrink-0">
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={handleStampSession}
        >
          Stamp Session
        </Button>

        <span className="text-xs text-muted-foreground">
          {saveMutation.isPending
            ? 'Saving…'
            : isQueued
            ? 'Queued (offline)'
            : lastSaved
            ? `Last saved ${formatSavedTime(lastSaved)}`
            : 'No unsaved changes'}
        </span>
      </div>

      {/* Textarea */}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        placeholder="Write your notes here…"
        className={[
          'flex-1 w-full resize-none rounded-lg border border-border bg-muted/30',
          'px-4 py-3 text-sm text-foreground leading-relaxed',
          'placeholder:text-muted-foreground',
          'focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-0',
          'transition-colors min-h-[300px]',
        ].join(' ')}
        spellCheck
      />

      {saveMutation.isError && (
        <p className="text-xs text-destructive">Failed to save notes. Changes may be lost.</p>
      )}
    </div>
  );
}

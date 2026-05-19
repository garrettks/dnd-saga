'use client';

import { useEffect, useRef } from 'react';
import { MessageCircle } from 'lucide-react';
import { motion } from 'framer-motion';
import { AssistantFullscreenModal } from '@/components/assistant/AssistantFullscreenModal';
import { useDndStore } from '@/store';

const BUBBLE_SIZE = 56;
const SCREEN_MARGIN = 12;
const TAP_THRESHOLD = 6;

export interface FloatingAssistantBubbleProps {
  campaignId: string;
  role: 'dm' | 'player';
  characterId: string | null;
  characterName: string | null;
}

function clampPosition(right: number, bottom: number, viewportWidth: number, viewportHeight: number) {
  const maxRight = Math.max(SCREEN_MARGIN, viewportWidth - BUBBLE_SIZE - SCREEN_MARGIN);
  const maxBottom = Math.max(SCREEN_MARGIN, viewportHeight - BUBBLE_SIZE - SCREEN_MARGIN);

  return {
    x: Math.min(Math.max(right, SCREEN_MARGIN), maxRight),
    y: Math.min(Math.max(bottom, SCREEN_MARGIN), maxBottom),
  };
}

export function FloatingAssistantBubble({
  campaignId,
  role,
  characterId,
  characterName,
}: FloatingAssistantBubbleProps) {
  const position = useDndStore((s) => s.assistantBubblePosition);
  const setPosition = useDndStore((s) => s.setAssistantBubblePosition);
  const open = useDndStore((s) => s.assistantOpen);
  const setOpen = useDndStore((s) => s.setAssistantOpen);
  const setDmAssistTab = useDndStore((s) => s.setDmAssistTab);
  const activeDicePrompt = useDndStore((s) => s.activeDicePrompt);

  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    startRight: number;
    startBottom: number;
    pointerId: number;
    moved: boolean;
  } | null>(null);

  const canOpen = role === 'dm' || (role === 'player' && !!characterId);

  useEffect(() => {
    if (!canOpen) return;
    const clamped = clampPosition(position.x, position.y, window.innerWidth, window.innerHeight);
    if (clamped.x !== position.x || clamped.y !== position.y) {
      setPosition(clamped);
    }
  }, [canOpen, position.x, position.y, setPosition]);

  useEffect(() => {
    const onResize = () => {
      const clamped = clampPosition(position.x, position.y, window.innerWidth, window.innerHeight);
      if (clamped.x !== position.x || clamped.y !== position.y) {
        setPosition(clamped);
      }
    };

    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [position.x, position.y, setPosition]);

  if (!canOpen || activeDicePrompt) return null;

  return (
    <>
      <motion.button
        type="button"
        className={[
          'fixed z-[60] flex h-14 w-14 items-center justify-center',
          'rounded-full bg-primary text-primary-foreground shadow-lg',
          'hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        ].join(' ')}
        style={{ right: position.x, bottom: position.y, touchAction: 'none' }}
        aria-label="Open assistant"
        whileTap={{ scale: 0.96 }}
        onPointerDown={(event) => {
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          dragStateRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            startRight: position.x,
            startBottom: position.y,
            pointerId: event.pointerId,
            moved: false,
          };
        }}
        onPointerMove={(event) => {
          const state = dragStateRef.current;
          if (!state || state.pointerId !== event.pointerId) return;

          const dx = event.clientX - state.startX;
          const dy = event.clientY - state.startY;
          const movement = Math.hypot(dx, dy);
          if (movement >= TAP_THRESHOLD) {
            state.moved = true;
          }

          const next = clampPosition(
            state.startRight - dx,
            state.startBottom - dy,
            window.innerWidth,
            window.innerHeight,
          );
          setPosition(next);
        }}
        onPointerUp={(event) => {
          const state = dragStateRef.current;
          if (!state || state.pointerId !== event.pointerId) return;
          event.currentTarget.releasePointerCapture(event.pointerId);
          dragStateRef.current = null;
          if (!state.moved) {
            setOpen(true);
          }
        }}
        onPointerCancel={() => {
          dragStateRef.current = null;
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <MessageCircle className="h-6 w-6" />
      </motion.button>

      <AssistantFullscreenModal
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) setDmAssistTab('ask');
        }}
        campaignId={campaignId}
        role={role}
        characterId={characterId}
        characterName={characterName}
      />
    </>
  );
}

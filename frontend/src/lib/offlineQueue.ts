/**
 * Offline queue for character notes.
 *
 * When the network is unavailable, notes PATCHes are written to IndexedDB
 * and flushed the next time the app is online.
 *
 * Key design decisions:
 * - One entry per (campaignId, characterId) pair — later saves overwrite earlier
 *   ones so only the latest text is sent (no need to replay every keystroke).
 * - Flush is idempotent: on success the entry is deleted; on failure it stays.
 */

import { openDB, type IDBPDatabase } from 'idb';
import { characters } from './api';

interface PendingNote {
  /** Composite key: "<campaignId>:<characterId>" */
  id: string;
  campaignId: string;
  characterId: string;
  notes: string;
  timestamp: number;
}

const DB_NAME = 'dnd-offline-queue';
const NOTES_STORE = 'pending-notes';
const DB_VERSION = 1;

let _db: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!_db) {
    _db = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(NOTES_STORE)) {
          db.createObjectStore(NOTES_STORE, { keyPath: 'id' });
        }
      },
    });
  }
  return _db;
}

/** Enqueue a notes save. Overwrites any existing entry for the same character. */
export async function enqueueNote(
  campaignId: string,
  characterId: string,
  notes: string,
): Promise<void> {
  const db = await getDb();
  const entry: PendingNote = {
    id: `${campaignId}:${characterId}`,
    campaignId,
    characterId,
    notes,
    timestamp: Date.now(),
  };
  await db.put(NOTES_STORE, entry);
}

/** Returns true if there are any unsent notes waiting in the queue. */
export async function hasPendingNotes(): Promise<boolean> {
  const db = await getDb();
  return (await db.count(NOTES_STORE)) > 0;
}

/**
 * Attempt to send all queued notes.
 * Entries that fail are left in the queue for the next flush attempt.
 */
export async function flushPendingNotes(): Promise<void> {
  if (!navigator.onLine) return;

  const db = await getDb();
  const all = (await db.getAll(NOTES_STORE)) as PendingNote[];

  await Promise.allSettled(
    all.map(async (item) => {
      await characters.updateNotes(item.campaignId, item.characterId, item.notes);
      await db.delete(NOTES_STORE, item.id);
    }),
  );
}

const PROFILE_KEYS = [
  'name',
  'size',
  'type',
  'alignment',
  'languages',
  'desc',
] as const;

type JsonRecord = Record<string, unknown>;

function pickKeys(profile: JsonRecord): JsonRecord {
  const picked: JsonRecord = {};
  for (const key of PROFILE_KEYS) {
    if (profile[key] !== undefined) {
      picked[key] = profile[key];
    }
  }
  return picked;
}

export function sanitizeEnemyProfile(rawProfile: unknown): JsonRecord {
  const profile = rawProfile && typeof rawProfile === 'object' ? (rawProfile as JsonRecord) : {};
  const sanitized = pickKeys(profile);

  const abilities = profile.special_abilities;
  if (Array.isArray(abilities)) {
    sanitized.special_abilities = abilities
      .filter((entry): entry is JsonRecord => Boolean(entry) && typeof entry === 'object')
      .map((entry) => ({ name: typeof entry.name === 'string' ? entry.name : 'Unknown' }));
  }

  return sanitized;
}

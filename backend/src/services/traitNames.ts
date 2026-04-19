// Normalizes noisy DDB trait labels into cleaner display names.
// We keep this conservative so semantic meaning is preserved.

export function normalizeTraitDisplayName(rawName: string): string {
  let name = rawName.replace(/\s+/g, ' ').trim();

  // Example: "Rogue Subclass (Thief feature)" -> "Thief"
  const subclassWrapper = name.match(/^.+?\s+Subclass\s+\((.+?)\s+feature\)$/i);
  if (subclassWrapper?.[1]) {
    name = subclassWrapper[1].trim();
  }

  // Example: "Roguish Archetype feature" -> "Roguish Archetype"
  name = name.replace(/\s+feature$/i, '').trim();

  return name;
}

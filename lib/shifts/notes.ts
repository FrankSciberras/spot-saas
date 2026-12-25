// =============================================================================
// SHIFT NOTES
// =============================================================================
// driver_shifts.notes holds either plain text, or JSON written at go-online when
// the driver adds damage photos: {"damage_image_urls": [...], "text": "..."}.
// `text` is what the office typed later. Reading and writing go through here so
// nobody is shown raw JSON and editing a note never drops the photos.
// =============================================================================

export interface ShiftNotes {
  text: string;
  damagePhotos: string[];
}

export function parseShiftNotes(raw: string | null | undefined): ShiftNotes {
  if (!raw) return { text: '', damagePhotos: [] };
  if (raw.includes('damage_image_urls')) {
    try {
      const parsed = JSON.parse(raw) as { damage_image_urls?: unknown; text?: unknown } | null;
      if (parsed && Array.isArray(parsed.damage_image_urls)) {
        return {
          text: typeof parsed.text === 'string' ? parsed.text : '',
          damagePhotos: parsed.damage_image_urls.filter((u): u is string => typeof u === 'string' && u.length > 0),
        };
      }
    } catch {
      // Not JSON: someone's plain text. Fall through.
    }
  }
  return { text: raw, damagePhotos: [] };
}

export function buildShiftNotes({ text, damagePhotos }: ShiftNotes): string | null {
  if (damagePhotos.length === 0) return text || null;
  return JSON.stringify({ damage_image_urls: damagePhotos, ...(text ? { text } : {}) });
}

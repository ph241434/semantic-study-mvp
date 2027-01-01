import { CalendarDays } from 'lucide-react';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { PromotionOrigin } from '../types';

/** "From your journal · Tue 4 Nov": where a promoted concept, note or flowchart came from, linking back to it. */
export function OriginLine({ kind, itemId, onOpen }: { kind: 'concept' | 'note' | 'flowchart'; itemId: number; onOpen: (noteId: number, blockId: string) => void }) {
  const [origin, setOrigin] = useState<PromotionOrigin | null>(null);
  useEffect(() => {
    let active = true;
    setOrigin(null);
    api.origin(kind, itemId).then((next) => { if (active) setOrigin(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [kind, itemId]);
  if (!origin) return null;
  return (
    <button type="button" className="note-origin" onClick={() => onOpen(origin.source_note_id, origin.source_block_id)} title="Open the note it came from">
      <CalendarDays size={13} aria-hidden="true" />
      {origin.journal_date ? 'From your journal' : 'From'} · {origin.source_note_name}
    </button>
  );
}

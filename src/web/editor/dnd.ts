/** Native drag-and-drop payloads shared by the tray, the slots and the page strip. */
export const DND_MIME = 'application/x-keepsake';

export type DragPayload =
  | { kind: 'photo'; photoId: string }
  | { kind: 'slot'; pageId: string; slotIndex: number; photoId: string }
  | { kind: 'page'; index: number };

export function readPayload(dt: DataTransfer): DragPayload | null {
  try {
    const raw = dt.getData(DND_MIME);
    return raw ? (JSON.parse(raw) as DragPayload) : null;
  } catch {
    return null;
  }
}

/** During dragover the data is hidden; only the type list can be checked. */
export const carriesPayload = (dt: DataTransfer) => Array.from(dt.types).includes(DND_MIME);

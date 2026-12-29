import type { Dialect } from './catalog';
import type { Edit } from './formatter';

interface Snapshot {
  text: string;
  dialect: Dialect;
  assumed?: boolean;
  useDefault?: boolean;
}

interface Conversion {
  before: Snapshot;
  after: Snapshot;
  edit: Edit;
}

// VS Code owns the undo stack. Only follow a transition if both ends match
// a conversion we actually applied. Ordinary typing can also recreate one
// side of a conversion, so comparing only the restored text is insufficient.
export class ConversionHistory {
  private readonly undo: Conversion[] = [];
  private readonly redo: Conversion[] = [];
  private current?: string;

  record(before: Snapshot, after: Snapshot, edit: Edit) {
    this.redo.length = 0;
    this.undo.push({ before, after, edit });
    this.current = after.text;
    // Bound retention of large exports as well as the number of small jobs.
    let size = 0;
    for (let i = this.undo.length - 1; i >= 0; i--) {
      const entry = this.undo[i];
      size += entry.before.text.length + entry.after.text.length;
      if (size > 4_000_000 || this.undo.length - i > 32) {
        this.undo.splice(0, i + 1);
        break;
      }
    }
  }

  edited() {
    this.current = undefined;
    this.redo.length = 0;
  }

  restore(direction: 'undo' | 'redo', text: string): Snapshot | undefined {
    const undo = direction === 'undo';
    const stack = undo ? this.undo : this.redo;
    const entry = stack.at(-1);
    const previous = this.current;
    this.current = text;
    if (!entry) return;
    const from = undo ? entry.after : entry.before;
    const to = undo ? entry.before : entry.after;
    if (previous !== from.text || text !== to.text) return;
    stack.pop();
    (undo ? this.redo : this.undo).push(entry);
    return to;
  }

  // Reversing an untouched conversion restores label spelling, termination
  // syntax and comments even when the intermediate dialect lost information.
  reverse(text: string, from: Dialect): Edit | undefined {
    const last = this.undo.at(-1);
    if (!last || last.after.dialect !== from || last.after.text !== text) return;
    const { start, end, newText } = last.edit;
    return { start, end: start + newText.length, newText: last.before.text.slice(start, end) };
  }
}

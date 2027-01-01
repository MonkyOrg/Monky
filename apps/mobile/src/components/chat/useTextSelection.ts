import { useState } from 'react';
import type { TextSelection } from '@monky/client-core';

/**
 * Where the caret of a text input is, and moving it from the app. The input's own moves are only read, never
 * forced back on it, which would fight the keyboard.
 */
export function useTextSelection() {
  const [selection, setSelection] = useState<TextSelection>({ start: 0, end: 0 });
  const [forced, setForced] = useState<TextSelection | undefined>(undefined);
  return {
    selection,
    select(next: TextSelection) {
      setSelection(next);
      setForced(next);
    },
    /** What the TextInput takes. */
    inputProps: {
      selection: forced,
      onSelectionChange: (event: { nativeEvent: { selection: TextSelection } }) => {
        setSelection(event.nativeEvent.selection);
        setForced(undefined);
      },
    },
  };
}
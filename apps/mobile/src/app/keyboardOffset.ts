/**
 * How much of the header `KeyboardAvoidingView` still has to be told about. It measures its
 * own position inside the screen, which on Android already starts below the header: adding
 * the whole header again left a gap of that height between the message field and the keyboard.
 */
export function keyboardOffset(headerHeight: number, top: number): number {
  return Math.max(0, headerHeight - top);
}

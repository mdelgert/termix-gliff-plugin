/**
 * Fullscreen for the gliff tab, with Chromium's Keyboard Lock so keys the
 * browser or the OS would otherwise keep (Super, Ctrl+W, Alt+Tab, Esc) go
 * to the remote while fullscreen. Every call here is best effort: a
 * browser without the API, or a frame whose permissions policy refuses it,
 * still gets fullscreen (or a clear "unavailable"), never an exception.
 */

export interface KeyboardLockLike {
  lock?(keyCodes?: string[]): Promise<void>;
  unlock?(): void;
}

/** `navigator.keyboard`, where the browser has it. */
export function browserKeyboard(): KeyboardLockLike | undefined {
  return (globalThis.navigator as { keyboard?: KeyboardLockLike } | undefined)
    ?.keyboard;
}

/**
 * Locks every key (no list, so Escape too: the browser then shows "press
 * and hold Esc to exit"). Resolves false when it could not.
 */
export async function lockKeyboard(
  keyboard: KeyboardLockLike | undefined = browserKeyboard(),
): Promise<boolean> {
  if (typeof keyboard?.lock !== "function") return false;
  try {
    await keyboard.lock();
    return true;
  } catch {
    // Not fullscreen any more, not allowed in this frame, or refused.
    return false;
  }
}

export function unlockKeyboard(
  keyboard: KeyboardLockLike | undefined = browserKeyboard(),
): void {
  try {
    keyboard?.unlock?.();
  } catch {
    // nothing was locked
  }
}

/** localStorage keys of the 1.2.1/1.2.2 Super remap, removed in 1.2.3. */
export const RETIRED_STORAGE_KEYS = ["gliff.superKey", "gliff.rightAltSuper"];

/** Forgets the retired Super remap settings, if storage allows. */
export function forgetRetiredSettings(
  storage: Pick<Storage, "removeItem"> | undefined,
): void {
  for (const key of RETIRED_STORAGE_KEYS) {
    try {
      storage?.removeItem(key);
    } catch {
      // storage refused: nothing reads these keys any more
    }
  }
}

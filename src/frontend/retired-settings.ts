/**
 * Settings older versions stored in this browser that nothing reads any
 * more. The tab forgets them once on open.
 */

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

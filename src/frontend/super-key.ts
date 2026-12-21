/**
 * Which local key sends the remote's Super key (Options → "Send Super
 * with"), for desktops that keep the real Super key for themselves. Pure
 * apart from the storage it is handed.
 */

export const SUPER_KEY_CHOICES = [
  "off",
  "right-ctrl",
  "right-alt",
  "menu",
] as const;
export type SuperKeyChoice = (typeof SUPER_KEY_CHOICES)[number];

/** The `KeyboardEvent.code` each choice remaps. */
const CODES: Record<SuperKeyChoice, string | null> = {
  off: null,
  "right-ctrl": "ControlRight",
  "right-alt": "AltRight",
  menu: "ContextMenu",
};

/** localStorage key of the choice. */
export const SUPER_KEY_STORAGE = "gliff.superKey";
/** 1.2.1's on/off switch ("1" = Right Alt), read once and migrated. */
export const LEGACY_RIGHT_ALT_STORAGE = "gliff.rightAltSuper";

export function isSuperKeyChoice(value: unknown): value is SuperKeyChoice {
  return SUPER_KEY_CHOICES.includes(value as SuperKeyChoice);
}

/** The key code a choice remaps, or null for "off". */
export function superKeyCode(choice: SuperKeyChoice): string | null {
  return CODES[choice];
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The stored choice. A 1.2.1 "Right Alt sends Super" that was on becomes
 * "right-alt" (saved under the new key, old key removed); off or unset is
 * "off". Storage that refuses or holds junk gives "off".
 */
export function readSuperKeyChoice(
  storage: StorageLike | undefined,
): SuperKeyChoice {
  if (!storage) return "off";
  try {
    const stored = storage.getItem(SUPER_KEY_STORAGE);
    if (isSuperKeyChoice(stored)) return stored;
    const legacy = storage.getItem(LEGACY_RIGHT_ALT_STORAGE);
    if (legacy === null) return "off";
    const migrated: SuperKeyChoice = legacy === "1" ? "right-alt" : "off";
    storage.setItem(SUPER_KEY_STORAGE, migrated);
    storage.removeItem(LEGACY_RIGHT_ALT_STORAGE);
    return migrated;
  } catch {
    return "off";
  }
}

export function storeSuperKeyChoice(
  storage: StorageLike | undefined,
  choice: SuperKeyChoice,
): void {
  try {
    storage?.setItem(SUPER_KEY_STORAGE, choice);
  } catch {
    // storage refused: the choice lasts for this tab only
  }
}

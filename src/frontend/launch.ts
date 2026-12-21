/**
 * What a Connect click asks for, from the tab's session choices and the
 * host's gliff section in Edit Host. Pure (no DOM): the tab calls it, the
 * tests check it.
 *
 * The backend applies the host's own settings by itself, so "host" choices
 * send nothing for the screen; the frontend still works out the effective
 * screen (for the pointer) and the keymap (sent in Hello, not on the
 * command line).
 */
import {
  checkKeyboardLayout,
  checkOutputName,
  keymapForLayout,
  type GliffHostSettings,
  type ScreenChoice,
} from "../shared/gliff/host-settings.js";
import type { GliffSessionOptions } from "../shared/gliff/types.js";

/** "host" follows the host's Edit Host setting. */
export type ScreenPick = "host" | ScreenChoice;

/** "host" follows Edit Host, "remote" keeps the remote's own layout. */
export type KeyboardPick = "host" | "remote" | string;

/** XKB layouts offered in the session options, besides host and remote. */
export const KEYBOARD_LAYOUTS: readonly string[] = [
  "us",
  "us(intl)",
  "gb",
  "de",
  "de(nodeadkeys)",
  "fr",
  "be",
  "ch",
  "ch(fr)",
  "es",
  "it",
  "pt",
  "br",
  "nl",
  "se",
  "no",
  "dk",
  "fi",
  "pl",
  "cz",
  "hu",
  "jp",
];

export interface LaunchChoices {
  screen: ScreenPick;
  /** The monitor name typed in the tab (used when `screen` is "output"). */
  outputName: string;
  keyboard: KeyboardPick;
}

export type LaunchPlan =
  | {
      ok: true;
      /** Sent in the relay `open`; checked again by the backend. */
      options: GliffSessionOptions;
      /** The screen the session will show (for the pointer and the hint). */
      screen: ScreenChoice;
      /** XKB keymap text for Hello; "" keeps the remote's keymap. */
      keymap: string;
    }
  | { ok: false; error: "badOutput" };

export function planLaunch(
  choices: LaunchChoices,
  host: GliffHostSettings,
): LaunchPlan {
  let options: GliffSessionOptions = {};
  let screen: ScreenChoice;
  switch (choices.screen) {
    case "host":
      screen = host.enabled ? host.screen : "focused";
      if (screen === "output" && !host.outputName) screen = "focused";
      break;
    case "focused":
      // Explicit, so it also overrides a host set to headless or a monitor.
      options = { output: "auto" };
      screen = "focused";
      break;
    case "headless":
      options = { headless: true };
      screen = "headless";
      break;
    case "output": {
      const name = checkOutputName(choices.outputName);
      if (!name) return { ok: false, error: "badOutput" };
      options = { output: name };
      screen = name === "auto" ? "focused" : "output";
      break;
    }
  }
  let layout = "";
  if (choices.keyboard === "host") {
    layout = host.enabled ? host.keyboardLayout : "";
  } else if (choices.keyboard !== "remote") {
    layout = checkKeyboardLayout(choices.keyboard);
  }
  return { ok: true, options, screen, keymap: keymapForLayout(layout) };
}

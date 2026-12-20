gliff for Termix will let you open a [gliff](https://github.com/omacom/gliff) remote desktop session (a Hyprland desktop streamed over SSH) to one of your Termix hosts, right in the browser.

## Status

Version 0.1.0 is a placeholder. It adds a gliff tab to the sidebar that explains the plugin is not finished. It does not connect to hosts or run anything on them.

## Turn it on

1. Install the plugin from a `.tmxplug` file (Plugins, Install from file, with developer mode on).
2. Open the gliff tab from the sidebar. Using it needs the Use gliff permission, which admins and users get by default.

## What later versions will need on the remote host

- Hyprland, with a session running for the user you log in as.
- `gliff-server` installed and on the `PATH` of non-interactive SSH sessions.

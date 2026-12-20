gliff for Termix will let you open a [gliff](https://github.com/omacom/gliff) remote desktop session (a Hyprland desktop streamed over SSH) to one of your Termix hosts, right in the browser.

## Status

Version 0.2.0 checks hosts for gliff but does not stream yet. It adds:

- a gliff tab, opened from a host with **Open in gliff** (or the host's context menu), or from the sidebar with a host picker;
- **Check host**, which looks for `gliff-server` on the host and shows its path and version.

The **Connect** button is there but not active: streaming arrives in a later version.

## Turn it on

1. Install the plugin from a `.tmxplug` file (Plugins, Install from file, with developer mode on).
2. Open the gliff tab from the sidebar, or choose **Open in gliff** on a host. Using it needs the **Use gliff** permission, which admins and users get by default, and connect access to the host.

## Check host

Check host connects to the host over Termix's own SSH connection, as you, with the login, jump hosts and host key settings saved in Termix. It runs one fixed command and nothing else:

```sh
command -v gliff-server && gliff-server --version
```

What you may see:

- **gliff-server … found at /path**: the host is ready for a later version's streaming.
- **gliff-server is not installed**: install gliff on the host, and make sure `gliff-server` is on the `PATH` of non-interactive SSH sessions (not only in your interactive shell's startup files).
- **A host key message**: Termix has not trusted this host's key yet, or it changed. Open a terminal to the host once in Termix to check and trust the key, then try again.
- **The SSH connection failed**: the message from Termix says why (login, network, jump host).

## Permissions and capabilities

The plugin asks Termix for:

- `ui:surface`: the gliff tab.
- `network:serve`: its own route, `GET /plugin-api/gliff/hosts/:hostId/server`.
- `hosts:read`: to check you may connect to the host before anything runs.
- `ssh:connect` and `credentials:use`: to run the check command above through Termix's SSH connection with your stored login. Termix writes an audit line for it.

## What later versions will need on the remote host

- Hyprland, with a session running for the user you log in as.
- `gliff-server` installed and on the `PATH` of non-interactive SSH sessions.

# Changelog

## 0.2.0

### Added

- The gliff tab opens from a host (Open in gliff, host context menu) for that host, or from the sidebar with
  a host picker. It shows the session layout: Check host, Connect (not active yet), a status line and the
  video area
- Check host: finds `gliff-server` on the host and shows its path and version, or why the check failed
  (untrusted or changed host key messages are shown as Termix gives them)
- New capabilities, used only by Check host: `network:serve` (the plugin's own
  `GET /plugin-api/gliff/hosts/:hostId/server` route), `ssh:connect` and `credentials:use` (to run the fixed
  command `command -v gliff-server && gliff-server --version` through Termix's SSH connection, with your
  stored login, jump hosts and host key checks) and `hosts:read` (to check you may connect to the host
  before anything runs)

## 0.1.0

### Added

- Project scaffold from the Termix plugin template
- A placeholder gliff tab opened from the sidebar

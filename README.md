# ProxMount

ProxMount is a small Node.js web application for managing host-side NFS/SMB mounts and LXC bind mounts on Proxmox VE nodes.

It is intended as a local Proxmox administration tool: mount shares on a node, validate permissions, and bind those mounted paths into LXCs without manually editing `/etc/fstab` or calculating the next `mpN` entry.

## Features

- PAM login for local Proxmox/Linux users.
- NFS export discovery with `showmount -e`.
- NFS export dropdown: enter a server, query exports, then select `server:/export`.
- NFS mount option checkboxes with descriptions, plus an editable generated options field.
- SMB/CIFS mounting with root-only credential files.
- Pre-flight test mounts before writing to `/etc/fstab`.
- Host mount list for active NFS/SMB mounts and matching `/etc/fstab` entries.
- LXC discovery via `pct list`.
- LXC bind mount management via `pct set`.
- Bind mount host-path dropdown populated from active host NFS/SMB mounts.
- Automatic `mpN` generation for bind mounts.
- Permission checks for host paths before adding LXC binds.

## How It Works

ProxMount runs on each Proxmox node as root because it needs access to:

- `pct` for LXC configuration.
- `mount`, `umount`, and `/etc/fstab`.
- `/etc/shadow` only as a fallback for local authentication.
- `/etc/proxmount-creds-*` for SMB credential files.

The web UI is served on port `8005` by default.

## Authentication

Login uses PAM through Proxmox's installed Perl `Authen::PAM` bindings and the `proxmox-ve-auth` PAM service.

Supported login examples:

- `root`
- `root@pam`
- other local PAM users, if allowed by the host

Login behavior:

- Sessions last 8 hours.
- 5 failed attempts locks the source IP for 15 minutes.
- Sessions are memory-backed, so restarting the service clears active sessions.

## Requirements

- Proxmox VE host.
- Node.js 18 or newer.
- `nfs-common` for NFS client support and `showmount`.
- `cifs-utils` for SMB/CIFS mounts.
- Root service execution.

Install missing packages if needed:

```bash
apt update
apt install -y nodejs npm nfs-common cifs-utils
```

## Running

The recommended deployment is systemd:

```ini
[Unit]
Description=ProxMount LXC bind mount manager
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/proxmount
Environment=PORT=8005
ExecStart=/usr/bin/node /opt/proxmount/server.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and start:

```bash
systemctl daemon-reload
systemctl enable --now proxmount.service
```

Check status:

```bash
systemctl status proxmount.service
```

Open:

```text
http://<proxmox-node-ip>:8005
```

## NFS Workflow

1. Open Add Share -> NFS.
2. Enter an NFS server, for example `192.168.86.205`.
3. Click Query.
4. Select an export from the dropdown.
5. Choose mount options using the checkboxes.
6. Enter a host mount path, for example `/mnt/nfs/media`.
7. Click Test Mount.
8. If the test passes, click Mount & Add to fstab.

The remote field remains editable for manual `server:/export` entries.

## SMB Workflow

1. Open Add Share -> SMB / CIFS.
2. Enter the remote path, for example `//192.168.86.205/media`.
3. Enter a host mount path.
4. Enter SMB credentials.
5. Click Test Mount.
6. If the test passes, click Mount & Add to fstab.

SMB credentials are written to `/etc/proxmount-creds-*` with mode `0600`.

## LXC Bind Mount Workflow

1. Select an LXC from the sidebar.
2. Click Add Bind Mount.
3. Select an active host NFS/SMB mount from the Host Path dropdown, or type a path manually.
4. Enter the container path.
5. Optionally select Read-Only or Include in Backup.
6. Click Add Bind Mount.

ProxMount automatically finds the next free mount key. For example, if `mp0` and `mp1` already exist, it creates `mp2`.

## API Summary

Authentication:

- `POST /auth/login`
- `POST /auth/logout`
- `GET /auth/me`

Host mounts:

- `GET /api/host/mounts`
- `POST /api/host/nfs/exports`
- `POST /api/host/test`
- `POST /api/host/nfs`
- `POST /api/host/smb`
- `DELETE /api/host/mounts`
- `POST /api/host/check-perms`

LXC:

- `GET /api/lxc`
- `GET /api/lxc/:vmid/mounts`
- `POST /api/lxc/:vmid/mounts`
- `DELETE /api/lxc/:vmid/mounts/:key`

## Security Notes

- Do not expose ProxMount directly to the internet.
- Use HTTPS if accessed outside a trusted admin network.
- Run behind a reverse proxy if remote browser access is needed.
- The app runs as root by design; treat access to port `8005` as privileged administrative access.
- Keep Proxmox host firewall rules tight.

## Troubleshooting

Check service logs:

```bash
journalctl -u proxmount.service -n 100 --no-pager
```

Check whether the app is reachable:

```bash
curl -i http://127.0.0.1:8005/auth/me
```

Expected unauthenticated response:

```json
{"ok":false}
```

Check NFS exports manually:

```bash
showmount -e <nfs-server>
```

Check active mounts:

```bash
mount | grep -E 'nfs|cifs'
```

Check LXC config:

```bash
pct config <vmid>
```

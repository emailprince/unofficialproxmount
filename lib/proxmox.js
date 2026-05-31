const { execSync, exec, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// ── helpers ──────────────────────────────────────────────────────────────────

function run(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 15000, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout.trim());
    });
  });
}

function runSync(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim();
  } catch (e) {
    return '';
  }
}

function runFile(command, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15000, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

function validateHost(host) {
  if (!host || typeof host !== 'string') return null;
  const trimmed = host.trim();
  if (!/^[a-zA-Z0-9._:-]+$/.test(trimmed)) return null;
  return trimmed;
}

// ── LXC discovery ────────────────────────────────────────────────────────────

function getLXCList() {
  try {
    const raw = runSync('pct list 2>/dev/null');
    const lines = raw.split('\n').slice(1).filter(Boolean);
    return lines.map(line => {
      const parts = line.trim().split(/\s+/);
      return { vmid: parts[0], status: parts[1], name: parts[2] || '' };
    });
  } catch {
    return [];
  }
}

function getLXCConfig(vmid) {
  try {
    const raw = runSync(`pct config ${vmid} 2>/dev/null`);
    return raw;
  } catch {
    return '';
  }
}

// ── mount point parsing ───────────────────────────────────────────────────────

// Parses mp lines like:
//   mp0: /host/path,mp=/container/path
//   mp1: /host/path,mp=/container/path,backup=0
function parseMountPoints(configRaw) {
  const mounts = [];
  const lines = configRaw.split('\n');
  for (const line of lines) {
    const m = line.match(/^(mp\d+):\s*(.+)$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2];
    const parts = val.split(',');
    const hostPath = parts[0].trim();
    const mpPart = parts.find(p => p.trim().startsWith('mp='));
    const containerPath = mpPart ? mpPart.split('=')[1].trim() : '';
    const backup = parts.find(p => p.trim().startsWith('backup='));
    const ro = parts.find(p => p.trim() === 'ro=1' || p.trim() === 'ro');
    mounts.push({
      key,
      hostPath,
      containerPath,
      backup: backup ? backup.split('=')[1] === '1' : true,
      readOnly: !!ro,
      raw: line,
    });
  }
  return mounts;
}

// ── NFS/SMB host-side management ──────────────────────────────────────────────

async function discoverNFSExports(host) {
  const server = validateHost(host);
  if (!server) throw new Error('Invalid NFS server host');

  const raw = await runFile('/usr/sbin/showmount', ['-e', server], { timeout: 12000 });
  const exports = raw.split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.toLowerCase().startsWith('export list for'))
    .map(line => {
      const parts = line.split(/\s+/);
      const path = parts.shift();
      const clients = parts.join(' ');
      return {
        path,
        clients,
        remote: `${server}:${path}`,
      };
    })
    .filter(entry => entry.path && entry.path.startsWith('/'));

  return { server, exports };
}

async function mountNFS({ hostPath, remote, options = 'defaults,_netdev' }) {
  // Ensure mount point exists on host
  await run(`mkdir -p "${hostPath}"`);
  // Check if already mounted
  const mounts = runSync('mount');
  if (mounts.includes(hostPath)) {
    return { already: true };
  }
  // /etc/fstab entry
  const fstabLine = `${remote}  ${hostPath}  nfs  ${options}  0  0`;
  await addFstabEntry(hostPath, fstabLine);
  await run(`mount "${hostPath}"`);
  return { mounted: true };
}

async function mountSMB({ hostPath, remote, username, password, options = 'defaults,_netdev' }) {
  await run(`mkdir -p "${hostPath}"`);
  const mounts = runSync('mount');
  if (mounts.includes(hostPath)) return { already: true };

  // credentials file
  const credFile = `/etc/proxmount-creds-${encodeCredPath(hostPath)}`;
  fs.writeFileSync(credFile, `username=${username}\npassword=${password}\n`, { mode: 0o600 });

  const opts = `${options},credentials=${credFile}`;
  const fstabLine = `${remote}  ${hostPath}  cifs  ${opts}  0  0`;
  await addFstabEntry(hostPath, fstabLine);
  await run(`mount "${hostPath}"`);
  return { mounted: true };
}

function encodeCredPath(p) {
  return p.replace(/\//g, '_').replace(/^_/, '');
}

async function addFstabEntry(hostPath, line) {
  const fstab = fs.readFileSync('/etc/fstab', 'utf8');
  if (fstab.includes(hostPath)) {
    // replace existing
    const updated = fstab.split('\n').map(l =>
      l.includes(hostPath) ? line : l
    ).join('\n');
    fs.writeFileSync('/etc/fstab', updated);
  } else {
    fs.appendFileSync('/etc/fstab', '\n' + line + '\n');
  }
}

async function unmountHost(hostPath) {
  await run(`umount -l "${hostPath}" 2>/dev/null || true`);
  // Remove fstab entry
  const fstab = fs.readFileSync('/etc/fstab', 'utf8');
  const updated = fstab.split('\n').filter(l => !l.includes(hostPath)).join('\n');
  fs.writeFileSync('/etc/fstab', updated);
  return { unmounted: true };
}

// ── LXC bind mount management ─────────────────────────────────────────────────

async function addLXCBindMount({ vmid, hostPath, containerPath, readOnly = false, backup = false }) {
  const cfg = getLXCConfig(vmid);
  // Find next free mpN key
  const used = (cfg.match(/^mp(\d+):/gm) || []).map(k => parseInt(k.replace('mp','').replace(':','')));
  let idx = 0;
  while (used.includes(idx)) idx++;
  const key = `mp${idx}`;
  const roFlag = readOnly ? ',ro=1' : '';
  const backupFlag = backup ? '' : ',backup=0';
  const val = `${hostPath},mp=${containerPath}${roFlag}${backupFlag}`;
  await run(`pct set ${vmid} -${key} "${val}"`);
  return { key, val };
}

async function removeLXCBindMount({ vmid, key }) {
  await run(`pct set ${vmid} --delete ${key}`);
  return { removed: true };
}

// ── status helpers ────────────────────────────────────────────────────────────

function getMountedPaths() {
  const raw = runSync('mount');
  return raw.split('\n').map(l => {
    const m = l.match(/^(\S+) on (\S+) type (\S+)/);
    if (!m) return null;
    return { device: m[1], path: m[2], type: m[3] };
  }).filter(Boolean);
}

function getFstabEntries() {
  try {
    const raw = fs.readFileSync('/etc/fstab', 'utf8');
    return raw.split('\n').filter(l => l.trim() && !l.startsWith('#') && (l.includes(' nfs ') || l.includes(' cifs ')));
  } catch {
    return [];
  }
}

module.exports = {
  getLXCList,
  getLXCConfig,
  parseMountPoints,
  discoverNFSExports,
  mountNFS,
  mountSMB,
  unmountHost,
  addLXCBindMount,
  removeLXCBindMount,
  getMountedPaths,
  getFstabEntries,
};

const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function run(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 20000, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout.trim());
    });
  });
}

// Creates a temp mount point, mounts, checks r/w, then unmounts & removes.
// Returns { success, readable, writable, latencyMs, error }
async function testMount({ type, remote, options = '', username = '', password = '' }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxmount-test-'));
  const start = Date.now();
  const result = { success: false, readable: false, writable: false, latencyMs: 0, error: null, tmpDir };

  try {
    let mountCmd;
    if (type === 'nfs') {
      const opts = options || 'defaults,_netdev,soft,timeo=30';
      mountCmd = `mount -t nfs -o ${opts} "${remote}" "${tmpDir}"`;
    } else if (type === 'smb' || type === 'cifs') {
      const credFile = path.join(os.tmpdir(), `proxmount-cred-${Date.now()}`);
      fs.writeFileSync(credFile, `username=${username}\npassword=${password}\n`, { mode: 0o600 });
      const opts = options || `defaults,_netdev,soft`;
      mountCmd = `mount -t cifs -o ${opts},credentials=${credFile} "${remote}" "${tmpDir}"`;
      result._credFile = credFile;
    } else {
      throw new Error(`Unknown type: ${type}`);
    }

    await run(mountCmd);
    result.latencyMs = Date.now() - start;

    // Read test
    try {
      fs.readdirSync(tmpDir);
      result.readable = true;
    } catch (e) {
      result.readable = false;
    }

    // Write test — create and remove a temp file
    const testFile = path.join(tmpDir, `.proxmount-rwtest-${Date.now()}`);
    try {
      fs.writeFileSync(testFile, 'proxmount-test');
      fs.unlinkSync(testFile);
      result.writable = true;
    } catch {
      result.writable = false;
    }

    // Check mount permissions via stat
    try {
      const statOut = await run(`stat -f -c "%T" "${tmpDir}"`);
      result.fsType = statOut;
    } catch {}

    result.success = true;
  } catch (e) {
    result.error = e.message;
  } finally {
    // Always unmount and cleanup
    try { await run(`umount -l "${tmpDir}" 2>/dev/null || true`); } catch {}
    try { fs.rmdirSync(tmpDir); } catch {}
    if (result._credFile) {
      try { fs.unlinkSync(result._credFile); } catch {}
    }
  }

  return result;
}

// Check r/w on an already-mounted path (for existing bind mounts)
function checkPermissions(mountPath) {
  const result = { exists: false, readable: false, writable: false, isMount: false };
  try {
    fs.accessSync(mountPath);
    result.exists = true;
    try { fs.readdirSync(mountPath); result.readable = true; } catch {}
    const testFile = path.join(mountPath, `.proxmount-rwcheck-${Date.now()}`);
    try {
      fs.writeFileSync(testFile, 'test');
      fs.unlinkSync(testFile);
      result.writable = true;
    } catch {}
    // Check if it's a mountpoint
    try {
      const { execSync } = require('child_process');
      execSync(`mountpoint -q "${mountPath}"`);
      result.isMount = true;
    } catch {}
  } catch {}
  return result;
}

module.exports = { testMount, checkPermissions };

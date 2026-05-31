const express = require('express');
const router = express.Router();
const px = require('../lib/proxmox');
const { testMount, checkPermissions } = require('../lib/mounttest');

// Auth guard middleware
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  res.status(401).json({ ok: false, error: 'Unauthorized' });
}

router.use(requireAuth);

// ── LXC ──────────────────────────────────────────────────────────────────────

router.get('/lxc', (req, res) => {
  try {
    const list = px.getLXCList();
    res.json({ ok: true, data: list });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/lxc/:vmid/mounts', (req, res) => {
  try {
    const cfg = px.getLXCConfig(req.params.vmid);
    const mounts = px.parseMountPoints(cfg);
    // Enrich with permission info on each host path
    const enriched = mounts.map(m => ({
      ...m,
      perms: checkPermissions(m.hostPath),
    }));
    res.json({ ok: true, data: enriched });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/lxc/:vmid/mounts', async (req, res) => {
  try {
    const { hostPath, containerPath, readOnly, backup } = req.body;
    if (!hostPath || !containerPath)
      return res.status(400).json({ ok: false, error: 'hostPath and containerPath required' });
    // Pre-check permissions on host path before committing
    const perms = checkPermissions(hostPath);
    if (!perms.exists)
      return res.status(400).json({ ok: false, error: `Host path does not exist: ${hostPath}` });
    if (!perms.readable)
      return res.status(400).json({ ok: false, error: `Host path is not readable: ${hostPath}` });
    const result = await px.addLXCBindMount({
      vmid: req.params.vmid, hostPath, containerPath,
      readOnly: !!readOnly, backup: !!backup,
    });
    res.json({ ok: true, data: { ...result, perms } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/lxc/:vmid/mounts/:key', async (req, res) => {
  try {
    const result = await px.removeLXCBindMount({ vmid: req.params.vmid, key: req.params.key });
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Host mounts ───────────────────────────────────────────────────────────────

router.get('/host/mounts', (req, res) => {
  try {
    const active = px.getMountedPaths().filter(m => ['nfs','nfs4','cifs'].includes(m.type));
    const fstab = px.getFstabEntries();
    // Enrich active mounts with permission info
    const enriched = active.map(m => ({ ...m, perms: checkPermissions(m.path) }));
    res.json({ ok: true, data: { active: enriched, fstab } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/host/nfs/exports', async (req, res) => {
  try {
    const { host } = req.body;
    if (!host) return res.status(400).json({ ok: false, error: 'host required' });
    const result = await px.discoverNFSExports(host);
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Test mount before committing to fstab
router.post('/host/test', async (req, res) => {
  try {
    const { type, remote, options, username, password } = req.body;
    if (!type || !remote)
      return res.status(400).json({ ok: false, error: 'type and remote required' });
    const result = await testMount({ type, remote, options, username, password });
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/host/nfs', async (req, res) => {
  try {
    const { hostPath, remote, options } = req.body;
    if (!hostPath || !remote)
      return res.status(400).json({ ok: false, error: 'hostPath and remote required' });
    const result = await px.mountNFS({ hostPath, remote, options });
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/host/smb', async (req, res) => {
  try {
    const { hostPath, remote, username, password, options } = req.body;
    if (!hostPath || !remote)
      return res.status(400).json({ ok: false, error: 'hostPath and remote required' });
    const result = await px.mountSMB({ hostPath, remote, username, password: password || '', options });
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/host/mounts', async (req, res) => {
  try {
    const { hostPath } = req.body;
    if (!hostPath) return res.status(400).json({ ok: false, error: 'hostPath required' });
    const result = await px.unmountHost(hostPath);
    res.json({ ok: true, data: result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Check permissions on any arbitrary path
router.post('/host/check-perms', (req, res) => {
  try {
    const { path } = req.body;
    if (!path) return res.status(400).json({ ok: false, error: 'path required' });
    res.json({ ok: true, data: checkPermissions(path) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;

const fs = require('fs');
const path = require('path');

const STATE_MAP = {
  R: 'running',
  S: 'sleeping',
  D: 'disk-sleep',
  Z: 'zombie',
  T: 'stopped',
  t: 'stopped',
  I: 'idle',
};

let uidCache = { ts: 0, map: new Map() };
let prevSnapshot = null;
let lastResult = null;
let lastResultTs = 0;
let inFlightPromise = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(min, max, val) {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

function resolveProcRoot() {
  const custom = (process.env.HOST_PROC_PATH || '').trim();
  if (custom && fs.existsSync(path.join(custom, 'stat'))) {
    return custom;
  }
  if (fs.existsSync('/host/proc/stat')) {
    return '/host/proc';
  }
  return '/proc';
}

function loadUidMap() {
  const now = Date.now();
  if (now - uidCache.ts < 60000 && uidCache.map.size > 0) {
    return uidCache.map;
  }

  const map = new Map();
  const candidates = ['/host/etc/passwd', '/etc/passwd'];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf-8');
      for (const line of content.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const parts = line.split(':');
        if (parts.length < 3) continue;
        const uid = parseInt(parts[2], 10);
        if (!Number.isNaN(uid) && !map.has(uid)) {
          map.set(uid, parts[0]);
        }
      }
      if (map.size > 0) break;
    } catch {
      // Ignore unreadable passwd candidates
    }
  }

  uidCache = { ts: now, map };
  return map;
}

function detectScope(procRoot) {
  if (procRoot !== '/proc') return 'host';
  if (process.pid === 1) return 'container';

  try {
    const comm = fs.existsSync('/proc/1/comm')
      ? fs.readFileSync('/proc/1/comm', 'utf-8').trim().toLowerCase()
      : '';
    const cmdline = fs.existsSync('/proc/1/cmdline')
      ? fs.readFileSync('/proc/1/cmdline', 'utf-8').replace(/\0/g, ' ').toLowerCase()
      : '';

    const containerInitBins = new Set(['node', 'npm', 'sh', 'ash', 'busybox']);
    if (containerInitBins.has(comm) && (cmdline.includes('index.js') || cmdline.includes('npm'))) {
      return 'container';
    }
  } catch {
    // Default to host if PID 1 inspection fails
  }

  return 'host';
}

function readCpuStat(procRoot) {
  const content = fs.readFileSync(path.join(procRoot, 'stat'), 'utf-8');
  const lines = content.split('\n');

  let total = 0;
  let idle = 0;
  let user = 0;
  let sys = 0;
  let cores = 0;

  for (const line of lines) {
    if (line.startsWith('cpu ')) {
      const nums = line
        .trim()
        .split(/\s+/)
        .slice(1)
        .map((n) => parseInt(n, 10) || 0);
      const u = nums[0] || 0;
      const nice = nums[1] || 0;
      const s = nums[2] || 0;
      const id = nums[3] || 0;
      const iowait = nums[4] || 0;
      const irq = nums[5] || 0;
      const softirq = nums[6] || 0;
      const steal = nums[7] || 0;

      user = u + nice;
      sys = s + irq + softirq;
      idle = id + iowait;
      total = user + sys + idle + steal;
    } else if (/^cpu\d+\s/.test(line)) {
      cores++;
    }
  }

  return {
    total,
    idle,
    user,
    sys,
    cores: Math.max(1, cores),
  };
}

function readMemInfo(procRoot) {
  const content = fs.readFileSync(path.join(procRoot, 'meminfo'), 'utf-8');
  const values = {};

  for (const line of content.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)/);
    if (match) {
      values[match[1]] = (parseInt(match[2], 10) || 0) * 1024;
    }
  }

  const total = values.MemTotal || 0;
  const free =
    values.MemAvailable !== undefined
      ? values.MemAvailable
      : (values.MemFree || 0) +
        (values.Buffers || 0) +
        (values.Cached || 0) +
        (values.SReclaimable || 0);
  const used = Math.max(0, total - free);

  return { total, used, free };
}

function readLoadAvgAndUptime(procRoot) {
  let loadAvg = [];
  let uptimeSec = 0;

  try {
    const rawLoad = fs.readFileSync(path.join(procRoot, 'loadavg'), 'utf-8').trim();
    loadAvg = rawLoad
      .split(/\s+/)
      .slice(0, 3)
      .map((v) => parseFloat(v))
      .filter((v) => Number.isFinite(v));
  } catch {
    loadAvg = [];
  }

  try {
    const rawUptime = fs.readFileSync(path.join(procRoot, 'uptime'), 'utf-8').trim();
    const val = parseFloat(rawUptime.split(/\s+/)[0]);
    if (Number.isFinite(val)) uptimeSec = Math.floor(val);
  } catch {
    uptimeSec = 0;
  }

  return { loadAvg, uptimeSec };
}

function snapshotProcesses(procRoot, uidMap) {
  const entries = fs.readdirSync(procRoot, { withFileTypes: true });
  const procs = new Map();

  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const pid = parseInt(entry.name, 10);
    const pidDir = path.join(procRoot, entry.name);

    try {
      const statStr = fs.readFileSync(path.join(pidDir, 'stat'), 'utf-8');
      const lparen = statStr.indexOf('(');
      const rparen = statStr.lastIndexOf(')');
      if (lparen === -1 || rparen === -1 || rparen <= lparen) continue;

      const comm = statStr.slice(lparen + 1, rparen);
      const rest = statStr.slice(rparen + 2).trim().split(/\s+/);
      if (rest.length < 22) continue;

      const stateChar = rest[0];
      const state = STATE_MAP[stateChar] || stateChar || 'unknown';
      const utime = Number(rest[11]) || 0;
      const stime = Number(rest[12]) || 0;
      const starttime = rest[19] || '0';
      const rssPages = Number(rest[21]) || 0;

      let user = 'root';
      let rssBytes = rssPages * 4096;

      try {
        const statusStr = fs.readFileSync(path.join(pidDir, 'status'), 'utf-8');
        const uidMatch = statusStr.match(/^Uid:\s+(\d+)/m);
        if (uidMatch) {
          const uid = parseInt(uidMatch[1], 10);
          user = uidMap.get(uid) || `uid:${uid}`;
        }
        const rssMatch = statusStr.match(/^VmRSS:\s+(\d+)\s+kB/m);
        if (rssMatch) {
          rssBytes = (parseInt(rssMatch[1], 10) || 0) * 1024;
        }
      } catch {
        // Fallback cleanly if status is unreadable
      }

      let name = `[${comm}]`;
      try {
        const rawCmd = fs.readFileSync(path.join(pidDir, 'cmdline'), 'utf-8');
        const cleanCmd = rawCmd.replace(/\0+/g, ' ').trim();
        if (cleanCmd) {
          name = cleanCmd.length > 240 ? cleanCmd.slice(0, 237) + '...' : cleanCmd;
        }
      } catch {
        // Keep [comm] for kernel threads or exited processes
      }

      const key = `${pid}:${starttime}`;
      procs.set(key, {
        key,
        pid,
        name,
        user,
        state,
        rssBytes,
        procTicks: utime + stime,
      });
    } catch {
      // Process may have exited during enumeration
    }
  }

  return procs;
}

function takeSnapshot(procRoot, uidMap) {
  return {
    ts: Date.now(),
    procRoot,
    cpu: readCpuStat(procRoot),
    procs: snapshotProcesses(procRoot, uidMap),
  };
}

async function collectHostHtop() {
  const now = Date.now();
  if (lastResult && now - lastResultTs < 300) {
    return lastResult;
  }
  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    const startNow = Date.now();
    const procRoot = resolveProcRoot();
    const uidMap = loadUidMap();
    const scope = detectScope(procRoot);

    let baseSnap = prevSnapshot;
    let currSnap;

    if (!baseSnap || baseSnap.procRoot !== procRoot || startNow - baseSnap.ts > 30000) {
      baseSnap = takeSnapshot(procRoot, uidMap);
      await sleep(250);
      currSnap = takeSnapshot(procRoot, uidMap);
    } else {
      currSnap = takeSnapshot(procRoot, uidMap);
    }

    const rawDeltaTotal = currSnap.cpu.total - baseSnap.cpu.total;
    if (rawDeltaTotal > 0 || !prevSnapshot || prevSnapshot.procRoot !== procRoot) {
      prevSnapshot = currSnap;
    }

    const mem = readMemInfo(procRoot);
    const { loadAvg, uptimeSec } = readLoadAvgAndUptime(procRoot);

    const cores = currSnap.cpu.cores;
    let cpuLoad = 0;
    let cpuUser = 0;
    let cpuSys = 0;

    if (rawDeltaTotal > 0) {
      const deltaIdle = Math.max(0, currSnap.cpu.idle - baseSnap.cpu.idle);
      const deltaUser = Math.max(0, currSnap.cpu.user - baseSnap.cpu.user);
      const deltaSys = Math.max(0, currSnap.cpu.sys - baseSnap.cpu.sys);
      cpuLoad = round1(clamp(0, 100, ((rawDeltaTotal - deltaIdle) / rawDeltaTotal) * 100));
      cpuUser = round1(clamp(0, 100, (deltaUser / rawDeltaTotal) * 100));
      cpuSys = round1(clamp(0, 100, (deltaSys / rawDeltaTotal) * 100));
    } else if (lastResult && lastResult.procSource === procRoot && lastResult.cpu) {
      cpuLoad = lastResult.cpu.load;
      cpuUser = lastResult.cpu.user;
      cpuSys = lastResult.cpu.sys;
    }

    const processes = [];
    for (const [key, currProc] of currSnap.procs.entries()) {
      const prevProc = baseSnap.procs.get(key);
      const deltaProc = prevProc ? Math.max(0, currProc.procTicks - prevProc.procTicks) : 0;
      const procCpu =
        rawDeltaTotal > 0
          ? round1(clamp(0, cores * 100, (deltaProc / rawDeltaTotal) * 100 * cores))
          : 0;
      const procMem = mem.total > 0 ? round1((currProc.rssBytes / mem.total) * 100) : 0;

      processes.push({
        pid: currProc.pid,
        name: currProc.name,
        cpu: procCpu,
        mem: procMem,
        memRssBytes: currProc.rssBytes,
        user: currProc.user,
        state: currProc.state,
      });
    }

    const result = {
      scope,
      procSource: procRoot,
      cpu: {
        load: cpuLoad,
        user: cpuUser,
        sys: cpuSys,
        cores,
      },
      mem,
      loadAvg,
      uptimeSec,
      processes,
    };

    lastResult = result;
    lastResultTs = Date.now();
    return result;
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}

module.exports = {
  collectHostHtop,
  resolveProcRoot,
};

const express = require('express');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const si = require('systeminformation');
const router = express.Router();
const { docker } = require('../docker');
const { collectHostHtop, resolveProcRoot } = require('../lib/hostHtop');

const MAX_EVENT_BYTES = 2 * 1024 * 1024;

// GET /api/system/logs - Fetch recent Docker daemon events and system info
router.get('/logs', async (req, res) => {
  try {
    const info = await docker.info().catch(() => ({}));
    const version = await docker.version().catch(() => ({}));

    // Fetch Docker events from past 24 hours
    const nowSec = Math.floor(Date.now() / 1000);
    const since = nowSec - 24 * 60 * 60;
    const eventStream = await docker.getEvents({ since, until: nowSec });

    let rawEvents = '';
    let receivedBytes = 0;
    let responded = false;
    const decoder = new StringDecoder('utf8');

    const cleanupStream = () => {
      clearTimeout(safetyTimer);
      try {
        eventStream.destroy();
      } catch (e) {}
    };

    const finish = () => {
      if (responded) return;
      responded = true;
      rawEvents += decoder.end();
      cleanupStream();
      if (res.writableEnded || res.destroyed) return;

      const events = rawEvents
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch (e) {
            return null;
          }
        })
        .filter(Boolean);

      res.json({
        systemInfo: {
          serverVersion: version.Version || 'Unknown',
          operatingSystem: info.OperatingSystem || 'Unknown',
          containersTotal: info.Containers || 0,
          containersRunning: info.ContainersRunning || 0,
          containersStopped: info.ContainersStopped || 0,
          images: info.Images || 0,
          ncpu: info.NCPU || 0,
          memTotal: info.MemTotal || 0,
        },
        events,
      });
    };

    const safetyTimer = setTimeout(finish, 2000);

    req.on('close', () => {
      if (!responded) {
        responded = true;
        cleanupStream();
      }
    });

    eventStream.on('data', (chunk) => {
      if (responded) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (receivedBytes + buf.length > MAX_EVENT_BYTES) {
        const remaining = MAX_EVENT_BYTES - receivedBytes;
        if (remaining > 0) {
          rawEvents += decoder.write(buf.subarray(0, remaining));
          receivedBytes += remaining;
        }
        finish();
        return;
      }
      receivedBytes += buf.length;
      rawEvents += decoder.write(buf);
    });

    eventStream.on('end', finish);

    eventStream.on('error', (err) => {
      if (!responded) {
        responded = true;
        cleanupStream();
        if (!res.writableEnded && !res.destroyed) {
          res.status(500).json({ error: `Failed to fetch system logs: ${err.message}` });
        }
      }
    });
  } catch (err) {
    if (!res.writableEnded && !res.destroyed) {
      res.status(500).json({ error: `Failed to fetch system logs: ${err.message}` });
    }
  }
});

// GET /api/system/htop - Fetch running processes and system resources from host /proc
router.get('/htop', async (req, res) => {
  try {
    const procRoot = resolveProcRoot();
    if (fs.existsSync(path.join(procRoot, 'stat'))) {
      const htopData = await collectHostHtop();
      return res.json(htopData);
    }

    // Fallback for non-Linux development hosts
    const processes = await si.processes();
    const cpu = await si.currentLoad();
    const mem = await si.mem();

    res.json({
      scope: 'host',
      procSource: 'systeminformation',
      cpu: {
        load: cpu.currentLoad,
        user: cpu.currentLoadUser,
        sys: cpu.currentLoadSystem,
        cores: cpu.cpus ? cpu.cpus.length : 1,
      },
      mem: {
        total: mem.total,
        used: mem.active,
        free: mem.available,
      },
      loadAvg: [0, 0, 0],
      uptimeSec: Math.floor(si.time().uptime || 0),
      processes: processes.list.map((p) => ({
        pid: p.pid,
        name: p.name,
        cpu: p.cpu,
        mem: p.mem,
        memRssBytes: p.memRss ? p.memRss * 1024 : 0,
        user: p.user,
        state: p.state,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch htop data: ${err.message}` });
  }
});

module.exports = router;

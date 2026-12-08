const express = require('express');
const router = express.Router();
const { docker } = require('../docker');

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
    let responded = false;

    const finish = () => {
      if (responded) return;
      responded = true;
      clearTimeout(safetyTimer);
      try {
        eventStream.destroy();
      } catch (e) {}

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

    eventStream.on('data', (chunk) => {
      rawEvents += chunk.toString('utf-8');
    });

    eventStream.on('end', finish);

    eventStream.on('error', (err) => {
      if (!responded) {
        responded = true;
        clearTimeout(safetyTimer);
        res.status(500).json({ error: `Failed to fetch system logs: ${err.message}` });
      }
    });
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch system logs: ${err.message}` });
  }
});

const fs = require('fs');
const si = require('systeminformation');
const { collectHostHtop } = require('../lib/hostHtop');

// GET /api/system/htop - Fetch running processes and system resources from host /proc
router.get('/htop', async (req, res) => {
  try {
    if (fs.existsSync('/host/proc/stat') || fs.existsSync('/proc/stat')) {
      const htopData = await collectHostHtop();
      return res.json(htopData);
    }

    // Fallback for non-Linux development hosts
    const processes = await si.processes();
    const cpu = await si.currentLoad();
    const mem = await si.mem();

    res.json({
      scope: 'host',
      cpu: {
        load: cpu.currentLoad,
        user: cpu.currentLoadUser,
        sys: cpu.currentLoadSystem,
      },
      mem: {
        total: mem.total,
        used: mem.active,
        free: mem.available,
      },
      processes: processes.list.map((p) => ({
        pid: p.pid,
        name: p.name,
        cpu: p.cpu,
        mem: p.mem,
        user: p.user,
        state: p.state,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: `Failed to fetch htop data: ${err.message}` });
  }
});

module.exports = router;

const url = require('url');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { docker } = require('../docker');

const AGENT_SECRET_TOKEN = process.env.AGENT_SECRET_TOKEN || '1';
const VALID_ID_REGEX = /^[a-zA-Z0-9_.-]{1,128}$/;

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function setupLogStreamWebSocket(wss) {
  wss.on('connection', async (ws, req) => {
    const parsedUrl = url.parse(req.url, true);
    const pathname = parsedUrl.pathname || '';
    const token = parsedUrl.query.token;

    const sendJson = (obj) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    };

    const match = pathname.match(/\/api\/containers\/([^\/]+)\/logs/);
    if (!match || !VALID_ID_REGEX.test(match[1])) {
      sendJson({ type: 'error', data: 'Invalid logs endpoint path' });
      return ws.close(1002, 'Invalid path');
    }

    const containerId = match[1];

    let isAuthorized = false;
    if (token && safeEqual(token, AGENT_SECRET_TOKEN)) {
      isAuthorized = true;
    } else if (token) {
      try {
        const decoded = jwt.verify(String(token), AGENT_SECRET_TOKEN, { algorithms: ['HS256'] });
        if (decoded && decoded.scope === 'ws-logs' && decoded.containerId === containerId) {
          isAuthorized = true;
        }
      } catch (e) {}
    }

    if (!isAuthorized) {
      sendJson({ type: 'error', data: 'Unauthorized WebSocket connection' });
      return ws.close(1008, 'Unauthorized');
    }

    try {
      const container = docker.getContainer(containerId);
      const info = await container.inspect().catch(() => null);
      const isTty = !!(info && info.Config && info.Config.Tty);

      const logStream = await container.logs({
        follow: true,
        stdout: true,
        stderr: true,
        tail: 100,
        timestamps: true,
      });

      if (ws.readyState !== ws.OPEN) {
        if (logStream && typeof logStream.destroy === 'function') {
          logStream.destroy();
        }
        return;
      }

      sendJson({ type: 'info', data: `=== Stream connected for container ${containerId} ===\n` });

      let pending = Buffer.alloc(0);

      logStream.on('data', (chunk) => {
        if (isTty) {
          sendJson({ type: 'log', data: chunk.toString('utf8') });
          return;
        }

        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pending = Buffer.concat([pending, buf]);

        while (pending.length >= 8) {
          const isValidHeader =
            (pending[0] === 1 || pending[0] === 2) &&
            pending[1] === 0 &&
            pending[2] === 0 &&
            pending[3] === 0;

          if (!isValidHeader) {
            sendJson({ type: 'log', data: pending.toString('utf8') });
            pending = Buffer.alloc(0);
            break;
          }

          const payloadLen = pending.readUInt32BE(4);
          if (pending.length < 8 + payloadLen) {
            break;
          }

          const frameText = pending.subarray(8, 8 + payloadLen).toString('utf8');
          pending = pending.subarray(8 + payloadLen);
          sendJson({ type: 'log', data: frameText });
        }
      });

      logStream.on('end', () => {
        if (pending.length > 0) {
          sendJson({ type: 'log', data: pending.toString('utf8') });
          pending = Buffer.alloc(0);
        }
        sendJson({ type: 'info', data: '\n=== Log stream ended ===' });
        if (ws.readyState === ws.OPEN) {
          ws.close();
        }
      });

      logStream.on('error', (err) => {
        sendJson({ type: 'error', data: `Log stream error: ${err.message}` });
        if (ws.readyState === ws.OPEN) {
          ws.close();
        }
      });

      ws.on('close', () => {
        if (logStream && typeof logStream.destroy === 'function') {
          logStream.destroy();
        }
      });
    } catch (err) {
      sendJson({ type: 'error', data: `Container error: ${err.message}` });
      if (ws.readyState === ws.OPEN) {
        ws.close();
      }
    }
  });
}

module.exports = setupLogStreamWebSocket;

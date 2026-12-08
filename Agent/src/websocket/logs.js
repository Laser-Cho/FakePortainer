const url = require('url');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { StringDecoder } = require('string_decoder');
const { docker } = require('../docker');

const AGENT_SECRET_TOKEN = process.env.AGENT_SECRET_TOKEN || '1';
const VALID_ID_REGEX = /^[a-zA-Z0-9_.-]{1,128}$/;
const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_BYTES = 2 * 1024 * 1024;

function safeEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function setupLogStreamWebSocket(wss) {
  wss.on('error', (err) => {
    console.error('[WS Server Error]', err.message);
  });

  wss.on('connection', async (ws, req) => {
    const parsedUrl = url.parse(req.url, true);
    const pathname = parsedUrl.pathname || '';
    const token = parsedUrl.query.token;

    let logStream = null;
    let heartbeatTimer = null;
    let resumeTimer = null;
    let expTimer = null;
    let cleanedUp = false;

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (resumeTimer) {
        clearInterval(resumeTimer);
        resumeTimer = null;
      }
      if (expTimer) {
        clearTimeout(expTimer);
        expTimer = null;
      }
      if (logStream && typeof logStream.destroy === 'function') {
        logStream.destroy();
        logStream = null;
      }
    };

    ws.on('error', (err) => {
      console.error('[WS Client Error]', err.message);
      cleanup();
    });
    ws.on('close', cleanup);

    const sendJson = (obj) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    };

    const match = pathname.match(/^\/api\/containers\/([^\/]+)\/logs$/);
    if (!match || match[1] === '.' || match[1] === '..' || !VALID_ID_REGEX.test(match[1])) {
      sendJson({ type: 'error', data: 'Invalid logs endpoint path' });
      return ws.close(1002, 'Invalid path');
    }

    const containerId = match[1];

    let isAuthorized = false;
    let tokenExpMs = null;
    if (token && safeEqual(token, AGENT_SECRET_TOKEN)) {
      isAuthorized = true;
    } else if (token) {
      try {
        const decoded = jwt.verify(String(token), AGENT_SECRET_TOKEN, { algorithms: ['HS256'] });
        if (decoded && decoded.scope === 'ws-logs' && decoded.containerId === containerId) {
          isAuthorized = true;
          if (typeof decoded.exp === 'number') {
            tokenExpMs = decoded.exp * 1000 - Date.now();
          }
        }
      } catch (e) {}
    }

    if (!isAuthorized) {
      sendJson({ type: 'error', data: 'Unauthorized WebSocket connection' });
      return ws.close(1008, 'Unauthorized');
    }

    if (tokenExpMs !== null) {
      if (tokenExpMs <= 0) {
        sendJson({ type: 'error', data: 'WebSocket session token expired' });
        return ws.close(1008, 'Token expired');
      }
      expTimer = setTimeout(() => {
        sendJson({ type: 'info', data: '\n=== WebSocket session token expired ===' });
        cleanup();
        if (ws.readyState === ws.OPEN) {
          ws.close(1008, 'Token expired');
        }
      }, tokenExpMs);
    }

    try {
      const container = docker.getContainer(containerId);
      const info = await container.inspect().catch(() => null);
      const isTty = !!(info && info.Config && info.Config.Tty);

      const stream = await container.logs({
        follow: true,
        stdout: true,
        stderr: true,
        tail: 100,
        timestamps: true,
      });
      logStream = stream;

      if (cleanedUp || ws.readyState !== ws.OPEN) {
        cleanup();
        return;
      }

      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
      });
      heartbeatTimer = setInterval(() => {
        if (!ws.isAlive) {
          cleanup();
          ws.terminate();
          return;
        }
        ws.isAlive = false;
        if (ws.readyState === ws.OPEN) {
          ws.ping();
        }
      }, 30000);

      sendJson({ type: 'info', data: `=== Stream connected for container ${containerId} ===\n` });

      let pending = Buffer.alloc(0);
      const ttyDecoder = new StringDecoder('utf8');
      const fallbackDecoder = new StringDecoder('utf8');
      let pausedSince = 0;

      const checkBackpressure = () => {
        if (!logStream || typeof logStream.pause !== 'function') return;
        if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES && !resumeTimer) {
          logStream.pause();
          pausedSince = Date.now();
          resumeTimer = setInterval(() => {
            if (cleanedUp || ws.readyState !== ws.OPEN) {
              cleanup();
              return;
            }
            if (ws.bufferedAmount <= MAX_WS_BUFFERED_BYTES / 2) {
              clearInterval(resumeTimer);
              resumeTimer = null;
              if (logStream && typeof logStream.resume === 'function') {
                logStream.resume();
              }
            } else if (Date.now() - pausedSince > 30000) {
              cleanup();
              ws.close(1008, 'Slow consumer');
            }
          }, 100);
        }
      };

      logStream.on('data', (chunk) => {
        if (cleanedUp) return;
        if (isTty) {
          const text = ttyDecoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (text) sendJson({ type: 'log', data: text });
          checkBackpressure();
          return;
        }

        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pending = Buffer.concat([pending, buf]);

        if (pending.length > MAX_PENDING_BYTES) {
          const flushed = fallbackDecoder.write(pending);
          if (flushed) sendJson({ type: 'log', data: flushed });
          pending = Buffer.alloc(0);
          checkBackpressure();
          return;
        }

        while (pending.length >= 8) {
          const isValidHeader =
            (pending[0] === 1 || pending[0] === 2) &&
            pending[1] === 0 &&
            pending[2] === 0 &&
            pending[3] === 0;

          if (!isValidHeader) {
            const text = fallbackDecoder.write(pending);
            if (text) sendJson({ type: 'log', data: text });
            pending = Buffer.alloc(0);
            break;
          }

          const payloadLen = pending.readUInt32BE(4);
          if (payloadLen > MAX_PENDING_BYTES) {
            const flushed = fallbackDecoder.write(pending);
            if (flushed) sendJson({ type: 'log', data: flushed });
            pending = Buffer.alloc(0);
            break;
          }
          if (pending.length < 8 + payloadLen) {
            break;
          }

          const frameText = pending.subarray(8, 8 + payloadLen).toString('utf8');
          pending =
            pending.length > 8 + payloadLen
              ? Buffer.from(pending.subarray(8 + payloadLen))
              : Buffer.alloc(0);
          sendJson({ type: 'log', data: frameText });
        }

        checkBackpressure();
      });

      logStream.on('end', () => {
        if (isTty) {
          const tail = ttyDecoder.end();
          if (tail) sendJson({ type: 'log', data: tail });
        } else {
          if (pending.length > 0) {
            const rem = fallbackDecoder.write(pending);
            if (rem) sendJson({ type: 'log', data: rem });
            pending = Buffer.alloc(0);
          }
          const tail = fallbackDecoder.end();
          if (tail) sendJson({ type: 'log', data: tail });
        }
        sendJson({ type: 'info', data: '\n=== Log stream ended ===' });
        cleanup();
        if (ws.readyState === ws.OPEN) {
          ws.close();
        }
      });

      logStream.on('error', (err) => {
        sendJson({ type: 'error', data: `Log stream error: ${err.message}` });
        cleanup();
        if (ws.readyState === ws.OPEN) {
          ws.close();
        }
      });
    } catch (err) {
      cleanup();
      sendJson({ type: 'error', data: `Container error: ${err.message}` });
      if (ws.readyState === ws.OPEN) {
        ws.close();
      }
    }
  });
}

module.exports = setupLogStreamWebSocket;

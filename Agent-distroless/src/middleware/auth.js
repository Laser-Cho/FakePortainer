const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const AGENT_SECRET_TOKEN = process.env.AGENT_SECRET_TOKEN || '1';

function safeEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

const authMiddleware = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({ error: 'Authorization header is missing' });
  }

  const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : authHeader;

  if (safeEqual(token, AGENT_SECRET_TOKEN)) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, AGENT_SECRET_TOKEN, { algorithms: ['HS256'] });
    if (!decoded || typeof decoded !== 'object' || decoded.scope === 'ws-logs') {
      return res.status(403).json({ error: 'WebSocket log token cannot be used for HTTP API access' });
    }
    const role = typeof decoded.role === 'string' ? decoded.role.toLowerCase() : '';
    const allowedReadRoles = ['admin', 'user', 'monitor'];
    const allowedWriteRoles = ['admin', 'user'];
    if (!allowedReadRoles.includes(role)) {
      return res.status(403).json({ error: 'Insufficient role permissions' });
    }
    if (req.method !== 'GET' && !allowedWriteRoles.includes(role)) {
      return res.status(403).json({ error: 'Monitor role cannot perform write actions' });
    }
    req.user = decoded;
    return next();
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired authorization token' });
  }
};

module.exports = authMiddleware;

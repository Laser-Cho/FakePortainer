import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { SystemLogCategory, SystemLogItem, SystemLogLevel } from '../types';
import { computeLogChainHash, decryptBufferAuto, encryptTextGCM, normalizeIp, writeFileAtomic } from './cryptoUtil';

const LEGACY_HEADER = Buffer.from('DWPTSYSLOG:', 'utf-8');
const LEGACY_KEY = crypto.createHash('sha256').update('DockWatch_SysLog_Key_2026').digest();
const LEGACY_IV = crypto.createHash('md5').update('DockWatch_SysLog_IV_2026').digest();

const LONG_RETENTION_CATEGORIES: SystemLogCategory[] = [
  'LOGIN_SUCCESS',
  'LOGIN_FAILURE',
  'ACCESS_DENIED',
  'ROLE_CHANGE',
  'USER_MGMT',
  'SECURITY_ALERT',
  'LOG_REVIEW',
];

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return normalizeIp(first);
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return normalizeIp(realIp);

  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return normalizeIp(cfIp);

  return '127.0.0.1';
}

function getSystemLogsFilePath(): string {
  const envPath = process.env.SYSTEM_LOG_PATH?.trim();
  if (envPath) {
    try {
      if (fs.existsSync(envPath)) {
        const stat = fs.statSync(envPath);
        if (stat.isFile()) return envPath;
        if (stat.isDirectory()) {
          const innerFile = path.join(envPath, 'system_logs.bin');
          if (!fs.existsSync(innerFile)) {
            fs.writeFileSync(innerFile, '');
          }
          return innerFile;
        }
      }
      const parentDir = path.dirname(envPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
    } catch {}
    return envPath;
  }

  const candidates = [
    '/app/data/system_logs.bin',
    path.join(process.cwd(), 'data', 'system_logs.bin'),
    path.join(process.cwd(), 'system_logs.bin'),
    path.join(process.cwd(), '..', 'data', 'system_logs.bin'),
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const stat = fs.statSync(p);
        if (stat.isFile()) return p;
        if (stat.isDirectory()) {
          const innerFile = path.join(p, 'system_logs.bin');
          if (!fs.existsSync(innerFile)) {
            fs.writeFileSync(innerFile, '');
          }
          return innerFile;
        }
      }
    } catch (e) {}
  }

  const defaultDir = path.join(process.cwd(), 'data');
  try {
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }
  } catch (e) {}
  const targetPath = process.env.SYSTEM_LOG_PATH || path.join(defaultDir, 'system_logs.bin');
  try {
    const parentDir = path.dirname(targetPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    if (!fs.existsSync(targetPath)) {
      fs.writeFileSync(targetPath, '');
    }
  } catch (e) {}
  return targetPath;
}

export function readSystemLogsStrict(): SystemLogItem[] {
  const filePath = getSystemLogsFilePath();
  if (!fs.existsSync(filePath)) return [];
  const buffer = fs.readFileSync(filePath);
  if (buffer.length === 0) return [];

  const jsonStr = decryptBufferAuto(buffer, 'syslogs', {
    header: LEGACY_HEADER,
    key: LEGACY_KEY,
    iv: LEGACY_IV,
  });
  return JSON.parse(jsonStr || '[]');
}

export function readSystemLogs(): SystemLogItem[] {
  try {
    return readSystemLogsStrict();
  } catch (e) {
    console.error('[SystemLogStore] Failed to read system logs', e);
    return [];
  }
}

function getChainType(category: SystemLogCategory): 'AUTH' | 'GENERAL' {
  return LONG_RETENTION_CATEGORIES.includes(category) ? 'AUTH' : 'GENERAL';
}

function applyRetentionPolicy(logs: SystemLogItem[]): SystemLogItem[] {
  const generalDays = Math.max(365, parseInt(process.env.LOG_RETENTION_DAYS || '365', 10) || 365);
  const authDays = Math.max(1825, parseInt(process.env.AUTH_LOG_RETENTION_DAYS || '1825', 10) || 1825);
  const now = Date.now();
  const generalCutoff = now - generalDays * 24 * 60 * 60 * 1000;
  const authCutoff = now - authDays * 24 * 60 * 60 * 1000;

  return logs
    .filter((item) => {
      const ts = new Date(item.timestamp).getTime();
      if (isNaN(ts)) return true;
      // Legacy items without chainType keep authCutoff (5y) so old single-chain logs do not lose middle links
      const useAuthCutoff = !item.chainType || item.chainType === 'AUTH';
      const cutoff = useAuthCutoff ? authCutoff : generalCutoff;
      return ts >= cutoff;
    })
    .slice(0, 100000);
}

function writeSystemLogs(logs: SystemLogItem[]): void {
  const filePath = getSystemLogsFilePath();
  const retained = applyRetentionPolicy(logs);
  const binaryBuffer = encryptTextGCM(JSON.stringify(retained), 'syslogs');
  writeFileAtomic(filePath, binaryBuffer, 0o600);
}

export function addSystemLog(entry: {
  clientIp: string;
  user: string;
  userRealName?: string;
  category: SystemLogCategory;
  level?: SystemLogLevel;
  action: string;
  detail: string;
}): SystemLogItem {
  let logs: SystemLogItem[];
  try {
    logs = readSystemLogsStrict();
  } catch (err) {
    console.error('[SystemLogStore] Skipping write to avoid overwriting unreadable log store', err);
    return {
      id: `syslog-unsaved-${Date.now()}`,
      timestamp: new Date().toISOString(),
      clientIp: normalizeIp(entry.clientIp || '127.0.0.1'),
      user: entry.user || 'anonymous',
      userRealName: entry.userRealName,
      category: entry.category,
      chainType: getChainType(entry.category),
      level: entry.level || 'INFO',
      action: entry.action,
      detail: entry.detail,
    };
  }
  const chainType = getChainType(entry.category);
  const prevSameChain = logs.find((l) => l.chainType === chainType && !!l.entryHash);
  const prevHash = prevSameChain?.entryHash || 'GENESIS';

  const basePayload = {
    id: `syslog-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    clientIp: normalizeIp(entry.clientIp || '127.0.0.1'),
    user: entry.user || 'anonymous',
    userRealName: entry.userRealName,
    category: entry.category,
    chainType,
    level:
      entry.level ||
      (entry.category === 'LOGIN_FAILURE' || entry.category === 'ACCESS_DENIED' || entry.category === 'SECURITY_ALERT'
        ? 'WARN'
        : 'INFO'),
    action: entry.action,
    detail: entry.detail,
  };

  const entryHash = computeLogChainHash(prevHash, basePayload);
  const newLog: SystemLogItem = {
    ...basePayload,
    prevHash,
    entryHash,
  };

  // Add at the beginning (newest first)
  logs.unshift(newLog);
  writeSystemLogs(logs);
  return newLog;
}

export function verifySystemLogsIntegrity(): {
  valid: boolean;
  totalLogs: number;
  verifiedCount: number;
  legacyUnchainedCount: number;
  tamperedIds: string[];
} {
  const logs = readSystemLogs();
  // Stored newest-first; verify oldest -> newest
  const chronological = [...logs].reverse();
  const tamperedIds: string[] = [];
  let legacyUnchainedCount = 0;

  let anySeenChained = false;
  const chainStates = {
    LEGACY: { verifiedCount: 0, seenChained: false, expectedPrevHash: 'GENESIS' },
    AUTH: { verifiedCount: 0, seenChained: false, expectedPrevHash: 'GENESIS' },
    GENERAL: { verifiedCount: 0, seenChained: false, expectedPrevHash: 'GENESIS' },
  };

  for (const item of chronological) {
    if (!item.entryHash) {
      if (anySeenChained) {
        tamperedIds.push(item.id);
      } else {
        legacyUnchainedCount++;
      }
      chainStates.LEGACY.expectedPrevHash = 'GENESIS';
      continue;
    }

    const chainKey: 'LEGACY' | 'AUTH' | 'GENERAL' = item.chainType || 'LEGACY';
    const state = chainStates[chainKey];

    const { prevHash, entryHash, ...rest } = item;
    const recomputed = computeLogChainHash(prevHash || 'GENESIS', rest);
    if (recomputed !== entryHash || (state.seenChained && prevHash !== state.expectedPrevHash)) {
      tamperedIds.push(item.id);
    } else {
      state.verifiedCount++;
    }
    anySeenChained = true;
    state.seenChained = true;
    state.expectedPrevHash = entryHash;
  }

  const verifiedCount =
    chainStates.LEGACY.verifiedCount + chainStates.AUTH.verifiedCount + chainStates.GENERAL.verifiedCount;

  return {
    valid: tamperedIds.length === 0,
    totalLogs: logs.length,
    verifiedCount,
    legacyUnchainedCount,
    tamperedIds,
  };
}

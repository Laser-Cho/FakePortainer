import fs from 'fs';
import path from 'path';
import { writeFileAtomic } from './cryptoUtil';

export interface AppSettings {
  showVersions: boolean;
}

const DEFAULT_SETTINGS: AppSettings = {
  showVersions: true,
};

function getSettingsFilePath(): string {
  const envPath = process.env.SETTINGS_PATH?.trim();
  if (envPath) {
    try {
      if (fs.existsSync(envPath) && fs.statSync(envPath).isDirectory()) {
        return path.join(envPath, 'settings.json');
      }
      const parentDir = path.dirname(envPath);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
    } catch {}
    return envPath;
  }

  const candidates = [
    '/app/data/settings.json',
    path.join(process.cwd(), 'data', 'settings.json'),
    path.join(process.cwd(), 'settings.json'),
    path.join(process.cwd(), '..', 'data', 'settings.json'),
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const stat = fs.statSync(p);
        if (stat.isFile()) return p;
        if (stat.isDirectory()) {
          return path.join(p, 'settings.json');
        }
      }
    } catch {}
  }

  const defaultDir = fs.existsSync('/app/data')
    ? '/app/data'
    : path.join(process.cwd(), 'data');
  try {
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }
  } catch {}
  return path.join(defaultDir, 'settings.json');
}

export function getAppSettings(): AppSettings {
  const filePath = getSettingsFilePath();
  try {
    if (!fs.existsSync(filePath)) return { ...DEFAULT_SETTINGS };
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      showVersions:
        typeof parsed?.showVersions === 'boolean' ? parsed.showVersions : DEFAULT_SETTINGS.showVersions,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function updateAppSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getAppSettings();
  const next: AppSettings = {
    showVersions: typeof patch.showVersions === 'boolean' ? patch.showVersions : current.showVersions,
  };

  const filePath = getSettingsFilePath();
  writeFileAtomic(filePath, JSON.stringify(next, null, 2) + '\n', 0o600);
  return next;
}

import { AgentConfig, NodePermission, UserRole } from './types';

export function normalizeNodeUrl(url: string): string {
  let clean = String(url || '').trim();
  if (!clean) return '';
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  try {
    const parsed = new URL(clean);
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  } catch {
    return clean.replace(/^https?:\/\//i, (m) => m.toLowerCase()).replace(/\/+$/, '');
  }
}

export function getEffectiveNodePermission(
  role: UserRole | string | null | undefined,
  nodePermissions: Record<string, NodePermission> | undefined,
  agentUrl: string
): NodePermission {
  if (role === 'admin') return 'modify';

  const normalizedUrl = normalizeNodeUrl(agentUrl);
  if (!normalizedUrl) return 'none';

  let rawPerm: NodePermission | undefined;
  if (nodePermissions) {
    if (nodePermissions[normalizedUrl]) {
      rawPerm = nodePermissions[normalizedUrl];
    } else {
      for (const [k, v] of Object.entries(nodePermissions)) {
        if (normalizeNodeUrl(k) === normalizedUrl) {
          rawPerm = v;
          break;
        }
      }
    }
  }

  if (role === 'monitor') {
    return rawPerm === 'none' ? 'none' : 'view';
  }

  if (role === 'user') {
    if (rawPerm === 'none' || rawPerm === 'view' || rawPerm === 'modify') {
      return rawPerm;
    }
    // Least-privilege default: promoted user starts with view-only until admin grants modify
    return 'view';
  }

  return 'none';
}

export function canViewNode(
  role: UserRole | string | null | undefined,
  nodePermissions: Record<string, NodePermission> | undefined,
  agentUrl: string
): boolean {
  const perm = getEffectiveNodePermission(role, nodePermissions, agentUrl);
  return perm === 'view' || perm === 'modify';
}

export function canModifyNode(
  role: UserRole | string | undefined | null,
  nodePermissions: Record<string, NodePermission> | undefined,
  agentUrl: string
): boolean {
  return getEffectiveNodePermission(role, nodePermissions, agentUrl) === 'modify';
}

export function summarizeNodePermissions(
  role: UserRole | string,
  nodePermissions: Record<string, NodePermission> | undefined,
  agents: AgentConfig[]
): { modify: number; view: number; none: number } {
  let modify = 0;
  let view = 0;
  let none = 0;

  for (const ag of agents) {
    const perm = getEffectiveNodePermission(role, nodePermissions, ag.url);
    if (perm === 'modify') modify++;
    else if (perm === 'view') view++;
    else none++;
  }

  return { modify, view, none };
}

import { AgentConfig, ContainerInfo, ImageInfo, VolumeInfo } from './types';

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    clearTimeout(id);
    return response;
  } catch (err: any) {
    clearTimeout(id);
    if (err?.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs / 1000}s`);
    }
    throw err;
  }
}

export interface AgentHealthResult {
  isOnline: boolean;
  version?: string;
  builtAt?: string | null;
  variant?: string;
}

export async function checkAgentHealthInfo(agent: AgentConfig): Promise<AgentHealthResult> {
  try {
    const res = await fetchWithTimeout(
      '/api/proxy',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Background-Poll': 'true',
        },
        body: JSON.stringify({
          agentUrl: agent.url,
          endpoint: '/health',
          method: 'GET',
        }),
      },
      5000
    );
    if (!res.ok) {
      return { isOnline: false };
    }
    const data = await res.json();
    if (data.status !== 'ok') {
      return { isOnline: false };
    }
    return {
      isOnline: true,
      version: typeof data.version === 'string' ? data.version : undefined,
      builtAt: data.builtAt ?? null,
      variant: typeof data.variant === 'string' ? data.variant : undefined,
    };
  } catch {
    return { isOnline: false };
  }
}

export async function checkAgentHealth(agent: AgentConfig): Promise<boolean> {
  const res = await checkAgentHealthInfo(agent);
  return res.isOnline;
}

export async function fetchContainers(agent: AgentConfig): Promise<ContainerInfo[]> {
  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint: '/api/containers',
        method: 'GET',
      }),
    },
    12000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to fetch containers (${res.status})`);
  }
  const data = await res.json();
  return data.containers || [];
}

export async function controlContainer(
  agent: AgentConfig,
  containerId: string,
  action: 'start' | 'stop' | 'restart' | 'remove',
  removeVolumes?: boolean
): Promise<void> {
  const method = action === 'remove' ? 'DELETE' : 'POST';
  const encodedId = encodeURIComponent(containerId);
  let endpoint = action === 'remove' ? `/api/containers/${encodedId}` : `/api/containers/${encodedId}/${action}`;
  if (action === 'remove') {
    const queryParams: string[] = ['force=true'];
    if (removeVolumes) {
      queryParams.push('v=true');
    }
    endpoint += `?${queryParams.join('&')}`;
  }

  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint,
        method,
      }),
    },
    35000
  );

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to ${action} container (${res.status})`);
  }
}

export async function fetchImages(agent: AgentConfig): Promise<ImageInfo[]> {
  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint: '/api/images',
        method: 'GET',
      }),
    },
    12000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to fetch images (${res.status})`);
  }
  const data = await res.json();
  return data.images || [];
}

export async function pruneImages(agent: AgentConfig): Promise<{ imagesDeleted: any[]; spaceReclaimed: number }> {
  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint: '/api/images/prune',
        method: 'POST',
      }),
    },
    35000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to prune images (${res.status})`);
  }
  return await res.json();
}

export async function fetchVolumes(agent: AgentConfig): Promise<VolumeInfo[]> {
  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint: '/api/volumes',
        method: 'GET',
      }),
    },
    12000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to fetch volumes (${res.status})`);
  }
  const data = await res.json();
  return data.volumes || [];
}

export async function deleteVolume(agent: AgentConfig, volumeName: string): Promise<void> {
  const res = await fetchWithTimeout(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentUrl: agent.url,
        endpoint: `/api/volumes/${encodeURIComponent(volumeName)}`,
        method: 'DELETE',
      }),
    },
    35000
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to delete volume (${res.status})`);
  }
}

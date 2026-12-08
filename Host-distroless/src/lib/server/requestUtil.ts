import { NextResponse } from 'next/server';

export async function parseJsonBody<T = Record<string, any>>(
  request: Request
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: NextResponse.json({ error: '잘못된 JSON 요청 본문입니다.' }, { status: 400 }),
      };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: '잘못된 JSON 요청 형식입니다.' }, { status: 400 }),
    };
  }
}

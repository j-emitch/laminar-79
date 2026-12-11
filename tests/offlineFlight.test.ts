import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JevCortexClient } from '../src/ai/jevClient';

describe('air-gapped flight', () => {
  const request = vi.fn<typeof fetch>();
  beforeEach(() => {
    request.mockReset();
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses the onboard model without requesting a file URL for the server', async () => {
    vi.stubGlobal('location', { protocol: 'file:' });
    const client = new JevCortexClient();
    await client.checkServerStatus();
    expect(request).not.toHaveBeenCalled();
    expect(client.telemetry).toMatchObject({ configured: false, mode: 'local_student_fallback' });
  });

  it('still checks the optional hosted service once in a served build', async () => {
    vi.stubGlobal('location', { protocol: 'http:' });
    request.mockResolvedValue(Response.json({ configured: true }));
    const client = new JevCortexClient();
    await client.checkServerStatus();
    await client.checkServerStatus();
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/jev-status');
    expect(client.telemetry.mode).toBe('live_jev');
  });
});

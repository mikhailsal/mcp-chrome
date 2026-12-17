import { expect, it, vi } from 'vitest';

const send = vi.fn(async (_tabId: number, method: string) => {
  if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
  if (method === 'DOM.querySelector') return { nodeId: 2 };
  if (method === 'DOM.describeNode') {
    return { node: { nodeName: 'INPUT', attributes: ['type', 'file'] } };
  }
  return {};
});

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    withSession: async (_tabId: number, _owner: string, fn: () => Promise<unknown>) => fn(),
    sendCommand: (tabId: number, method: string) => send(tabId, method),
  },
}));

import { fileUploadTool } from '@/entrypoints/background/tools/browser/file-upload';

// Value: protects=chrome_console shows the earlier messages right after an upload
// Value: fails_when=the upload leaves Runtime or Log enabled in the session that stays attached
// Value: why_new=no test covered chrome_upload_file; seam=none
// Value: no_claim=the replay of messages in real Chrome (mocked CDP)
it('uploads without switching on the domains that replay console messages', async () => {
  vi.spyOn(fileUploadTool as never, 'tryGetTab' as never).mockResolvedValue({ id: 7 } as never);

  const result = await fileUploadTool.execute({ selector: '#f', filePath: '/tmp/a.txt', tabId: 7 });

  const methods = send.mock.calls.map(([, method]) => method);
  expect(result.isError).toBe(false);
  expect(methods).toContain('DOM.setFileInputFiles');
  expect(methods).not.toContain('Runtime.enable');
  expect(methods).not.toContain('Log.enable');
});

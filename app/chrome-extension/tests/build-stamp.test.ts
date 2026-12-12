import { describe, expect, it, vi } from 'vitest';

import { compareWorkerBuild } from '@/common/build-stamp';
import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import { initBuildInfoListener } from '@/entrypoints/background/build-info';

type Listener = (message: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown;

function registeredListener(): Listener {
  const addListener = vi.mocked(chrome.runtime.onMessage.addListener);
  const calls = addListener.mock.calls;
  return calls[calls.length - 1][0] as unknown as Listener;
}

describe('initBuildInfoListener', () => {
  it('answers GET_BUILD_TIMESTAMP with the worker build time', () => {
    initBuildInfoListener('Dec 11, 22:51:22');
    const sendResponse = vi.fn();
    registeredListener()({ type: BACKGROUND_MESSAGE_TYPES.GET_BUILD_TIMESTAMP }, {}, sendResponse);
    expect(sendResponse).toHaveBeenCalledWith({ buildTimestamp: 'Dec 11, 22:51:22' });
  });

  it('leaves other messages to other listeners', () => {
    initBuildInfoListener('Dec 11, 22:51:22');
    const sendResponse = vi.fn();
    const handled = registeredListener()(
      { type: BACKGROUND_MESSAGE_TYPES.GET_SERVER_STATUS },
      {},
      sendResponse,
    );
    expect(handled).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });
});

describe('compareWorkerBuild', () => {
  it('reports the same build', () => {
    expect(compareWorkerBuild('Dec 11, 22:51:22', { buildTimestamp: 'Dec 11, 22:51:22' })).toEqual({
      kind: 'same',
    });
  });

  it('reports another build with its time', () => {
    expect(compareWorkerBuild('Dec 11, 22:51:22', { buildTimestamp: 'Dec 11, 22:40:34' })).toEqual({
      kind: 'other',
      timestamp: 'Dec 11, 22:40:34',
    });
  });

  it('reports an unknown build when the worker gives no time', () => {
    for (const reply of [undefined, null, {}, { buildTimestamp: 5 }]) {
      expect(compareWorkerBuild('Dec 11, 22:51:22', reply)).toEqual({ kind: 'unknown' });
    }
  });
});

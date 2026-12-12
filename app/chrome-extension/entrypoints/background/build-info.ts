import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';

/**
 * Answers GET_BUILD_TIMESTAMP with the build time of the code this service worker runs.
 * The popup compares it with its own build time: after a rebuild the popup page loads
 * the new files at once, while the worker keeps the old code until the extension reloads.
 */
export function initBuildInfoListener(buildTimestamp: string): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== BACKGROUND_MESSAGE_TYPES.GET_BUILD_TIMESTAMP) return false;
    sendResponse({ buildTimestamp });
    return false;
  });
}

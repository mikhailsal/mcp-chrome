<template>
  <div class="build-stamp">
    <span class="build-timestamp" :title="title">{{ buildTimestamp }}</span>
    <span v-if="warning" class="build-warning">{{ warning }}</span>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { buildTimestamp } from 'virtual:build-timestamp';
import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import { compareWorkerBuild, type WorkerBuild } from '@/common/build-stamp';
import { getMessage } from '@/utils/i18n';

const worker = ref<WorkerBuild | null>(null);

onMounted(async () => {
  let reply: unknown;
  try {
    reply = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.GET_BUILD_TIMESTAMP,
    });
  } catch {
    reply = undefined;
  }
  worker.value = compareWorkerBuild(buildTimestamp, reply);
});

const title = computed(() =>
  worker.value?.kind === 'same' ? getMessage('workerBuildSameTitle') : '',
);

const warning = computed(() => {
  if (worker.value?.kind === 'other') {
    return getMessage('workerBuildOther', [worker.value.timestamp]);
  }
  if (worker.value?.kind === 'unknown') return getMessage('workerBuildUnknown');
  return '';
});
</script>

<style scoped>
/* The time and the warning join the header row: the warning takes a line of its own
   below the title instead of squeezing it. */
.build-stamp {
  display: contents;
}

.build-timestamp {
  flex-shrink: 0;
  font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
  font-size: 11px;
  color: #94a3b8;
  background: #f1f5f9;
  padding: 2px 8px;
  border-radius: 4px;
  white-space: nowrap;
}

.build-warning {
  flex-basis: 100%;
  margin-top: 2px;
  font-size: 11px;
  color: #b45309;
  text-align: right;
}
</style>

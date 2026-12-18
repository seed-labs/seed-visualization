<template>
  <section class="emulator-topology-3d-dock-page emulator-topology-3d-settings-page">
    <div class="emulator-topology-3d-search">
      <el-autocomplete
        v-model="keyword"
        :fetch-suggestions="querySearchSuggestions"
        :trigger-on-focus="false"
        :teleported="false"
        popper-class="emulator-topology-3d-search-popper"
        fit-input-width
        clearable
        placeholder="Search name, AS, role, IP, or container ID"
        data-testid="emulator-topology-3d-search"
        @keyup.enter="$emit('submitSearchFromKeyboard', $event)"
        @clear="$emit('clearSearch')"
        @select="$emit('selectSearchSuggestion', $event)"
      >
        <template #default="{ item }">
          <div class="emulator-topology-3d-search-suggestion">
            <strong>{{ item.label }}</strong>
            <small>{{ item.detail }}</small>
          </div>
        </template>
      </el-autocomplete>
      <el-button type="primary" :icon="Search" @click="$emit('applySearch')">Search</el-button>
    </div>

    <section class="emulator-topology-3d-types">
      <div class="emulator-topology-3d-types-heading">
        <span>Node visibility</span>
        <el-tooltip placement="top" effect="dark">
          <template #content>
            <div class="emulator-topology-3d-visibility-help">
              When Network is unchecked, diamond-shaped network nodes and all links are hidden, except direct links between an IX node (star) and its associated Host node. Turn Network back on to show the other links again.
            </div>
          </template>
          <el-icon class="emulator-topology-3d-help-icon"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>
      <div class="emulator-topology-3d-visibility-options">
        <el-checkbox v-model="ixVisible">IX</el-checkbox>
        <el-tooltip
          content="Ordinary network nodes require router nodes to be visible."
          placement="top"
          :disabled="routerVisible"
        >
          <span class="emulator-topology-3d-checkbox-wrap">
            <el-checkbox v-model="networkVisible" :disabled="!routerVisible">Network</el-checkbox>
          </span>
        </el-tooltip>
        <el-checkbox v-model="routerVisible">Router</el-checkbox>
        <el-checkbox v-model="hostVisible">Host</el-checkbox>
      </div>
    </section>

    <el-checkbox v-model="collapseTwoLinkNetworks" class="emulator-topology-3d-label-toggle">
      Collapse networks with exactly two links
    </el-checkbox>

    <label class="emulator-topology-3d-field">
      <span>Node / link scale</span>
      <el-slider v-model="nodeScale" :min="0.5" :max="4" :step="0.1" :show-tooltip="false" />
    </label>

    <el-checkbox v-model="showNodeLabels" class="emulator-topology-3d-label-toggle">
      Node labels
    </el-checkbox>

    <el-checkbox v-model="showHoverDetails" class="emulator-topology-3d-label-toggle">
      Hover details
    </el-checkbox>

    <section class="emulator-topology-3d-line-settings">
      <div class="emulator-topology-3d-types-heading">
        <span>Link rendering</span>
        <el-tooltip placement="top" effect="dark">
          <template #content>
            <div class="emulator-topology-3d-visibility-help">
              Clear lines use the TopoHub-inspired thin, deduplicated route style. Geographic routing follows the embedded coastline mask for long same-region links and uses the configured international corridors for cross-continent links. These are visual routes, not verified physical cable paths.
            </div>
          </template>
          <el-icon class="emulator-topology-3d-help-icon"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>
      <el-checkbox v-model="clarityLines" class="emulator-topology-3d-label-toggle">
        Clear lines (TopoHub style)
      </el-checkbox>
      <el-checkbox
        v-model="geographicRouting"
        class="emulator-topology-3d-label-toggle"
        :disabled="!clarityLines"
      >
        Geographic routing (coastlines + international corridors)
      </el-checkbox>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { QuestionFilled, Search } from '@element-plus/icons-vue'
import type { TopologySearchSuggestion } from '@/view/map/shared/services/topologySearch'
import type {
  EmulatorTopologyVisibleTypesModel,
  TopologySearchSuggestionProvider,
} from '@/view/map/shared/types/emulatorTopologyDockTypes'

defineProps<{
  querySearchSuggestions: TopologySearchSuggestionProvider
}>()

const keyword = defineModel<string>('keyword', { required: true })
const visibleTypes = defineModel<EmulatorTopologyVisibleTypesModel>('visibleTypes', { required: true })
const collapseTwoLinkNetworks = defineModel<boolean>('collapseTwoLinkNetworks', { required: true })
const nodeScale = defineModel<number>('nodeScale', { required: true })
const showNodeLabels = defineModel<boolean>('showNodeLabels', { required: true })
const showHoverDetails = defineModel<boolean>('showHoverDetails', { required: true })
const clarityLines = defineModel<boolean>('clarityLines', { required: true })
const geographicRouting = defineModel<boolean>('geographicRouting', { required: true })

defineEmits<{
  applySearch: []
  clearSearch: []
  submitSearchFromKeyboard: [event: KeyboardEvent]
  selectSearchSuggestion: [suggestion: TopologySearchSuggestion]
}>()

function updateVisibleTypes(patch: Partial<EmulatorTopologyVisibleTypesModel>) {
  visibleTypes.value = {
    ...visibleTypes.value,
    ...patch,
  }
}

const ixVisible = computed({
  get: () => visibleTypes.value.ix,
  set: (value: boolean) => updateVisibleTypes({ ix: value }),
})

const networkVisible = computed({
  get: () => visibleTypes.value.network,
  set: (value: boolean) => updateVisibleTypes({ network: value }),
})

const routerVisible = computed({
  get: () => visibleTypes.value.router,
  set: (value: boolean) => updateVisibleTypes({ router: value }),
})

const hostVisible = computed({
  get: () => visibleTypes.value.host,
  set: (value: boolean) => updateVisibleTypes({ host: value }),
})
</script>

<style scoped lang="scss">
.emulator-topology-3d-dock-page.emulator-topology-3d-settings-page {
  flex: 1 1 auto;
  display: grid;
  gap: 12px;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

.emulator-topology-3d-line-settings {
  display: grid;
  gap: 7px;
  padding-top: 4px;
  border-top: 1px solid rgba(116, 204, 255, 0.12);
}

.emulator-topology-3d-search {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;

  :deep(.el-autocomplete),
  :deep(.el-input) {
    width: 100%;
    min-width: 0;
  }

  :deep(.el-input__wrapper) {
    background: rgba(6, 20, 32, 0.72);
    box-shadow: 0 0 0 1px rgba(116, 204, 255, 0.16) inset;
  }

  :deep(.el-input__inner) {
    color: #e8f8ff;
  }
}

.emulator-topology-3d-search-suggestion {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 5px 0;
  line-height: 1.25;

  strong,
  small {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  strong {
    color: #ecfbff;
    font-size: 12px;
    font-weight: 800;
  }

  small {
    color: #91aabd;
    font-size: 11px;
  }
}

.emulator-topology-3d-types {
  display: grid;
  gap: 8px;

  > span {
    color: rgba(237, 247, 255, 0.88);
    font-size: 12px;
    font-weight: 700;
  }
}

.emulator-topology-3d-types-heading {
  display: flex;
  align-items: center;
  gap: 6px;
}

.emulator-topology-3d-help-icon {
  color: rgba(173, 203, 222, 0.82);
  cursor: help;
  font-size: 14px;
}

.emulator-topology-3d-visibility-help {
  width: 230px;
  white-space: normal;
  line-height: 1.5;
}

.emulator-topology-3d-visibility-options {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  align-items: center;

  :deep(.el-checkbox) {
    display: inline-flex;
    min-width: 0;
    max-width: 100%;
    margin-right: 0;
  }

  :deep(.el-checkbox__label) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.emulator-topology-3d-checkbox-wrap {
  display: inline-flex;
  min-width: 0;
}

.emulator-topology-3d-field {
  display: grid;
  gap: 8px;
  min-width: 0;

  > span {
    color: rgba(237, 247, 255, 0.88);
    font-size: 12px;
    font-weight: 700;
  }
}

:deep(.el-slider) {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding-right: 10px;
  padding-left: 10px;
}

.emulator-topology-3d-label-toggle {
  margin-right: auto;
}

:deep(.el-checkbox) {
  --el-checkbox-text-color: rgba(237, 247, 255, 0.78);
}

:deep(.el-slider__runway) {
  background: rgba(126, 213, 255, 0.18);
}

:global(.emulator-topology-3d-search-popper) {
  overflow: hidden;
  border: 1px solid rgba(92, 210, 255, 0.26) !important;
  border-radius: 10px !important;
  background:
    linear-gradient(180deg, rgba(10, 31, 47, 0.98), rgba(4, 14, 24, 0.98)),
    rgba(4, 14, 24, 0.98) !important;
  box-shadow:
    0 18px 38px rgba(0, 0, 0, 0.42),
    0 0 0 1px rgba(62, 214, 255, 0.08) !important;
}

:global(.emulator-topology-3d-search-popper .el-autocomplete-suggestion) {
  background: transparent !important;
}

:global(.emulator-topology-3d-search-popper .el-autocomplete-suggestion__wrap) {
  max-height: 280px;
  padding: 6px;
  background: transparent !important;
}

:global(.emulator-topology-3d-search-popper .el-autocomplete-suggestion li) {
  height: auto;
  min-height: 42px;
  padding: 6px 9px;
  color: #dff6ff;
  border-radius: 8px;
  line-height: 1.25;
}

:global(.emulator-topology-3d-search-popper .el-autocomplete-suggestion li:hover),
:global(.emulator-topology-3d-search-popper .el-autocomplete-suggestion li.highlighted) {
  background: rgba(45, 171, 255, 0.2) !important;
}

:global(.emulator-topology-3d-search-popper .el-popper__arrow::before) {
  border-color: rgba(92, 210, 255, 0.26) !important;
  background: rgba(10, 31, 47, 0.98) !important;
}
</style>

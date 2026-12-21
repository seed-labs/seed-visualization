<script setup lang="ts" xmlns="http://www.w3.org/1999/html">
import {ref, onMounted, reactive, nextTick, shallowRef, watch, type PropType, type Component, onBeforeUnmount} from "vue";
import {ElMessageBox, type TabsPaneContext} from 'element-plus'
import {ElNotification, ElMessage} from "element-plus";
import type {Details} from '@/types'
import {allLoading, getSocket} from '@/utils/tools.ts'
import {
  ArrowUpBold,
  ArrowDownBold,
  Setting,
  Document,
  VideoPause,
  VideoCamera,
  CaretLeft,
  CaretRight,
  VideoPlay,
  SwitchButton
} from '@element-plus/icons-vue'
import {CLICK_CLASS, wsDataType} from "@/utils/map-ui.ts";
import {MapUi, type OtherConfiguration} from "@/view/map/map/ui.ts";
import {MapUi as IXMapUi, type IxMapUiOtherConfiguration} from "@/view/map/ixMap/ui.ts";
import {MapUi as TransitMapUi, type TransitMapUiOtherConfiguration} from "@/view/map/transitMap/ui.ts";
import {DataSource} from "@/view/map/map/datasource.ts";
import {DataSource as IXDataSource} from "@/view/map/ixMap/datasource.ts";
import {DataSource as TransitDataSource} from "@/view/map/transitMap/datasource.ts";


type OtherConfigOf<T> =
    T extends typeof MapUi ? OtherConfiguration :
        T extends typeof IXMapUi ? IxMapUiOtherConfiguration :
            T extends typeof TransitMapUi ? TransitMapUiOtherConfiguration :
                never;

interface Props<M extends typeof MapUi | typeof IXMapUi | typeof TransitMapUi> {
  settingNumItem?: PropType<Component>
  mapUiClass: M;
  dataSourceClass:
      M extends typeof MapUi ? typeof DataSource :
          M extends typeof IXMapUi ? typeof IXDataSource :
              M extends typeof TransitMapUi ? typeof TransitDataSource :
                  never;
  otherConfig: OtherConfigOf<M>;
}

const props = withDefaults(defineProps<Props<any>>(), {})

interface RuleForm {
  dragFixed: boolean
  services: string[]
}

const mapUi = shallowRef<MapUi | IXMapUi | TransitMapUi>()
const serviceColors = ["black", "blue", "green", "red", "yellow", "orange"]
const inputActiveName = ref('settings')
const inputFilter = ref('')
const inputSearch = ref('')
const submitLoading = ref(false)
const dialogVisible = ref(true)
const settingActiveName = ref('settings')
const detailsDialogVisible = ref(false)
const details = ref<Details[]>([])
const logBtnClick = ref(true)
const logAutoscrollChecked = ref(true)
const logDisableChecked = ref(false)
const ruleForm = reactive<RuleForm>({
  dragFixed: false,
  services: []
})
const allService = ref<string[]>([])
const topologyIndexVisible = ref(false)
const topologyIndex = ref<{
  ixs: {label: string; value: string; visible: boolean}[];
  asns: {label: string; value: number; visible: boolean}[]
}>({ixs: [], asns: []})
const refreshTopologyIndex = () => {
  if (mapUi.value) topologyIndex.value = mapUi.value.getTopologyIndex()
}
watch(topologyIndexVisible, (visible) => {
  if (!visible) mapUi.value?.clearTopologyHighlight()
})
const replayState = reactive({
  recording: false,
  replayPos: 0,
  replayStatus: {
    text: "Replay stopped.",
    status: 'stopped',
    disabled: false
  },
  recordButton: {
    disabled: false
  },
  replayButton: {
    disabled: false
  },
  stopButton: {
    disabled: true
  },
  forwardButton: {
    disabled: true
  },
  backwardButton: {
    disabled: true
  },
  replaySeek: {
    disabled: true,
    max: 200,
    value: 0
  },
  replayInterval: {
    disabled: false,
    value: 200
  }
})

const onSubmitFilter = async () => {
  if (!mapUi.value) return
  submitLoading.value = true
  try {
    await mapUi.value?.onSubmitFilter(inputFilter.value)
    ElMessage({
      message: 'Submitted',
      type: 'success',
      duration: 1000
    })
  } catch (error) {
    ElMessage({
      message: 'Submitted failed',
      type: 'error',
      duration: 1000
    })
  } finally {
    submitLoading.value = false
  }
}
const onSubmitSearch = () => {
  if (!mapUi.value) return
  mapUi.value?.onSubmitSearch(inputSearch.value)
}
const onTabsClick = (tab: TabsPaneContext) => {
  dialogVisible.value = tab.paneName === 'settings'
  if (!mapUi.value) return

  if (tab.paneName === 'search') {
    mapUi.value?.setFilterMode('node-search')
  } else if (tab.paneName === 'filter') {
    mapUi.value?.setFilterMode('filter')
  }
}
const onDragFixedChange = (val: boolean) => {
  if (!mapUi.value) return
  mapUi.value?.setDragFixed(val)
}
const onCheckedServicesChange = () => {
  if (!mapUi.value) return

  ruleForm.services.map((service: string) => {
    const style = {
      borderWidth: 4,
      color: {
        border: serviceColors[allService.value.findIndex(item => service === item) % serviceColors.length]
      },
    }
    mapUi.value?.updateServiceStyle(service, style)
  })
  allService.value.filter(service => !ruleForm.services.includes(service)).map(service => {
    const style = {
      borderWidth: 1,
      color: {
        border: "#000"
      },
    }
    mapUi.value?.updateServiceStyle(service, style)
  })
}
const onActionClick = (event: MouseEvent) => {
  if (!mapUi.value) return
  const target = event.target as HTMLElement;
  if (!target.classList.contains(CLICK_CLASS.PEER_ACTION_CLASS) && !target.closest(`.${CLICK_CLASS.PEER_ACTION_CLASS}`) &&
      !target.classList.contains(CLICK_CLASS.CONSOLE_CLASS) && !target.closest(`.${CLICK_CLASS.CONSOLE_CLASS}`) &&
      !target.classList.contains(CLICK_CLASS.NET_TOGGLE_CLASS) && !target.closest(`.${CLICK_CLASS.NET_TOGGLE_CLASS}`) &&
      !target.classList.contains(CLICK_CLASS.RELOAD_CLASS) && !target.closest(`.${CLICK_CLASS.RELOAD_CLASS}`)
  ) return;
  const loading = allLoading()
  try {
    if (target.classList.contains(CLICK_CLASS.PEER_ACTION_CLASS) || target.closest(`.${CLICK_CLASS.PEER_ACTION_CLASS}`)) {
      mapUi.value?.onPeerActionClick(event)
    } else if (target.classList.contains(CLICK_CLASS.CONSOLE_CLASS) || target.closest(`.${CLICK_CLASS.CONSOLE_CLASS}`)) {
      mapUi.value?.onConsoleLink(event)
    } else if (target.classList.contains(CLICK_CLASS.NET_TOGGLE_CLASS) || target.closest(`.${CLICK_CLASS.NET_TOGGLE_CLASS}`)) {
      mapUi.value?.onNetToggle(event)
    } else if (target.classList.contains(CLICK_CLASS.RELOAD_CLASS) || target.closest(`.${CLICK_CLASS.RELOAD_CLASS}`)) {
      mapUi.value?.onReloadLink(event)
    }
  } catch (e) {
    ElNotification({
      type: 'error',
      message: e,
      duration: 2000
    } as any)
  } finally {
    loading.close()
  }
}
const onRecordButtonClick = () => {
  if (!mapUi.value) return
  mapUi.value?.recordStartStop()
}
const onReplayButtonClick = () => {
  if (!mapUi.value) return
  mapUi.value?.replayPlayPause()
}
const onStopButtonClick = () => {
  if (!mapUi.value) return
  mapUi.value?.replayStop()
}
const onForwardButtonClick = () => {
  if (!mapUi.value) return
  mapUi.value?.replaySeek(1)
}
const onBackwardButtonClick = () => {
  if (!mapUi.value) return
  mapUi.value?.replaySeek(-1)
}
const onLogClear = () => {
  if (!mapUi.value) return
  mapUi.value?.onLogClear()
}
const onReplaySeek = () => {
  if (!mapUi.value) return
  mapUi.value?.replaySeek(replayState.replaySeek.value, true)
}
const onReplaySeekDown = () => {
  if (!mapUi.value) return
  mapUi.value?.replaySeekMousedown()
}
const onReplaySeekUp = () => {
  if (!mapUi.value) return
  mapUi.value?.replaySeekMouseup()
}
const filterClick = () => {
  if (!mapUi.value) return
  mapUi.value?.updateFilterSuggestions(inputFilter.value)
}
const searchInput = () => {
  if (!mapUi.value) return
  mapUi.value?.updateFilterSuggestions(inputSearch.value)
}
const closeSuggestions = () => {
  const suggestions = document.getElementById('filter-suggestions')
  if (suggestions) {
    suggestions.innerText = ''
  }
}
const onDocumentPointerDown = (event: PointerEvent) => {
  const target = event.target as HTMLElement | null
  if (!target) return
  if (target.closest('#filter-suggestions') || target.closest('#input-filter') || target.closest('#input-search')) {
    return
  }
  closeSuggestions()
}
const onDocumentKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    closeSuggestions()
  }
}
const getConsoleIframeElement = (id: string) => {
  if (!mapUi.value) return
  return mapUi.value?.getConsoleIframeElement(id)
}
const getNodeInfoByContainerName = (name: string) => {
  if (!mapUi.value) return
  return mapUi.value?.getNodeInfoByContainerName(name)
}
const packetWsSet = () => {
  const packetWs = getSocket('ws', '/packet')
  packetWs.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data)
      if (data?.type !== wsDataType.CAPTURE_PACKET) {
        return
      }
      let nodeInfo, style
      const packetNum = data.data.packetNum ?? -1
      if (packetNum === -1) {
        nodeInfo = mapUi.value?.getNodeInfoById(data.source)?.meta.emulatorInfo
        if (!nodeInfo) {
          return
        }
        style = {
          id: data.source,
          borderWidth: 1,
          label: nodeInfo.displayname ?? `${nodeInfo.asn}/${nodeInfo.name}`,
          size: 25,
          font: {size: 14},
        }
      } else {
        style = {
          id: data.source,
          borderWidth: 4,
          label: `${packetNum}`,
          font: {size: 50},
          size: 60,
        }
      }
      mapUi.value?.updateNodeStyle(style)
    } catch (e) {
      console.log(e)
    }
  }
}
const hostWsSet = (ui: MapUi | IXMapUi | TransitMapUi) => {
  const ws = getSocket()
  ws.onmessage = (event) => {
    try {
      const {nodeId, title, cmd} = JSON.parse(event.data)
      ui.createWindow(nodeId, title, {cmd})
    } catch (e) {
      console.log(e)
    }
  }
}
onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
  nextTick(async () => {
    const datasource = new props.dataSourceClass();
    const config = {
      datasource,
      mapElementId: 'map',
      detailsDialogVisible,
      details,
      allService,
      filterInputValue: inputFilter,
      searchInputValue: inputSearch,
      suggestionsElementId: 'filter-suggestions',
      logPanelElementId: 'log-panel',
      logBodyElementId: 'log-body',
      logViewportElementId: 'log-viewport',
      logWrapElementId: 'log-wrap',
      logControls: {
        autoscrollCheckboxValue: logAutoscrollChecked,
        disableCheckboxValue: logDisableChecked,
        minimizeToggleElementId: 'log-panel-toggle',
      },
      replayControls: {
        recordButtonValue: replayState.recordButton,
        replayButtonValue: replayState.replayButton,
        stopButtonValue: replayState.stopButton,
        forwardButtonValue: replayState.forwardButton,
        backwardButtonValue: replayState.backwardButton,
        seekBarValue: replayState.replaySeek,
        intervalValue: replayState.replayInterval,
      },
      windowManager: {
        desktopElementId: 'console-area',
        taskbarElementId: 'taskbar'
      },
      replayStatusInfo: replayState.replayStatus,
    }
    mapUi.value = new props.mapUiClass(config, props.otherConfig);
    if (mapUi.value instanceof MapUi) {
      await mapUi.value?.start();
    } else {
      try {
        await ElMessageBox.confirm(
            'Whether to display all the nodes of the Internet Map ?',
            'Notice',
            {
              confirmButtonText: 'Yes',
              cancelButtonText: 'No',
              type: 'info',
            }
        );
        await mapUi.value?.start();
      } catch {
        await mapUi.value?.partStart()
        ElMessage({
          type: 'info',
          message: 'Please select the options to be displayed in the "Settings -> Categories" section.',
        })
      }
    }
    if (mapUi.value) {
      hostWsSet(mapUi.value)
      refreshTopologyIndex()
    }
    packetWsSet()

    window.addEventListener('message', (e) => {
      const msg = e.data
      if (msg?.type === 'DEMO_SYSTEM_CTRL') {
        const nodeInfo = getNodeInfoByContainerName(`/${msg.name}`)
        if (!nodeInfo) {
          return
        }
        getConsoleIframeElement(nodeInfo.Id.slice(0, 12))?.contentWindow?.postMessage(
            msg,
            '*'
        )
      }
    })
  })
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
defineExpose({mapUi, refreshTopologyIndex})
</script>

<template>
  <el-col :span="24" class="tabs-panel panel" data-testid="base-map-tabs">
    <el-tabs
        v-model="inputActiveName"
        type="card"
        class="tabs input-tabs"
        @tab-click="onTabsClick"
    >
      <el-tab-pane label="Filter" name="filter">
        <el-input
            data-testid="base-map-filter-input"
            v-model="inputFilter"
            placeholder="Type a BPF expression to animate packet flows on the map..."
            class="input-with-select"
            id="input-filter"
            @click="filterClick"
        >
          <template #prepend>
            <el-button
                :loading="submitLoading"
                data-testid="base-map-filter-submit"
                type="primary"
                class="submit"
                @click="onSubmitFilter"
            >
              <template v-if="!submitLoading">Submit</template>
            </el-button>
          </template>
        </el-input>
      </el-tab-pane>
      <el-tab-pane label="Search" name="search">
        <el-input
            data-testid="base-map-search-input"
            v-model="inputSearch"
            placeholder="Search networks and nodes..."
            class="input-with-select"
            id="input-search"
            @input="searchInput"
        >
          <template #prepend>
            <el-button data-testid="base-map-search-submit" type="primary" class="submit" @click="onSubmitSearch">Submit</el-button>
          </template>
        </el-input>
      </el-tab-pane>
      <el-tab-pane label="Settings" name="settings"/>
      <div class="suggestions" id="filter-suggestions"></div>
    </el-tabs>
  </el-col>
  <div class="map-area">
    <div class="map" id="map" data-testid="base-map-canvas"></div>
    <el-dialog
        v-model="topologyIndexVisible"
        title="Topology Explorer"
        width="360px"
        draggable
        :modal="false"
        :modal-penetrable="true"
        :lock-scroll="false"
        :close-on-click-modal="false"
        :z-index="1990"
        @open="refreshTopologyIndex"
        class="topology-explorer-dialog"
    >
      <el-scrollbar max-height="60vh">
        <section class="topology-explorer-section">
          <div class="topology-explorer-heading">
            <span>IX</span><el-tag size="small" effect="plain">{{ topologyIndex.ixs.length }}</el-tag>
          </div>
          <el-empty v-if="!topologyIndex.ixs.length" description="No IX in loaded topology" :image-size="44" />
          <el-space v-else wrap :size="8">
            <template v-for="item in topologyIndex.ixs" :key="item.value">
              <el-button v-if="item.visible" link type="primary" @click="mapUi?.highlightTopologyItem('ix', item.value)">{{ item.label }}</el-button>
              <el-text v-else>{{ item.label }}</el-text>
            </template>
          </el-space>
        </section>
        <el-divider />
        <section class="topology-explorer-section">
          <div class="topology-explorer-heading">
            <span>Transit AS</span><el-tag size="small" effect="plain">{{ topologyIndex.asns.length }}</el-tag>
          </div>
          <el-empty v-if="!topologyIndex.asns.length" description="No Transit AS in loaded topology" :image-size="44" />
          <el-space v-else wrap :size="8">
            <template v-for="item in topologyIndex.asns" :key="item.value">
              <el-button v-if="item.visible" link type="primary" @click="mapUi?.highlightTopologyItem('asn', item.value)">{{ item.label }}</el-button>
              <el-text v-else>{{ item.label }}</el-text>
            </template>
          </el-space>
        </section>
      </el-scrollbar>
    </el-dialog>
    <div class="panel log-panel" id="log-panel">
      <el-button id="log-panel-toggle" data-testid="base-map-log-toggle" :icon="logBtnClick ? ArrowUpBold : ArrowDownBold"
                 @click="logBtnClick = !logBtnClick">Log
      </el-button>
      <div class="log-wrap wrap minimized" id="log-wrap">
        <div class="log" id="log-viewport">
          <table class="log">
            <thead>
            <tr>
              <th>Time</th>
              <th>Node</th>
              <th>Log</th>
            </tr>
            </thead>
            <tbody id="log-body">
            </tbody>
          </table>
        </div>
        <el-row class="log-controls">
          <el-col :span="2">
            <el-button type="primary" id="log-clear" size="small" @click="onLogClear">clear</el-button>
          </el-col>
          <el-col :span="2">
            <el-checkbox v-model="logAutoscrollChecked" id="log-autoscroll" label="autoscroll"/>
          </el-col>
          <el-col :span="2">
            <el-checkbox v-model="logDisableChecked" id="log-disable" label="disable log"/>
          </el-col>
        </el-row>
      </div>
    </div>
    <div id="tooltip" class="tooltip" style="display:none;"></div>
  </div>
  <div class="console-area" id="console-area"></div>
  <div class="taskbar hide" id="taskbar"></div>
  <el-dialog
      v-model="dialogVisible"
      width="500"
      draggable
      :modal="false"
      :modal-penetrable="true"
      :lock-scroll="false"
      :close-on-click-modal="false"
      :z-index="1995"
      @close="inputActiveName = 'filter'"
      custom-class="no-overlay-dialog"
  >
    <template #title>
      <el-icon :size="20" class="title-icon">
        <Setting/>
      </el-icon>
    </template>
    <el-tabs
        v-model="settingActiveName"
        type="card"
        class="tabs dialog-tabs"
    >
      <el-tab-pane label="Settings" name="settings" data-testid="base-map-settings-tab">
        <el-form-item label="Drag Fixed" prop="dragFixed" label-width="150px">
          <el-switch v-model="ruleForm.dragFixed" @change="onDragFixedChange"/>
        </el-form-item>
        <el-form-item label="Topology Explorer" label-width="150px">
          <el-switch v-model="topologyIndexVisible" />
        </el-form-item>
        <component
            :is="props.settingNumItem"
        />
        <el-form-item label="Services" prop="services" v-if="allService.length" label-width="150px">
          <el-checkbox-group v-model="ruleForm.services" @change="onCheckedServicesChange">
            <el-checkbox v-for="service in allService" :label="service" :value="service" :key="service"/>
          </el-checkbox-group>
        </el-form-item>
      </el-tab-pane>
      <el-tab-pane label="Replay" name="replay" data-testid="base-map-replay-tab">
        <div class="replay-plate-wrap wrap">
          <div class="replay-plate" id="replay-plate">
            <div id="replay-status">{{ replayState.replayStatus.text }}</div>
            <div>
              <el-tooltip placement="top">
                <template #content>start recording</template>
                <el-button id="replay-record"
                           :icon="VideoCamera"
                           :disabled="replayState.recordButton.disabled"
                           @click="onRecordButtonClick"
                />
              </el-tooltip>
              <el-tooltip placement="top">
                <template #content>start / pause replay</template>
                <el-button id="replay-replay"
                           :icon="replayState.replayStatus.status === 'playing' ? VideoPause : VideoPlay"
                           :disabled="replayState.replayButton.disabled"
                           @click="onReplayButtonClick"
                />
              </el-tooltip>
              <el-tooltip placement="top">
                <template #content>stop replay</template>
                <el-button id="replay-stop" :icon="SwitchButton" :disabled="replayState.stopButton.disabled"
                           @click="onStopButtonClick"/>
              </el-tooltip>
              <el-tooltip placement="top">
                <template #content>step backward</template>
                <el-button
                    id="replay-backward"
                    :icon="CaretLeft"
                    :disabled="replayState.backwardButton.disabled"
                    @click="onBackwardButtonClick"
                />
              </el-tooltip>
              <el-tooltip placement="top">
                <template #content>step forward</template>
                <el-button
                    id="replay-forward"
                    :icon="CaretRight"
                    :disabled="replayState.forwardButton.disabled"
                    @click="onForwardButtonClick"
                />
              </el-tooltip>
            </div>
            <div>
              <el-slider
                  v-model="replayState.replaySeek.value"
                  size="small"
                  :disabled="replayState.replaySeek.disabled"
                  @change="onReplaySeek"
                  @mousedown="onReplaySeekDown"
                  @mouseup="onReplaySeekUp"
              />
            </div>
            <el-form-item label="Event interval (ms)" prop="interval">
              <el-input-number
                  id="replay-interval"
                  v-model="replayState.replayInterval.value"
                  :step="5"
                  :disabled="replayState.replayInterval.disabled"
              />
            </el-form-item>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>
  </el-dialog>
  <el-dialog
      v-model="detailsDialogVisible"
      width="300"
      draggable
      :modal="false"
      :lock-scroll="false"
      @click="onActionClick"
  >
    <template #title>
      <el-icon :size="20" class="title-icon">
        <Document/>
      </el-icon>
    </template>
    <el-descriptions :column="1" v-for="(detail, index) in details" :key="index" :title="detail.title">
      <template v-if="detail.title === 'BGP sessions' && !Object.keys(detail.data).length">
        <el-descriptions-item label="">No BGP peers.</el-descriptions-item>
      </template>
      <template v-else-if="detail.title === 'Actions'">
        <el-descriptions-item
            v-for="(value, _key) in detail.data"
            :key="_key"
            label="">
          <span v-html="value"/>
        </el-descriptions-item>
      </template>
      <template v-else>
        <el-descriptions-item
            v-for="(value, _key) in detail.data"
            :key="_key"
            :label="_key">
          <template v-if="Array.isArray(value)">
            <span class="node-detail-value">
              {{ value[0] }}
              <span v-html="value[1]"/>
            </span>
          </template>
          <template v-else>
            <span class="node-detail-value">{{ value }}</span>
          </template>
        </el-descriptions-item>
      </template>
    </el-descriptions>
  </el-dialog>
</template>

<style scoped lang="scss">
@use '@/style/common/window-manager.css' as *;
@use '@/style/map/map.css' as *;

.el-slider {
  margin-left: 10px;
  width: 95%;
}

:deep(.topology-explorer-dialog) { margin: 8vh 16px 0 auto; }
:deep(.topology-explorer-dialog .el-dialog__body) { padding-top: 8px; }
:deep(.no-overlay-dialog) { margin: 8vh auto 0 16px; }
.topology-explorer-section { padding: 4px 8px; }
.topology-explorer-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-weight: 600; }
.topology-explorer-section :deep(.el-empty) { padding: 8px 0; }

:deep(.node-detail-value) {
  display: inline-block;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}

:deep(.el-descriptions__title) {
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>

<style lang="scss">
.tabs-panel .suggestions:empty {
  display: none;
}

.tabs-panel .suggestions .suggestion {
  line-height: 2rem;
  padding-left: .5em;
  padding-right: .5em;
  cursor: pointer;
}

.tabs-panel .suggestions .suggestion .name {
  font-weight: bold;
  padding-right: .5em;
}

.tabs-panel .suggestions .suggestion .details {
  color: #666;
  font-size: .8em;
}

.tabs-panel .suggestions .suggestion.active {
  background-color: #ccc;
}

.tabs-panel .suggestions .suggestion:hover:not(.active) {
  background-color: #eee;
}

.el-dialog {
  opacity: 85%;
  position: absolute;
  left: 20px;
  top: 20px;
}
</style>

<template>
  <el-upload
      ref="upload"
      drag
      :limit="1"
      :on-exceed="handleExceed"
      :auto-upload="false"
      :on-change="handleFileChange"
      accept=".yml,.yaml,.json"
  >
    <template #trigger>
      <el-icon class="el-icon--upload">
        <upload-filled/>
      </el-icon>
      <div class="el-upload__text">
        Drop file here or <em>click to upload</em>
      </div>
    </template>
    <div style="display: flex; justify-content: flex-end; margin-top: 10px;">
      <el-button class="ml-3" type="success" @click="parseFile" :loading="loading">
        {{ loading ? 'During file parsing...' : 'Parse file' }}
      </el-button>
      <el-button class="ml-3" type="info" @click="clearFile" v-if="currentFile">
        Clear
      </el-button>
    </div>
  </el-upload>
</template>

<script setup lang="ts">
import {ref} from 'vue'
import type {UploadFile, UploadInstance, UploadProps, UploadRawFile} from 'element-plus'
import {ElMessage, genFileId} from 'element-plus'
import {UploadFilled} from '@element-plus/icons-vue'

interface Props {
  mapData: any
}

withDefaults(defineProps<Props>(), {})
const emit = defineEmits(['update:mapData',]);

const upload = ref<UploadInstance>()
const loading = ref(false)
const currentFile = ref<File | null>(null)
const processedData = ref<any>(null)
const fileType = ref<'yaml' | 'json' | null>(null)
let parseWorker: Worker | undefined
const handleExceed: UploadProps['onExceed'] = (files) => {
  upload.value!.clearFiles()
  const file = files[0] as UploadRawFile
  file.uid = genFileId()
  upload.value!.handleStart(file)
}

const handleFileChange = (file: UploadFile) => {
  if (file.raw) {
    currentFile.value = file.raw
    processedData.value = null
    fileType.value = null
  }
}

const parseFileContent = (file: File): Promise<any> => new Promise((resolve, reject) => {
  parseWorker?.terminate()
  parseWorker = new Worker(new URL('@/workers/composeUpload.worker.ts', import.meta.url), { type: 'module' })
  parseWorker.onmessage = (event: MessageEvent) => {
    parseWorker?.terminate()
    parseWorker = undefined
    if (event.data?.error) reject(new Error(event.data.error))
    else resolve({ type: 'json', fileName: file.name, content: event.data.content })
  }
  parseWorker.onerror = (event) => {
    parseWorker?.terminate()
    parseWorker = undefined
    reject(new Error(event.message || 'File parsing failed'))
  }
  parseWorker.postMessage({ file })
})

const parseFile = async () => {
  if (!currentFile.value) {
    ElMessage.warning('Please select the file first.')
    return
  }

  loading.value = true
  try {
    const fileData = await parseFileContent(currentFile.value)
    if (fileData.content) {
      emit('update:mapData', fileData.content)
    }
  } catch (error: any) {
    console.error('File parsing failed:', error)
    ElMessage.error(error.message || 'File parsing failed')
    processedData.value = null
  } finally {
    loading.value = false
  }
}

const clearFile = () => {
  upload.value?.clearFiles()
  currentFile.value = null
  processedData.value = null
  fileType.value = null
  parseWorker?.terminate()
  parseWorker = undefined
}
</script>

import yaml from 'js-yaml'
import { genVisData, type ComposeData } from '@/utils/tools'

self.onmessage = async (event: MessageEvent<{ file: File }>) => {
  try {
    const { file } = event.data
    const text = await file.text()
    const extension = file.name.split('.').pop()?.toLowerCase()
    const parsed = extension === 'json' ? JSON.parse(text) : yaml.load(text)
    if (!parsed || typeof parsed !== 'object') throw new Error('The file does not contain a valid Compose document.')
    const content = genVisData(parsed as ComposeData)
    self.postMessage({ content })
  } catch (error) {
    self.postMessage({ error: `Parsing failed: ${error instanceof Error ? error.message : String(error)}` })
  }
}

export {}

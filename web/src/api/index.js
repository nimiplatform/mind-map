import exampleData from 'simple-mind-map/example/exampleData'
import { simpleDeepClone } from 'simple-mind-map/src/utils/index'
import Vue from 'vue'
import vuexStore from '@/store'
import {
  getActiveLibraryMapData,
  getActiveLibraryMapId,
  updateActiveLibraryMapInMemory
} from '@/nimi/map-storage'

export const SIMPLE_MIND_MAP_DATA = 'SIMPLE_MIND_MAP_DATA'
const SIMPLE_MIND_MAP_CONFIG = 'SIMPLE_MIND_MAP_CONFIG'
const SIMPLE_MIND_MAP_LANG = 'SIMPLE_MIND_MAP_LANG'
const SIMPLE_MIND_MAP_LOCAL_CONFIG = 'SIMPLE_MIND_MAP_LOCAL_CONFIG'

let mindMapData = null

export const getGuestRawData = () => {
  return localStorage.getItem(SIMPLE_MIND_MAP_DATA)
}

export const getGuestData = () => {
  const store = getGuestRawData()
  if (store === null) {
    return simpleDeepClone(exampleData)
  }
  try {
    return JSON.parse(store)
  } catch (error) {
    return simpleDeepClone(exampleData)
  }
}

// 获取缓存的思维导图数据
export const getData = () => {
  // 接管模式
  if (window.takeOverApp) {
    mindMapData = window.takeOverAppMethods.getMindMapData()
    return mindMapData
  }
  // 操作本地文件模式
  if (vuexStore.state.isHandleLocalFile) {
    return Vue.prototype.getCurrentData()
  }
  // Strict guest-draft isolation: when editing a Nimi PC Library map, return its in-memory copy
  // rather than mixing with the local guest draft.
  if (getActiveLibraryMapId() !== null) {
    const activeData = getActiveLibraryMapData()
    if (activeData) {
      return simpleDeepClone(activeData)
    }
    if (typeof Vue.prototype.getCurrentData === 'function') {
      return Vue.prototype.getCurrentData()
    }
  }
  return getGuestData()
}

// 存储思维导图数据
export const storeData = data => {
  try {
    if (window.takeOverApp) {
      let originData = mindMapData || {}
      originData = {
        ...originData,
        ...data
      }
      mindMapData = originData
      window.takeOverAppMethods.saveMindMapData(originData)
      return
    }
    // Strict guest-draft isolation: never overwrite guest localStorage when viewing/editing
    // an authenticated Nimi PC Library map.
    if (getActiveLibraryMapId() !== null) {
      updateActiveLibraryMapInMemory(data)
      return
    }
    let originData = getData()
    if (!originData) {
      originData = {}
    }
    originData = {
      ...originData,
      ...data
    }
    Vue.prototype.$bus.$emit('write_local_file', originData)
    if (vuexStore.state.isHandleLocalFile) {
      return
    }
    localStorage.setItem(SIMPLE_MIND_MAP_DATA, JSON.stringify(originData))
  } catch (error) {
    console.log(error)
    if (error && String(error).toLowerCase().includes('quota')) {
      Vue.prototype.$bus.$emit('localStorageExceeded')
    }
  }
}

// 获取思维导图配置数据
export const getConfig = () => {
  if (window.takeOverApp) {
    window.takeOverAppMethods.getMindMapConfig()
    return
  }
  let config = localStorage.getItem(SIMPLE_MIND_MAP_CONFIG)
  if (config) {
    return JSON.parse(config)
  }
  return null
}

// 存储思维导图配置数据
export const storeConfig = config => {
  try {
    if (window.takeOverApp) {
      window.takeOverAppMethods.saveMindMapConfig(config)
      return
    }
    localStorage.setItem(SIMPLE_MIND_MAP_CONFIG, JSON.stringify(config))
  } catch (error) {
    console.log(error)
  }
}

// 存储语言
export const storeLang = lang => {
  if (window.takeOverApp) {
    window.takeOverAppMethods.saveLanguage(lang)
    return
  }
  localStorage.setItem(SIMPLE_MIND_MAP_LANG, lang)
}

// 获取存储的语言
export const getLang = () => {
  if (window.takeOverApp) {
    return window.takeOverAppMethods.getLanguage() || 'zh'
  }
  let lang = localStorage.getItem(SIMPLE_MIND_MAP_LANG)
  if (lang) {
    return lang
  }
  storeLang('zh')
  return 'zh'
}

// 存储本地配置
export const storeLocalConfig = config => {
  if (window.takeOverApp) {
    return window.takeOverAppMethods.saveLocalConfig(config)
  }
  localStorage.setItem(SIMPLE_MIND_MAP_LOCAL_CONFIG, JSON.stringify(config))
}

// 获取本地配置
export const getLocalConfig = () => {
  if (window.takeOverApp) {
    return window.takeOverAppMethods.getLocalConfig()
  }
  let config = localStorage.getItem(SIMPLE_MIND_MAP_LOCAL_CONFIG)
  if (config) {
    return JSON.parse(config)
  }
  return null
}

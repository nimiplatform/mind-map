import { disableToastUiUsageStatistics } from '@/nimi/toast-ui-privacy'
import Vue from 'vue'
import App from './App.vue'
import router from './router'
import store from './store'
import ElementUI from 'element-ui'
import 'element-ui/lib/theme-chalk/index.css'
import '@/assets/icon-font/iconfont.css'
import 'viewerjs/dist/viewer.css'
import VueViewer from 'v-viewer'
import i18n from './i18n'
import { getLang } from '@/api'
import { initNimiLifecycle } from '@/nimi/runtime'

Vue.config.productionTip = false
// Allow Nimi Web Components (<nimi-shell>, <nimi-model-pill>) without Vue 2 warnings.
Vue.config.ignoredElements = [/^nimi-/]

const bus = new Vue()
Vue.prototype.$bus = bus
Vue.use(ElementUI)
Vue.use(VueViewer)

// Disable Toast UI usageStatistics telemetry before any component mounts.
disableToastUiUsageStatistics()

// Passive Nimi lifecycle attach (never prompts or opens Nimi Center on cold load).
initNimiLifecycle()

const initApp = () => {
  i18n.locale = getLang()
  new Vue({
    render: h => h(App),
    router,
    store,
    i18n
  }).$mount('#app')
}

// 是否处于接管应用模式
if (window.takeOverApp) {
  window.initApp = initApp
  window.$bus = bus
} else {
  initApp()
}

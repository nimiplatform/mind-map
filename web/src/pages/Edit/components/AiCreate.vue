<template>
  <div>
    <!-- Nimi AI Mind Map Studio dialog -->
    <el-dialog
      class="nimiAiStudioDialog"
      :class="{ isDark: isDark }"
      :title="$t('nimi.aiStudioTitle')"
      :visible.sync="studioDialogVisible"
      width="640px"
      append-to-body
      @close="handleDialogClose"
    >
      <div class="studioBody" data-testid="nimi-ai-studio-dialog">
        <!-- Model pill header owned by Nimi Center -->
        <div class="modelPillBar">
          <div class="modelPillHint">{{ $t('nimi.modelHint') }}</div>
          <div class="modelPillMount">
            <nimi-model-pill
              v-show="activeTab !== 'illustration'"
              slot-id="main"
            ></nimi-model-pill>
            <nimi-model-pill
              v-show="activeTab === 'illustration'"
              slot-id="illustration"
            ></nimi-model-pill>
          </div>
        </div>

        <el-tabs v-model="activeTab" class="studioTabs">
          <!-- Tab 1: Generate Full Mind Map -->
          <el-tab-pane :label="$t('nimi.tabCreate')" name="create">
            <div class="tabPanel">
              <el-input
                type="textarea"
                :rows="5"
                :placeholder="$t('nimi.createPlaceholder')"
                v-model="createInput"
                data-testid="nimi-ai-create-input"
                @keydown.native.stop
              ></el-input>
              <div class="quickRow">
                <span class="quickLabel">{{ $t('nimi.createQuickExamples') }}</span>
                <el-tag
                  v-for="example in createExamples"
                  :key="example"
                  size="mini"
                  class="quickChip"
                  @click="createInput = example"
                >
                  {{ example }}
                </el-tag>
              </div>
              <div class="tip warning">{{ $t('nimi.createReplaceTip') }}</div>
            </div>
          </el-tab-pane>

          <!-- Tab 2: Expand Selected Branch -->
          <el-tab-pane :label="$t('nimi.tabExpand')" name="expand">
            <div class="tabPanel">
              <div class="targetBox">
                <span class="targetLabel">{{ $t('nimi.expandTargetLabel') }}:</span>
                <el-tag size="small" type="primary" data-testid="nimi-ai-expand-target">
                  {{ resolvedTargetLabel }}
                </el-tag>
              </div>
              <p v-if="!hasExplicitSelection" class="subtleHint">
                {{ $t('nimi.expandNoTarget') }}
              </p>
              <el-input
                type="textarea"
                :rows="4"
                :placeholder="$t('nimi.expandPlaceholder')"
                v-model="expandInput"
                data-testid="nimi-ai-expand-input"
                @keydown.native.stop
              ></el-input>
            </div>
          </el-tab-pane>

          <!-- Tab 3: Summarize / Reorganize Active Map -->
          <el-tab-pane :label="$t('nimi.tabSummarize')" name="summarize">
            <div class="tabPanel">
              <p class="subtleHint">{{ $t('nimi.summarizeDesc') }}</p>
              <div class="quickRow">
                <el-tag
                  size="mini"
                  class="quickChip"
                  @click="summarizeInput = $t('nimi.presetSummary')"
                >
                  {{ $t('nimi.presetSummary') }}
                </el-tag>
                <el-tag
                  size="mini"
                  class="quickChip"
                  @click="summarizeInput = $t('nimi.presetReorg')"
                >
                  {{ $t('nimi.presetReorg') }}
                </el-tag>
                <el-tag
                  size="mini"
                  class="quickChip"
                  @click="summarizeInput = $t('nimi.presetActions')"
                >
                  {{ $t('nimi.presetActions') }}
                </el-tag>
              </div>
              <el-input
                type="textarea"
                :rows="3"
                :placeholder="$t('nimi.summarizePlaceholder')"
                v-model="summarizeInput"
                data-testid="nimi-ai-summarize-input"
                @keydown.native.stop
              ></el-input>

              <div
                v-if="summarizeStreaming || summarizePreview"
                class="previewBox"
                data-testid="nimi-ai-summarize-preview"
              >
                <div class="previewHeader">
                  <span>{{ $t('nimi.previewLabel') }}</span>
                  <el-button
                    v-if="summarizeStreaming"
                    size="mini"
                    type="warning"
                    @click="stopActiveJob"
                  >
                    {{ $t('ai.stopGenerating') }}
                  </el-button>
                </div>
                <pre class="previewCode customScrollbar">{{ summarizePreview }}</pre>
              </div>
            </div>
          </el-tab-pane>

          <!-- Tab 4: Optional AI Node Cover & Visual Illustrator -->
          <el-tab-pane :label="$t('nimi.tabArtwork')" name="illustration">
            <div class="tabPanel">
              <div class="targetBox">
                <span class="targetLabel">{{ $t('nimi.artworkNodeLabel') }}:</span>
                <el-tag size="small" type="success" data-testid="nimi-ai-artwork-target">
                  {{ resolvedTargetLabel }}
                </el-tag>
              </div>
              <el-input
                type="textarea"
                :rows="3"
                :placeholder="$t('nimi.artworkPromptPlaceholder')"
                v-model="artworkPrompt"
                data-testid="nimi-ai-artwork-input"
                @keydown.native.stop
              ></el-input>

              <div class="artworkOptions">
                <div class="optionField">
                  <span class="optionLabel">{{ $t('nimi.artworkAspectRatio') }}</span>
                  <el-radio-group v-model="artworkAspectRatio" size="mini">
                    <el-radio-button label="16:9">16:9</el-radio-button>
                    <el-radio-button label="1:1">1:1</el-radio-button>
                    <el-radio-button label="4:3">4:3</el-radio-button>
                  </el-radio-group>
                </div>
                <div class="optionField styleField">
                  <span class="optionLabel">{{ $t('nimi.artworkStyleLabel') }}</span>
                  <el-input
                    v-model="artworkStyle"
                    size="mini"
                    :placeholder="$t('nimi.artworkStylePlaceholder')"
                    @keydown.native.stop
                  ></el-input>
                </div>
              </div>

              <div v-if="artworkGenerating" class="progressRow">
                <el-progress
                  :percentage="Math.min(100, Math.max(5, artworkProgressPercent))"
                  :stroke-width="10"
                ></el-progress>
                <div class="progressMeta">
                  <span>{{ $t('nimi.artworkGenerating') }}</span>
                  <el-button size="mini" type="warning" @click="stopActiveJob">
                    {{ $t('ai.stopGenerating') }}
                  </el-button>
                </div>
              </div>

              <div
                v-if="artworkResult"
                class="artworkPreviewBox"
                data-testid="nimi-ai-artwork-preview"
              >
                <img :src="artworkResult.dataUrl" :alt="artworkPrompt" />
                <div class="artworkPreviewActions">
                  <el-button
                    type="primary"
                    size="small"
                    data-testid="nimi-ai-artwork-apply-btn"
                    @click="applyArtworkToNode"
                  >
                    {{ $t('nimi.artworkApplyBtn') }}
                  </el-button>
                  <el-button size="small" @click="downloadArtwork">
                    {{ $t('nimi.artworkDownloadBtn') }}
                  </el-button>
                </div>
              </div>
            </div>
          </el-tab-pane>
        </el-tabs>
      </div>

      <div slot="footer" class="dialog-footer">
        <el-button @click="closeStudioDialog">{{ $t('ai.cancel') }}</el-button>

        <el-button
          v-if="activeTab === 'create'"
          type="primary"
          data-testid="nimi-ai-create-submit"
          @click="doAiCreate"
        >
          {{ $t('nimi.generateBtn') }}
        </el-button>

        <el-button
          v-else-if="activeTab === 'expand'"
          type="primary"
          data-testid="nimi-ai-expand-submit"
          @click="doAiExpand"
        >
          {{ $t('nimi.expandBtn') }}
        </el-button>

        <template v-else-if="activeTab === 'summarize'">
          <el-button
            type="primary"
            :loading="summarizeStreaming"
            data-testid="nimi-ai-summarize-submit"
            @click="doAiSummarize"
          >
            {{ $t('nimi.summarizeBtn') }}
          </el-button>
          <el-button
            v-if="summarizePreview && !summarizeStreaming"
            type="success"
            data-testid="nimi-ai-summarize-apply"
            @click="applySummarizedMap"
          >
            {{ $t('nimi.applyToCanvas') }}
          </el-button>
        </template>

        <el-button
          v-else-if="activeTab === 'illustration'"
          type="primary"
          :loading="artworkGenerating"
          data-testid="nimi-ai-artwork-submit"
          @click="doGenerateArtwork"
        >
          {{ $t('nimi.artworkGenerateBtn') }}
        </el-button>
      </div>
    </el-dialog>

    <!-- Non-blocking floating stop bar during live canvas streaming -->
    <div
      class="aiCreatingMask"
      ref="aiCreatingMaskRef"
      v-show="aiCreatingMaskVisible"
      data-testid="nimi-ai-streaming-mask"
    >
      <div class="streamingBanner">
        <i class="el-icon-loading"></i>
        <span>{{ $t('nimi.streamingStatus') }}</span>
        <el-button
          type="warning"
          size="mini"
          data-testid="nimi-ai-stop-btn"
          @click="stopActiveJob"
        >
          {{ $t('ai.stopGenerating') }}
        </el-button>
      </div>
    </div>

    <AiConfigDialog v-model="aiConfigDialogVisible"></AiConfigDialog>
  </div>
</template>

<script>
import {
  createUid,
  isUndef,
  checkNodeOuter
} from 'simple-mind-map/src/utils'
import { mapState } from 'vuex'
import AiConfigDialog from './AiConfigDialog.vue'
import { onNimiSessionCleared } from '@/nimi/runtime'
import {
  extractMindMapOutline,
  generateNodeIllustration,
  parseBranchChildrenMarkdown,
  parseFullMindMapMarkdown,
  streamMindMapText,
  stripHtmlToPlainText
} from '@/nimi/ai-client'

export default {
  components: {
    AiConfigDialog
  },
  props: {
    mindMap: {
      type: Object
    }
  },
  data() {
    return {
      studioDialogVisible: false,
      activeTab: 'create',
      aiConfigDialogVisible: false,
      aiCreatingMaskVisible: false,

      activeNodes: [],
      explicitTargetNode: null,

      createInput: '',
      expandInput: '',
      summarizeInput: '',
      summarizePreview: '',
      summarizeStreaming: false,

      artworkPrompt: '',
      artworkAspectRatio: '16:9',
      artworkStyle: '',
      artworkGenerating: false,
      artworkProgressPercent: 0,
      artworkResult: null,

      activeAbortController: null,
      uidMap: {},
      latestUid: '',
      renderTimer: null,
      lastRenderedSignature: '',
      unsubCleared: null
    }
  },
  computed: {
    ...mapState({
      isDark: state => state.localConfig.isDark
    }),
    createExamples() {
      return [
        this.$t('nimi.example1'),
        this.$t('nimi.example2'),
        this.$t('nimi.example3')
      ]
    },
    resolvedTargetNode() {
      if (this.explicitTargetNode) {
        return this.explicitTargetNode
      }
      if (this.activeNodes && this.activeNodes.length > 0) {
        return this.activeNodes[0]
      }
      return this.mindMap?.renderer?.root || null
    },
    hasExplicitSelection() {
      return Boolean(
        this.explicitTargetNode || (this.activeNodes && this.activeNodes.length > 0)
      )
    },
    resolvedTargetLabel() {
      const node = this.resolvedTargetNode
      if (!node || typeof node.getData !== 'function') {
        return this.$t('edit.root')
      }
      return stripHtmlToPlainText(node.getData('text')) || this.$t('edit.root')
    }
  },
  created() {
    this.$bus.$on('node_active', this.onNodeActive)
    this.$bus.$on('ai_create_all', this.openCreateTab)
    this.$bus.$on('ai_create_part', this.openExpandTab)
    this.$bus.$on('ai_summarize', this.openSummarizeTab)
    this.$bus.$on('ai_node_artwork', this.openArtworkTab)
    this.$bus.$on('showAiConfigDialog', this.showAiConfigDialog)
    this.unsubCleared = onNimiSessionCleared(() => {
      this.stopActiveJob(true)
    })
  },
  mounted() {
    if (this.$refs.aiCreatingMaskRef) {
      document.body.appendChild(this.$refs.aiCreatingMaskRef)
    }
  },
  beforeDestroy() {
    this.stopActiveJob(true)
    this.$bus.$off('node_active', this.onNodeActive)
    this.$bus.$off('ai_create_all', this.openCreateTab)
    this.$bus.$off('ai_create_part', this.openExpandTab)
    this.$bus.$off('ai_summarize', this.openSummarizeTab)
    this.$bus.$off('ai_node_artwork', this.openArtworkTab)
    this.$bus.$off('showAiConfigDialog', this.showAiConfigDialog)
    if (this.unsubCleared) this.unsubCleared()
    if (this.$refs.aiCreatingMaskRef && this.$refs.aiCreatingMaskRef.parentNode) {
      this.$refs.aiCreatingMaskRef.parentNode.removeChild(this.$refs.aiCreatingMaskRef)
    }
  },
  methods: {
    onNodeActive(_node, activeNodeList = []) {
      this.activeNodes = [...activeNodeList]
    },

    showAiConfigDialog() {
      this.aiConfigDialogVisible = true
    },

    openCreateTab() {
      this.explicitTargetNode = null
      this.activeTab = 'create'
      this.studioDialogVisible = true
    },

    openExpandTab(node) {
      this.explicitTargetNode = node || null
      this.activeTab = 'expand'
      this.studioDialogVisible = true
    },

    openSummarizeTab() {
      this.explicitTargetNode = null
      this.activeTab = 'summarize'
      this.studioDialogVisible = true
    },

    openArtworkTab(node) {
      this.explicitTargetNode = node || null
      this.activeTab = 'illustration'
      if (!this.artworkPrompt.trim()) {
        const label = this.resolvedTargetLabel
        if (label) {
          this.artworkPrompt = label
        }
      }
      this.studioDialogVisible = true
    },

    closeStudioDialog() {
      if (this.summarizeStreaming || this.artworkGenerating) {
        this.stopActiveJob(true)
      }
      this.studioDialogVisible = false
    },

    handleDialogClose() {
      if (this.summarizeStreaming || this.artworkGenerating) {
        this.stopActiveJob(true)
      }
    },

    stopActiveJob(silent = false) {
      if (this.renderTimer) {
        clearTimeout(this.renderTimer)
        this.renderTimer = null
      }
      if (this.activeAbortController) {
        this.activeAbortController.abort()
        this.activeAbortController = null
      }
      const wasActive =
        this.aiCreatingMaskVisible || this.summarizeStreaming || this.artworkGenerating
      this.aiCreatingMaskVisible = false
      this.summarizeStreaming = false
      this.artworkGenerating = false
      if (wasActive && !silent) {
        this.$message.info(this.$t('ai.stoppedGenerating'))
      }
    },

    getNodeBreadcrumb(node) {
      const parts = []
      let current = node
      let guard = 0
      while (current && guard < 12) {
        const text =
          typeof current.getData === 'function'
            ? stripHtmlToPlainText(current.getData('text'))
            : ''
        if (text) {
          parts.unshift(text)
        }
        current = current.parent
        guard += 1
      }
      return parts.join(' > ')
    },

    assignStableUids(data) {
      const seenUids = new Set()
      const walk = (node, parentUid = '') => {
        if (!node || typeof node !== 'object') return
        if (!node.data) {
          node.data = {}
        }
        if (isUndef(node.data.uid)) {
          const key = `${parentUid}::${node.data.text || ''}`
          let uid = this.uidMap[key] || createUid()
          if (seenUids.has(uid)) {
            uid = createUid()
          }
          node.data.uid = uid
          this.uidMap[key] = uid
          this.latestUid = uid
        }
        seenUids.add(node.data.uid)
        if (Array.isArray(node.children)) {
          node.children.forEach(child => walk(child, node.data.uid))
        }
      }
      walk(data)
    },

    checkNodeOuterPosition() {
      if (!this.latestUid || !this.mindMap?.renderer) return
      const latestNode = this.mindMap.renderer.findNodeByUid(this.latestUid)
      if (!latestNode) return
      const { isOuter, offsetLeft, offsetTop } = checkNodeOuter(
        this.mindMap,
        latestNode,
        100,
        100
      )
      if (isOuter) {
        this.mindMap.view.translateXY(offsetLeft, offsetTop)
      }
    },

    // ── Mode 1: Generate Full Mind Map ──────────────────────────────────────

    async doAiCreate() {
      const prompt = this.createInput.trim()
      if (!prompt) {
        this.$message.warning(this.$t('ai.noInputTip'))
        return
      }

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.uidMap = {}
      this.latestUid = ''
      this.lastRenderedSignature = ''

      let hasRenderedAny = false
      const scheduleRender = (text, isFinal) => {
        const doRender = () => {
          const lines = isFinal ? text : text.split(/\r?\n/).slice(0, -1).join('\n')
          const treeData = parseFullMindMapMarkdown(lines, prompt.slice(0, 48))
          if (!treeData) return
          this.assignStableUids(treeData)
          const sig = JSON.stringify(treeData)
          if (!isFinal && sig === this.lastRenderedSignature) return
          this.lastRenderedSignature = sig
          if (!hasRenderedAny) {
            hasRenderedAny = true
            this.studioDialogVisible = false
            this.aiCreatingMaskVisible = true
            this.mindMap.renderer.setRootNodeCenter()
            this.mindMap.setData(treeData)
          } else {
            this.mindMap.updateData(treeData)
          }
          this.checkNodeOuterPosition()
        }

        if (isFinal) {
          if (this.renderTimer) {
            clearTimeout(this.renderTimer)
            this.renderTimer = null
          }
          doRender()
          return
        }
        if (!this.renderTimer) {
          this.renderTimer = setTimeout(() => {
            this.renderTimer = null
            doRender()
          }, 220)
        }
      }

      const result = await streamMindMapText({
        mode: 'create',
        prompt,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          if (!hasRenderedAny) {
            this.studioDialogVisible = false
            this.aiCreatingMaskVisible = true
          }
          scheduleRender(accumulated, false)
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.aiCreatingMaskVisible = false
      if (this.renderTimer) {
        clearTimeout(this.renderTimer)
        this.renderTimer = null
      }

      if (result.status === 'connection-required') {
        // Nimi Shell already opened contextual Nimi Center drawer; do not show error toast.
        return
      }
      if (result.status === 'cancelled') {
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      scheduleRender(result.cleanedMarkdown, true)
      this.createInput = ''
      this.mindMap?.view?.fit?.()
      this.$message.success(this.$t('ai.aiGenerationSuccess'))
    },

    // ── Mode 2: Expand Selected Branch ──────────────────────────────────────

    async doAiExpand() {
      const targetNode = this.resolvedTargetNode
      if (!targetNode || !this.mindMap) {
        this.$message.warning(this.$t('nimi.expandNoTarget'))
        return
      }

      // Ensure the target node carries a stable uid in serialized mindMap data.
      let targetUid = targetNode.getData('uid')
      if (!targetUid) {
        targetUid = targetNode.uid || createUid()
        targetNode.setData({ uid: targetUid })
      }

      const currentMindMapData = this.mindMap.getData()
      const baseSnapshotJson = JSON.stringify(currentMindMapData)
      const rootTitle = stripHtmlToPlainText(currentMindMapData?.data?.text)
      const targetNodeTitle = stripHtmlToPlainText(targetNode.getData('text'))
      const branchPath = this.getNodeBreadcrumb(targetNode)

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.uidMap = {}
      this.latestUid = ''
      this.lastRenderedSignature = ''

      const mergeChildrenIntoTree = newChildren => {
        const cloned = JSON.parse(baseSnapshotJson)
        let attached = false
        const walk = node => {
          if (attached || !node) return
          if (node.data && node.data.uid === targetUid) {
            if (!Array.isArray(node.children)) {
              node.children = []
            }
            node.children.push(...newChildren)
            attached = true
            return
          }
          if (Array.isArray(node.children)) {
            node.children.forEach(walk)
          }
        }
        walk(cloned)
        if (!attached) {
          if (!Array.isArray(cloned.children)) cloned.children = []
          cloned.children.push(...newChildren)
        }
        return cloned
      }

      const scheduleBranchRender = (text, isFinal) => {
        const doRender = () => {
          const lines = isFinal ? text : text.split(/\r?\n/).slice(0, -1).join('\n')
          const children = parseBranchChildrenMarkdown(lines, targetNodeTitle)
          if (!children.length) return
          children.forEach(child => this.assignStableUids(child))
          const sig = JSON.stringify(children)
          if (!isFinal && sig === this.lastRenderedSignature) return
          this.lastRenderedSignature = sig
          const mergedTree = mergeChildrenIntoTree(children)
          this.mindMap.updateData(mergedTree)
          this.checkNodeOuterPosition()
        }

        if (isFinal) {
          if (this.renderTimer) {
            clearTimeout(this.renderTimer)
            this.renderTimer = null
          }
          doRender()
          return
        }
        if (!this.renderTimer) {
          this.renderTimer = setTimeout(() => {
            this.renderTimer = null
            doRender()
          }, 220)
        }
      }

      const result = await streamMindMapText({
        mode: 'expand',
        prompt: this.expandInput.trim(),
        rootTitle,
        targetNodeTitle,
        branchPath,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          if (this.studioDialogVisible) {
            this.studioDialogVisible = false
            this.aiCreatingMaskVisible = true
          }
          scheduleBranchRender(accumulated, false)
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.aiCreatingMaskVisible = false
      if (this.renderTimer) {
        clearTimeout(this.renderTimer)
        this.renderTimer = null
      }

      if (result.status === 'connection-required') {
        return
      }
      if (result.status === 'cancelled') {
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      scheduleBranchRender(result.cleanedMarkdown, true)
      this.expandInput = ''
      this.explicitTargetNode = null
      this.$message.success(this.$t('ai.aiGenerationSuccess'))
    },

    // ── Mode 3: Summarize / Reorganize Active Map ───────────────────────────

    async doAiSummarize() {
      const currentData = this.mindMap?.getData?.()
      const outline = extractMindMapOutline(currentData)
      if (!outline) {
        this.$message.warning(this.$t('ai.noInputTip'))
        return
      }

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.summarizeStreaming = true
      this.summarizePreview = ''

      const result = await streamMindMapText({
        mode: 'summarize',
        prompt: this.summarizeInput.trim(),
        rootTitle: stripHtmlToPlainText(currentData?.data?.text),
        mapOutline: outline,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          this.summarizePreview = accumulated
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.summarizeStreaming = false

      if (result.status === 'connection-required') {
        return
      }
      if (result.status === 'cancelled') {
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      this.summarizePreview = result.cleanedMarkdown
    },

    applySummarizedMap() {
      const treeData = parseFullMindMapMarkdown(this.summarizePreview)
      if (!treeData) {
        this.$message.warning(this.$t('ai.generationFailed'))
        return
      }
      this.uidMap = {}
      this.assignStableUids(treeData)
      this.mindMap.updateData(treeData)
      this.mindMap?.view?.fit?.()
      this.studioDialogVisible = false
      this.$message.success(this.$t('nimi.appliedToCanvas'))
    },

    // ── Mode 4: Optional AI Node Cover Artwork (`image.generate`) ───────────

    async doGenerateArtwork() {
      const prompt = this.artworkPrompt.trim()
      if (!prompt) {
        this.$message.warning(this.$t('ai.noInputTip'))
        return
      }

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.artworkGenerating = true
      this.artworkProgressPercent = 8
      this.artworkResult = null

      const result = await generateNodeIllustration({
        prompt,
        aspectRatio: this.artworkAspectRatio,
        style: this.artworkStyle,
        signal: controller.signal,
        onProgress: progress => {
          if (typeof progress.progressPercent === 'number' && progress.progressPercent > 0) {
            this.artworkProgressPercent = Math.round(progress.progressPercent)
          }
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.artworkGenerating = false

      if (result.status === 'connection-required') {
        return
      }
      if (result.status === 'cancelled') {
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      this.artworkProgressPercent = 100
      this.artworkResult = result
    },

    applyArtworkToNode() {
      if (!this.artworkResult) return
      const targetNode = this.resolvedTargetNode
      if (!targetNode || typeof targetNode.setImage !== 'function') {
        return
      }
      targetNode.setImage({
        url: this.artworkResult.dataUrl,
        title: this.artworkPrompt.trim().slice(0, 80),
        width: this.artworkResult.displayWidth,
        height: this.artworkResult.displayHeight
      })
      this.$message.success(this.$t('nimi.artworkApplied'))
      this.studioDialogVisible = false
    },

    downloadArtwork() {
      if (!this.artworkResult) return
      const link = document.createElement('a')
      link.href = this.artworkResult.dataUrl
      link.download = `mindmap-node-artwork-${Date.now()}.png`
      link.click()
    }
  }
}
</script>

<style lang="less" scoped>
.nimiAiStudioDialog {
  /deep/ .el-dialog__body {
    padding: 12px 20px 16px;
  }

  .modelPillBar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    padding: 8px 12px;
    margin-bottom: 12px;
    border-radius: 8px;
    background: rgba(64, 158, 255, 0.08);
    border: 1px solid rgba(64, 158, 255, 0.2);

    .modelPillHint {
      font-size: 12px;
      color: #606266;
      flex: 1;
      min-width: 200px;
    }

    .modelPillMount {
      display: flex;
      align-items: center;
      flex-shrink: 0;
    }
  }

  .tabPanel {
    padding-top: 6px;

    .quickRow {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 10px;
      margin-bottom: 10px;

      .quickLabel {
        font-size: 12px;
        color: #909399;
      }

      .quickChip {
        cursor: pointer;
      }
    }

    .targetBox {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;

      .targetLabel {
        font-size: 13px;
        font-weight: 500;
      }
    }

    .subtleHint {
      font-size: 12px;
      color: #909399;
      margin-bottom: 10px;
      line-height: 1.5;
    }

    .tip {
      margin-top: 10px;
      font-size: 12px;
      line-height: 1.5;

      &.warning {
        color: #e6a23c;
      }
    }

    .previewBox {
      margin-top: 12px;
      border: 1px solid rgba(128, 128, 128, 0.25);
      border-radius: 6px;
      overflow: hidden;

      .previewHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        background: rgba(128, 128, 128, 0.08);
      }

      .previewCode {
        margin: 0;
        padding: 10px 12px;
        max-height: 200px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
        font-size: 12px;
        line-height: 1.5;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
    }

    .artworkOptions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 14px;
      margin-top: 12px;

      .optionField {
        display: flex;
        align-items: center;
        gap: 8px;

        .optionLabel {
          font-size: 12px;
          color: #606266;
          white-space: nowrap;
        }
      }

      .styleField {
        flex: 1;
        min-width: 180px;
      }
    }

    .progressRow {
      margin-top: 14px;

      .progressMeta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-top: 6px;
        font-size: 12px;
        color: #606266;
      }
    }

    .artworkPreviewBox {
      margin-top: 14px;
      text-align: center;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid rgba(128, 128, 128, 0.25);

      img {
        max-width: 100%;
        max-height: 240px;
        border-radius: 6px;
        object-fit: contain;
        margin-bottom: 10px;
      }

      .artworkPreviewActions {
        display: flex;
        justify-content: center;
        gap: 10px;
      }
    }
  }

  &.isDark {
    .modelPillBar .modelPillHint,
    .tabPanel .artworkOptions .optionField .optionLabel,
    .tabPanel .progressRow .progressMeta {
      color: hsla(0, 0%, 100%, 0.72);
    }

    .tabPanel .previewBox .previewCode {
      color: hsla(0, 0%, 100%, 0.9);
    }
  }
}

.aiCreatingMask {
  position: fixed;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  z-index: 99999;
  background-color: rgba(0, 0, 0, 0.06);

  .streamingBanner {
    position: absolute;
    left: 50%;
    top: 96px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
    border-radius: 999px;
    background: #ffffff;
    color: #303133;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.16);
    font-size: 13px;
    font-weight: 500;
  }
}
</style>

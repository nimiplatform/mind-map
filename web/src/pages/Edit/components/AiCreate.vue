<template>
  <div>
    <!-- Nimi AI Mind Map Studio dialog -->
    <el-dialog
      class="nimiAiStudioDialog"
      :class="{ isDark: isDark }"
      :title="$t('nimi.aiStudioTitle')"
      :visible.sync="studioDialogVisible"
      width="680px"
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
          <!-- Tab 1: Generate Full Mind Map (non-destructive proposal review) -->
          <el-tab-pane :label="$t('nimi.tabCreate')" name="create">
            <div class="tabPanel">
              <el-input
                type="textarea"
                :rows="4"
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
              <div class="subtleHint">{{ $t('nimi.createReplaceTip') }}</div>

              <div
                v-if="createStreaming || createFlatProposals.length > 0 || createPreview"
                class="proposalBox"
                data-testid="nimi-ai-create-proposals"
              >
                <div class="proposalHeader">
                  <span>{{
                    createStreaming ? $t('nimi.streamingProposals') : $t('nimi.proposalsTitle')
                  }}</span>
                  <div class="proposalHeaderActions">
                    <el-button
                      v-if="createStreaming"
                      size="mini"
                      type="warning"
                      data-testid="nimi-ai-create-stop"
                      @click="stopActiveJob(false)"
                    >
                      {{ $t('ai.stopGenerating') }}
                    </el-button>
                    <template v-else-if="createFlatProposals.length > 0">
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('create', true)"
                      >
                        {{ $t('nimi.selectAllBtn') }}
                      </el-button>
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('create', false)"
                      >
                        {{ $t('nimi.clearSelectionBtn') }}
                      </el-button>
                    </template>
                  </div>
                </div>

                <div
                  v-if="createFlatProposals.length > 0"
                  class="proposalList customScrollbar"
                >
                  <div
                    v-for="item in createFlatProposals"
                    :key="item.id"
                    class="proposalRow"
                    :class="[item.status]"
                    :style="{ paddingLeft: `${10 + Math.min(item.depth, 5) * 18}px` }"
                    :data-testid="`nimi-create-proposal-${item.id}`"
                  >
                    <el-checkbox
                      :value="item.selected"
                      :disabled="createStreaming || item.status !== 'pending'"
                      @change="val => onToggleProposal(item, val)"
                    ></el-checkbox>
                    <span class="proposalText">{{ item.text }}</span>
                    <div class="proposalRowActions">
                      <el-tag
                        v-if="item.status === 'accepted'"
                        size="mini"
                        type="success"
                      >
                        {{ $t('nimi.acceptedTag') }}
                      </el-tag>
                      <el-tag
                        v-else-if="item.status === 'rejected'"
                        size="mini"
                        type="info"
                      >
                        {{ $t('nimi.dismissedTag') }}
                      </el-tag>
                      <template v-else-if="!createStreaming">
                        <el-button
                          size="mini"
                          type="primary"
                          plain
                          :data-testid="`nimi-proposal-accept-${item.id}`"
                          @click="acceptSingleProposal(item, 'create')"
                        >
                          {{ $t('nimi.acceptNodeBtn') }}
                        </el-button>
                        <el-button
                          size="mini"
                          type="text"
                          :data-testid="`nimi-proposal-dismiss-${item.id}`"
                          @click="dismissSingleProposal(item)"
                        >
                          {{ $t('nimi.dismissNodeBtn') }}
                        </el-button>
                      </template>
                    </div>
                  </div>
                </div>
                <pre v-else class="previewCode customScrollbar">{{ createPreview }}</pre>
              </div>
            </div>
          </el-tab-pane>

          <!-- Tab 2: Expand Selected Branch (per-node proposal review & live attachment) -->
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
                :rows="3"
                :placeholder="$t('nimi.expandPlaceholder')"
                v-model="expandInput"
                data-testid="nimi-ai-expand-input"
                @keydown.native.stop
              ></el-input>

              <div
                v-if="expandStreaming || expandFlatProposals.length > 0 || expandPreview"
                class="proposalBox"
                data-testid="nimi-ai-expand-proposals"
              >
                <div class="proposalHeader">
                  <span>{{
                    expandStreaming ? $t('nimi.streamingProposals') : $t('nimi.proposalsTitle')
                  }}</span>
                  <div class="proposalHeaderActions">
                    <el-button
                      v-if="expandStreaming"
                      size="mini"
                      type="warning"
                      data-testid="nimi-ai-expand-stop"
                      @click="stopActiveJob(false)"
                    >
                      {{ $t('ai.stopGenerating') }}
                    </el-button>
                    <template v-else-if="expandFlatProposals.length > 0">
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('expand', true)"
                      >
                        {{ $t('nimi.selectAllBtn') }}
                      </el-button>
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('expand', false)"
                      >
                        {{ $t('nimi.clearSelectionBtn') }}
                      </el-button>
                    </template>
                  </div>
                </div>

                <div
                  v-if="expandFlatProposals.length > 0"
                  class="proposalList customScrollbar"
                >
                  <div
                    v-for="item in expandFlatProposals"
                    :key="item.id"
                    class="proposalRow"
                    :class="[item.status]"
                    :style="{ paddingLeft: `${10 + Math.min(item.depth, 5) * 18}px` }"
                    :data-testid="`nimi-expand-proposal-${item.id}`"
                  >
                    <el-checkbox
                      :value="item.selected"
                      :disabled="expandStreaming || item.status !== 'pending'"
                      @change="val => onToggleProposal(item, val)"
                    ></el-checkbox>
                    <span class="proposalText">{{ item.text }}</span>
                    <div class="proposalRowActions">
                      <el-tag
                        v-if="item.status === 'accepted'"
                        size="mini"
                        type="success"
                      >
                        {{ $t('nimi.acceptedTag') }}
                      </el-tag>
                      <el-tag
                        v-else-if="item.status === 'rejected'"
                        size="mini"
                        type="info"
                      >
                        {{ $t('nimi.dismissedTag') }}
                      </el-tag>
                      <template v-else-if="!expandStreaming">
                        <el-button
                          size="mini"
                          type="primary"
                          plain
                          :data-testid="`nimi-proposal-accept-${item.id}`"
                          @click="acceptSingleProposal(item, 'expand')"
                        >
                          {{ $t('nimi.acceptNodeBtn') }}
                        </el-button>
                        <el-button
                          size="mini"
                          type="text"
                          :data-testid="`nimi-proposal-dismiss-${item.id}`"
                          @click="dismissSingleProposal(item)"
                        >
                          {{ $t('nimi.dismissNodeBtn') }}
                        </el-button>
                      </template>
                    </div>
                  </div>
                </div>
                <pre v-else class="previewCode customScrollbar">{{ expandPreview }}</pre>
              </div>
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
                v-if="summarizeStreaming || summarizeFlatProposals.length > 0 || summarizePreview"
                class="proposalBox"
                data-testid="nimi-ai-summarize-preview"
              >
                <div class="proposalHeader">
                  <span>{{
                    summarizeStreaming ? $t('nimi.streamingProposals') : $t('nimi.proposalsTitle')
                  }}</span>
                  <div class="proposalHeaderActions">
                    <el-button
                      v-if="summarizeStreaming"
                      size="mini"
                      type="warning"
                      @click="stopActiveJob(false)"
                    >
                      {{ $t('ai.stopGenerating') }}
                    </el-button>
                    <template v-else-if="summarizeFlatProposals.length > 0">
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('summarize', true)"
                      >
                        {{ $t('nimi.selectAllBtn') }}
                      </el-button>
                      <el-button
                        size="mini"
                        type="text"
                        @click="setTabProposalsSelected('summarize', false)"
                      >
                        {{ $t('nimi.clearSelectionBtn') }}
                      </el-button>
                    </template>
                  </div>
                </div>

                <div
                  v-if="summarizeFlatProposals.length > 0"
                  class="proposalList customScrollbar"
                >
                  <div
                    v-for="item in summarizeFlatProposals"
                    :key="item.id"
                    class="proposalRow"
                    :class="[item.status]"
                    :style="{ paddingLeft: `${10 + Math.min(item.depth, 5) * 18}px` }"
                  >
                    <el-checkbox
                      :value="item.selected"
                      :disabled="summarizeStreaming || item.status !== 'pending'"
                      @change="val => onToggleProposal(item, val)"
                    ></el-checkbox>
                    <span class="proposalText">{{ item.text }}</span>
                    <div class="proposalRowActions">
                      <el-tag
                        v-if="item.status === 'accepted'"
                        size="mini"
                        type="success"
                      >
                        {{ $t('nimi.acceptedTag') }}
                      </el-tag>
                      <el-tag
                        v-else-if="item.status === 'rejected'"
                        size="mini"
                        type="info"
                      >
                        {{ $t('nimi.dismissedTag') }}
                      </el-tag>
                      <template v-else-if="!summarizeStreaming">
                        <el-button
                          size="mini"
                          type="primary"
                          plain
                          @click="acceptSingleProposal(item, 'summarize')"
                        >
                          {{ $t('nimi.acceptNodeBtn') }}
                        </el-button>
                        <el-button
                          size="mini"
                          type="text"
                          @click="dismissSingleProposal(item)"
                        >
                          {{ $t('nimi.dismissNodeBtn') }}
                        </el-button>
                      </template>
                    </div>
                  </div>
                </div>
                <pre v-else class="previewCode customScrollbar">{{ summarizePreview }}</pre>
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
                  <el-button size="mini" type="warning" @click="stopActiveJob(false)">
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

        <template v-if="activeTab === 'create'">
          <el-button
            type="primary"
            :loading="createStreaming"
            data-testid="nimi-ai-create-submit"
            @click="doAiCreate"
          >
            {{ $t('nimi.generateBtn') }}
          </el-button>
          <el-button
            v-if="!createStreaming && createPendingSelectedCount > 0"
            type="primary"
            plain
            data-testid="nimi-ai-create-insert-selected"
            @click="acceptSelectedCreateBranches"
          >
            {{ $t('nimi.insertSelectedBranchesBtn') }}
          </el-button>
          <el-button
            v-if="!createStreaming && createRootProposal"
            type="success"
            data-testid="nimi-ai-create-apply-map"
            @click="applyCreateAsNewMap"
          >
            {{ $t('nimi.applyNewMapBtn') }}
          </el-button>
        </template>

        <template v-else-if="activeTab === 'expand'">
          <el-button
            type="primary"
            :loading="expandStreaming"
            data-testid="nimi-ai-expand-submit"
            @click="doAiExpand"
          >
            {{ $t('nimi.expandBtn') }}
          </el-button>
          <el-button
            v-if="!expandStreaming && expandPendingSelectedCount > 0"
            type="success"
            data-testid="nimi-ai-expand-apply-selected"
            @click="acceptSelectedExpandProposals"
          >
            {{ $t('nimi.acceptSelectedBtn', { count: expandPendingSelectedCount }) }}
          </el-button>
        </template>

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
            v-if="!summarizeStreaming && (summarizeRootProposal || summarizePreview)"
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

    <AiConfigDialog v-model="aiConfigDialogVisible"></AiConfigDialog>
  </div>
</template>

<script>
import { createUid, isUndef } from 'simple-mind-map/src/utils'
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
import {
  acceptProposalNodeOntoTarget,
  acceptSelectedProposalsOntoTarget,
  buildFullMapProposal,
  buildProposalNodes,
  collectSelectedFullMapTree,
  countPendingSelectedProposals,
  flattenProposalNodes,
  rejectProposalNode,
  resolveLiveTargetNode,
  setAllProposalsSelected,
  setProposalSelectionRecursive
} from '@/nimi/proposals'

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

      activeNodes: [],
      explicitTargetNode: null,
      expandTargetUid: null,
      artworkTargetUid: null,

      createInput: '',
      createPreview: '',
      createStreaming: false,
      createRootProposal: null,

      expandInput: '',
      expandPreview: '',
      expandStreaming: false,
      expandProposals: [],

      summarizeInput: '',
      summarizePreview: '',
      summarizeStreaming: false,
      summarizeRootProposal: null,

      artworkPrompt: '',
      artworkAspectRatio: '16:9',
      artworkStyle: '',
      artworkGenerating: false,
      artworkProgressPercent: 0,
      artworkResult: null,

      activeAbortController: null,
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
    },
    createFlatProposals() {
      return this.createRootProposal ? flattenProposalNodes([this.createRootProposal]) : []
    },
    createPendingSelectedCount() {
      return this.createRootProposal
        ? countPendingSelectedProposals(this.createRootProposal.children)
        : 0
    },
    expandFlatProposals() {
      return flattenProposalNodes(this.expandProposals)
    },
    expandPendingSelectedCount() {
      return countPendingSelectedProposals(this.expandProposals)
    },
    summarizeFlatProposals() {
      return this.summarizeRootProposal
        ? flattenProposalNodes([this.summarizeRootProposal])
        : []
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
  beforeDestroy() {
    this.stopActiveJob(true)
    this.$bus.$off('node_active', this.onNodeActive)
    this.$bus.$off('ai_create_all', this.openCreateTab)
    this.$bus.$off('ai_create_part', this.openExpandTab)
    this.$bus.$off('ai_summarize', this.openSummarizeTab)
    this.$bus.$off('ai_node_artwork', this.openArtworkTab)
    this.$bus.$off('showAiConfigDialog', this.showAiConfigDialog)
    if (this.unsubCleared) this.unsubCleared()
  },
  methods: {
    onNodeActive(_node, activeNodeList = []) {
      this.activeNodes = [...activeNodeList]
    },

    showAiConfigDialog() {
      this.aiConfigDialogVisible = true
    },

    ensureNodeUid(node) {
      if (!node) return null
      let uid = typeof node.getData === 'function' ? node.getData('uid') : null
      if (!uid) {
        uid = node.uid || createUid()
        if (typeof node.setData === 'function') {
          node.setData({ uid })
        }
      }
      return uid
    },

    openCreateTab() {
      this.explicitTargetNode = null
      this.activeTab = 'create'
      this.studioDialogVisible = true
    },

    openExpandTab(node) {
      this.explicitTargetNode = node || null
      this.expandTargetUid = this.ensureNodeUid(this.resolvedTargetNode)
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
      this.artworkTargetUid = this.ensureNodeUid(this.resolvedTargetNode)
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
      this.stopActiveJob(true)
      this.studioDialogVisible = false
    },

    handleDialogClose() {
      this.stopActiveJob(true)
    },

    stopActiveJob(silent = false) {
      if (this.activeAbortController) {
        this.activeAbortController.abort()
        this.activeAbortController = null
      }
      const wasActive =
        this.createStreaming ||
        this.expandStreaming ||
        this.summarizeStreaming ||
        this.artworkGenerating
      this.createStreaming = false
      this.expandStreaming = false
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

    assignFreshUids(data) {
      const walk = node => {
        if (!node || typeof node !== 'object') return
        if (!node.data) {
          node.data = {}
        }
        if (isUndef(node.data.uid)) {
          node.data.uid = createUid()
        }
        if (Array.isArray(node.children)) {
          node.children.forEach(walk)
        }
      }
      walk(data)
    },

    onToggleProposal(item, checked) {
      setProposalSelectionRecursive(item, Boolean(checked))
    },

    setTabProposalsSelected(tab, selected) {
      if (tab === 'create' && this.createRootProposal) {
        setAllProposalsSelected([this.createRootProposal], selected)
      } else if (tab === 'expand') {
        setAllProposalsSelected(this.expandProposals, selected)
      } else if (tab === 'summarize' && this.summarizeRootProposal) {
        setAllProposalsSelected([this.summarizeRootProposal], selected)
      }
    },

    dismissSingleProposal(item) {
      rejectProposalNode(item)
    },

    acceptSingleProposal(item, tab) {
      const targetUid =
        tab === 'expand'
          ? this.expandTargetUid || this.ensureNodeUid(this.resolvedTargetNode)
          : this.ensureNodeUid(this.resolvedTargetNode)
      const accepted = acceptProposalNodeOntoTarget(
        this.mindMap,
        targetUid,
        item,
        this.resolvedTargetNode
      )
      if (!accepted) {
        this.$message.warning(this.$t('nimi.targetNodeMissing'))
        return
      }
      this.$message.success(this.$t('nimi.nodeAcceptedSuccess', { text: item.text }))
    },

    // ── Mode 1: Generate Full Mind Map (non-destructive proposal stream) ────

    async doAiCreate() {
      const prompt = this.createInput.trim()
      if (!prompt) {
        this.$message.warning(this.$t('ai.noInputTip'))
        return
      }

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.createStreaming = true
      this.createPreview = ''
      this.createRootProposal = null

      const result = await streamMindMapText({
        mode: 'create',
        prompt,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          this.createPreview = accumulated
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.createStreaming = false

      if (result.status === 'connection-required') {
        return
      }
      if (result.status === 'cancelled') {
        // Canvas remains completely untouched on cancel or disconnect.
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      this.createPreview = result.cleanedMarkdown
      const parsed = parseFullMindMapMarkdown(result.cleanedMarkdown, prompt.slice(0, 48))
      if (parsed) {
        this.createRootProposal = buildFullMapProposal(parsed)
      }
    },

    acceptSelectedCreateBranches() {
      if (!this.createRootProposal) return
      const targetUid = this.ensureNodeUid(this.resolvedTargetNode)
      const count = acceptSelectedProposalsOntoTarget(
        this.mindMap,
        targetUid,
        this.createRootProposal.children,
        this.resolvedTargetNode
      )
      if (count <= 0) {
        this.$message.warning(this.$t('nimi.noProposalsSelected'))
        return
      }
      this.$message.success(this.$t('nimi.nodesAcceptedSuccess', { count }))
    },

    applyCreateAsNewMap() {
      const treeData = collectSelectedFullMapTree(this.createRootProposal)
      if (!treeData) {
        this.$message.warning(this.$t('nimi.noProposalsSelected'))
        return
      }
      this.assignFreshUids(treeData)
      this.mindMap.updateData(treeData)
      this.mindMap?.view?.fit?.()
      this.studioDialogVisible = false
      this.$message.success(this.$t('nimi.appliedToCanvas'))
    },

    // ── Mode 2: Expand Selected Branch (per-node review, live insertion) ────

    async doAiExpand() {
      const targetNode = this.resolvedTargetNode
      if (!targetNode || !this.mindMap) {
        this.$message.warning(this.$t('nimi.expandNoTarget'))
        return
      }

      const targetUid = this.ensureNodeUid(targetNode)
      this.expandTargetUid = targetUid

      const currentMindMapData = this.mindMap.getData()
      const rootTitle = stripHtmlToPlainText(currentMindMapData?.data?.text)
      const targetNodeTitle = stripHtmlToPlainText(targetNode.getData('text'))
      const branchPath = this.getNodeBreadcrumb(targetNode)

      this.stopActiveJob(true)
      const controller = new AbortController()
      this.activeAbortController = controller
      this.expandStreaming = true
      this.expandPreview = ''
      this.expandProposals = []

      const result = await streamMindMapText({
        mode: 'expand',
        prompt: this.expandInput.trim(),
        rootTitle,
        targetNodeTitle,
        branchPath,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          this.expandPreview = accumulated
        }
      })

      if (this.activeAbortController === controller) {
        this.activeAbortController = null
      }
      this.expandStreaming = false

      if (result.status === 'connection-required') {
        return
      }
      if (result.status === 'cancelled') {
        // Zero mutations on cancel or disconnect; existing node references and edits are untouched.
        return
      }
      if (result.status === 'error') {
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      this.expandPreview = result.cleanedMarkdown
      const children = parseBranchChildrenMarkdown(result.cleanedMarkdown, targetNodeTitle)
      this.expandProposals = buildProposalNodes(children, 'expand')
    },

    acceptSelectedExpandProposals() {
      const targetUid = this.expandTargetUid || this.ensureNodeUid(this.resolvedTargetNode)
      const count = acceptSelectedProposalsOntoTarget(
        this.mindMap,
        targetUid,
        this.expandProposals,
        this.resolvedTargetNode
      )
      if (count <= 0) {
        this.$message.warning(this.$t('nimi.noProposalsSelected'))
        return
      }
      this.$message.success(this.$t('nimi.nodesAcceptedSuccess', { count }))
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
      this.summarizeRootProposal = null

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
      const parsed = parseFullMindMapMarkdown(result.cleanedMarkdown)
      if (parsed) {
        this.summarizeRootProposal = buildFullMapProposal(parsed)
      }
    },

    applySummarizedMap() {
      const treeData = this.summarizeRootProposal
        ? collectSelectedFullMapTree(this.summarizeRootProposal)
        : parseFullMindMapMarkdown(this.summarizePreview)
      if (!treeData) {
        this.$message.warning(this.$t('nimi.noProposalsSelected'))
        return
      }
      this.assignFreshUids(treeData)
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

      this.artworkTargetUid = this.ensureNodeUid(this.resolvedTargetNode)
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
      const targetNode = resolveLiveTargetNode(
        this.mindMap,
        this.artworkTargetUid,
        this.resolvedTargetNode
      )
      if (!targetNode || typeof targetNode.setImage !== 'function') {
        this.$message.warning(this.$t('nimi.targetNodeMissing'))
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

    .proposalBox {
      margin-top: 12px;
      border: 1px solid rgba(128, 128, 128, 0.25);
      border-radius: 6px;
      overflow: hidden;

      .proposalHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        background: rgba(128, 128, 128, 0.08);

        .proposalHeaderActions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
        }
      }

      .proposalList {
        max-height: 240px;
        overflow-y: auto;
        padding: 4px 0;

        .proposalRow {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 5px 10px;
          border-bottom: 1px solid rgba(128, 128, 128, 0.1);
          font-size: 13px;

          &:last-of-type {
            border-bottom: none;
          }

          &.accepted {
            opacity: 0.75;
          }

          &.rejected {
            opacity: 0.5;

            .proposalText {
              text-decoration: line-through;
            }
          }

          .proposalText {
            flex: 1;
            min-width: 0;
            word-break: break-word;
            line-height: 1.4;
          }

          .proposalRowActions {
            display: flex;
            align-items: center;
            gap: 4px;
            flex-shrink: 0;
          }
        }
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

    .tabPanel .proposalBox .proposalList .proposalRow .proposalText,
    .tabPanel .proposalBox .previewCode {
      color: hsla(0, 0%, 100%, 0.9);
    }
  }
}
</style>

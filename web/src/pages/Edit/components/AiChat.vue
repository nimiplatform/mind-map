<template>
  <Sidebar ref="sidebar" :title="$t('ai.chatTitle')">
    <div class="aiChatBox" :class="{ isDark: isDark }" data-testid="nimi-ai-chat-sidebar">
      <div class="chatHeader">
        <nimi-model-pill slot-id="main"></nimi-model-pill>
        <el-button size="mini" @click="clear">
          <span class="el-icon-delete"></span>
          {{ $t('ai.clearRecords') }}
        </el-button>
      </div>
      <div class="chatResBox customScrollbar" ref="chatResBoxRef">
        <div
          class="chatItem"
          v-for="item in chatList"
          :key="item.id"
          :class="[item.type]"
        >
          <div class="chatItemInner" v-if="item.type === 'user'">
            <div class="avatar">
              <span class="icon el-icon-user"></span>
            </div>
            <div class="content">{{ item.content }}</div>
          </div>
          <div class="chatItemInner" v-else-if="item.type === 'ai'">
            <div class="avatar">
              <span class="icon iconfont iconAIshengcheng"></span>
            </div>
            <div class="content" v-html="item.content"></div>
            <div
              v-if="item.proposals && item.proposals.length > 0 && !isCreating"
              class="chatProposals"
            >
              <div
                v-for="prop in item.proposals"
                :key="prop.id"
                class="chatProposalRow"
                :class="[prop.status]"
              >
                <span class="chatProposalText">{{ prop.text }}</span>
                <el-tag v-if="prop.status === 'accepted'" size="mini" type="success">
                  {{ $t('nimi.acceptedTag') }}
                </el-tag>
                <el-tag v-else-if="prop.status === 'rejected'" size="mini" type="info">
                  {{ $t('nimi.dismissedTag') }}
                </el-tag>
                <div v-else class="chatProposalActions">
                  <el-button
                    size="mini"
                    type="primary"
                    plain
                    @click="acceptChatProposal(prop)"
                  >
                    {{ $t('nimi.acceptNodeBtn') }}
                  </el-button>
                  <el-button size="mini" type="text" @click="dismissChatProposal(prop)">
                    {{ $t('nimi.dismissNodeBtn') }}
                  </el-button>
                </div>
              </div>
            </div>
            <div v-if="item.canApply && !isCreating" class="applyRow">
              <el-button
                size="mini"
                type="primary"
                plain
                @click="applyMessageOutline(item.rawText)"
              >
                {{ $t('nimi.applyOutlineBtn') }}
              </el-button>
            </div>
          </div>
        </div>
      </div>
      <div class="chatInputBox">
        <textarea
          v-model="text"
          class="customScrollbar"
          :placeholder="$t('ai.chatInputPlaceholder')"
          @keydown="onKeydown"
        ></textarea>
        <el-button class="btn" size="mini" @click="send" :loading="isCreating">
          {{ $t('ai.send') }}
          <span class="el-icon-position"></span>
        </el-button>
        <el-button
          class="stop"
          size="mini"
          type="warning"
          @click="stop"
          v-show="isCreating"
        >
          {{ $t('ai.stopGenerating') }}
        </el-button>
      </div>
    </div>
  </Sidebar>
</template>

<script>
import Sidebar from './Sidebar.vue'
import { mapState } from 'vuex'
import { createUid } from 'simple-mind-map/src/utils'
import MarkdownIt from 'markdown-it'
import { onNimiSessionCleared } from '@/nimi/runtime'
import {
  extractMindMapOutline,
  looksLikeMarkdownOutline,
  parseBranchChildrenMarkdown,
  parseFullMindMapMarkdown,
  streamMindMapChat,
  stripHtmlToPlainText
} from '@/nimi/ai-client'
import {
  acceptProposalNodeOntoTarget,
  buildProposalNodes,
  rejectProposalNode
} from '@/nimi/proposals'

let md = null

export default {
  components: {
    Sidebar
  },
  props: {
    mindMap: {
      type: Object,
      default: null
    }
  },
  data() {
    return {
      text: '',
      chatList: [],
      isCreating: false,
      activeNodes: [],
      abortController: null,
      unsubCleared: null
    }
  },
  computed: {
    ...mapState({
      isDark: state => state.localConfig.isDark,
      activeSidebar: state => state.activeSidebar
    })
  },
  watch: {
    activeSidebar(val) {
      if (this.$refs.sidebar) {
        this.$refs.sidebar.show = val === 'ai'
      }
    }
  },
  created() {
    this.$bus.$on('node_active', this.onNodeActive)
    this.unsubCleared = onNimiSessionCleared(() => {
      this.stop()
    })
  },
  beforeDestroy() {
    this.stop()
    this.$bus.$off('node_active', this.onNodeActive)
    if (this.unsubCleared) this.unsubCleared()
  },
  methods: {
    onNodeActive(_node, activeNodeList = []) {
      this.activeNodes = [...activeNodeList]
    },
    onKeydown(e) {
      e.stopPropagation()
      if (e.keyCode === 13 && !e.shiftKey) {
        e.preventDefault()
        void this.send()
      }
    },

    async send() {
      if (this.isCreating) return
      const text = this.text.trim()
      if (!text) {
        return
      }
      this.text = ''

      const history = [
        ...this.chatList
          .filter(item => item.rawText && item.rawText.trim())
          .map(item => ({
            role: item.type === 'user' ? 'user' : 'assistant',
            text: item.rawText
          })),
        { role: 'user', text }
      ]

      const userItem = {
        id: createUid(),
        type: 'user',
        content: text,
        rawText: text,
        canApply: false
      }
      const aiItem = {
        id: createUid(),
        type: 'ai',
        content: '',
        rawText: '',
        canApply: false,
        proposals: []
      }
      this.chatList.push(userItem, aiItem)
      this.isCreating = true

      const controller = new AbortController()
      this.abortController = controller
      const currentOutline = this.mindMap?.getData
        ? extractMindMapOutline(this.mindMap.getData(), 80)
        : ''

      const result = await streamMindMapChat({
        history,
        mapOutline: currentOutline,
        language: this.$i18n.locale,
        signal: controller.signal,
        onDelta: accumulated => {
          if (!md) {
            md = new MarkdownIt()
          }
          aiItem.rawText = accumulated
          aiItem.content = md.render(accumulated)
          this.$nextTick(() => {
            if (this.$refs.chatResBoxRef) {
              this.$refs.chatResBoxRef.scrollTop = this.$refs.chatResBoxRef.scrollHeight
            }
          })
        }
      })

      if (this.abortController === controller) {
        this.abortController = null
      }
      this.isCreating = false

      if (result.status === 'connection-required') {
        // Restore user input and remove empty pending turn; Nimi Shell opened Nimi Center.
        this.chatList = this.chatList.filter(item => item.id !== userItem.id && item.id !== aiItem.id)
        this.text = text
        return
      }
      if (result.status === 'cancelled') {
        if (!aiItem.rawText) {
          this.chatList = this.chatList.filter(item => item.id !== aiItem.id)
        }
        return
      }
      if (result.status === 'error') {
        if (!aiItem.rawText) {
          this.chatList = this.chatList.filter(item => item.id !== aiItem.id)
        }
        this.$message.error(result.message || this.$t('ai.generationFailed'))
        return
      }

      if (!md) {
        md = new MarkdownIt()
      }
      aiItem.rawText = result.text
      aiItem.content = md.render(result.text)
      aiItem.canApply = looksLikeMarkdownOutline(result.text)
      if (aiItem.canApply) {
        const targetNode = this.activeNodes[0] || this.mindMap?.renderer?.root || null
        const targetTitle =
          targetNode && typeof targetNode.getData === 'function'
            ? stripHtmlToPlainText(targetNode.getData('text'))
            : 'Branch'
        aiItem.proposals = buildProposalNodes(
          parseBranchChildrenMarkdown(result.text, targetTitle),
          `chat-${aiItem.id}`
        )
      }
    },

    acceptChatProposal(proposal) {
      const targetNode = this.activeNodes[0] || this.mindMap?.renderer?.root || null
      const targetUid =
        targetNode && typeof targetNode.getData === 'function'
          ? targetNode.getData('uid') || targetNode.uid || null
          : null
      const accepted = acceptProposalNodeOntoTarget(
        this.mindMap,
        targetUid,
        proposal,
        targetNode
      )
      if (!accepted) {
        this.$message.warning(this.$t('nimi.targetNodeMissing'))
        return
      }
      this.$message.success(this.$t('nimi.nodeAcceptedSuccess', { text: proposal.text }))
    },

    dismissChatProposal(proposal) {
      rejectProposalNode(proposal)
    },

    applyMessageOutline(rawText) {
      if (!this.mindMap) return
      const treeData = parseFullMindMapMarkdown(rawText)
      if (!treeData) {
        this.$message.warning(this.$t('ai.generationFailed'))
        return
      }
      this.mindMap.updateData(treeData)
      this.mindMap?.view?.fit?.()
      this.$message.success(this.$t('nimi.appliedToCanvas'))
    },

    stop() {
      if (this.abortController) {
        this.abortController.abort()
        this.abortController = null
      }
      this.isCreating = false
    },

    clear() {
      this.stop()
      this.chatList = []
    }
  }
}
</script>

<style lang="less" scoped>
.aiChatBox {
  width: 100%;
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;

  &.isDark {
    .chatHeader {
      border-bottom-color: hsla(0, 0%, 100%, 0.1);
    }

    .chatResBox .chatItem .chatItemInner /deep/ .content {
      color: hsla(0, 0%, 100%, 0.88);
    }

    .chatInputBox {
      border-top-color: hsla(0, 0%, 100%, 0.1);

      textarea {
        background-color: #262a2e;
        color: hsla(0, 0%, 100%, 0.9);
      }
    }
  }

  .chatHeader {
    min-height: 50px;
    border-bottom: 1px solid #e8e8e8;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 12px;
  }

  .chatResBox {
    width: 100%;
    height: 100%;
    padding: 0 12px;
    margin: 12px 0;
    overflow-y: auto;
    overflow-x: hidden;

    .chatItem {
      margin-bottom: 20px;
      border: 1px solid;
      position: relative;
      border-radius: 10px;

      &:last-of-type {
        margin-bottom: 0;
      }

      &.ai {
        border-color: #409eff;

        .chatItemInner {
          .avatar {
            border-color: #409eff;
            left: -12px;
            top: -12px;

            .icon {
              color: #409eff;
            }
          }
        }
      }

      &.user {
        border-color: #f56c6c;

        .chatItemInner {
          .avatar {
            border-color: #f56c6c;
            right: -12px;
            top: -12px;

            .icon {
              color: #f56c6c;
            }
          }
        }
      }

      .chatItemInner {
        width: 100%;
        padding: 12px;

        .avatar {
          width: 30px;
          height: 30px;
          border: 1px solid;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          position: absolute;
          background-color: #fff;

          .icon {
            font-size: 18px;
            font-weight: bold;
          }
        }

        .chatProposals {
          margin-top: 10px;
          padding-top: 8px;
          border-top: 1px solid rgba(128, 128, 128, 0.2);
          display: flex;
          flex-direction: column;
          gap: 6px;

          .chatProposalRow {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            font-size: 12px;

            &.rejected .chatProposalText {
              text-decoration: line-through;
              opacity: 0.55;
            }

            .chatProposalText {
              flex: 1;
              min-width: 0;
              word-break: break-word;
            }

            .chatProposalActions {
              display: flex;
              align-items: center;
              gap: 4px;
              flex-shrink: 0;
            }
          }
        }

        .applyRow {
          margin-top: 10px;
          display: flex;
          justify-content: flex-end;
        }

        /deep/ .content {
          width: 100%;
          overflow: hidden;
          color: #3f4a54;
          font-size: 14px;
          line-height: 1.5;

          p {
            margin-bottom: 12px;

            &:last-of-type {
              margin-bottom: 0;
            }
          }

          h1,
          h2,
          h3,
          h4,
          h5,
          h6 {
            margin-top: 16px;
            margin-bottom: 10px;
          }

          code {
            padding: 0.2em 0.4em;
            margin: 0;
            font-size: 85%;
            white-space: break-spaces;
            background-color: rgba(175, 184, 193, 0.2);
            border-radius: 6px;
            font-family: ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas,
              Liberation Mono, monospace;
          }

          pre {
            padding: 12px;
            background-color: rgba(175, 184, 193, 0.2);

            code {
              background-color: transparent;
              padding: 0;
              overflow: hidden;
            }
          }
        }
      }
    }
  }

  .chatInputBox {
    flex-shrink: 0;
    width: 100%;
    height: 150px;
    border-top: 1px solid #e8e8e8;
    position: relative;

    textarea {
      width: 100%;
      height: 100%;
      outline: none;
      padding: 12px;
      border: none;
    }

    .btn {
      position: absolute;
      right: 12px;
      bottom: 12px;
    }

    .stop {
      position: absolute;
      left: 50%;
      transform: translateX(-50%);
      top: -30px;
    }
  }
}
</style>

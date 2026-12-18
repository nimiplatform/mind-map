<template>
  <el-dialog
    class="nimiLibraryDialog"
    :class="{ isDark: isDark }"
    :title="$t('nimi.libraryTitle')"
    :visible.sync="dialogVisible"
    width="640px"
    append-to-body
    @open="handleOpen"
  >
    <div class="libraryBody" data-testid="nimi-library-dialog">
      <p class="subtitle">{{ $t('nimi.librarySubtitle') }}</p>

      <!-- Active document source indicator -->
      <div class="statusBar">
        <el-tag
          size="small"
          :type="activeMapId ? 'success' : 'info'"
          data-testid="nimi-library-source-badge"
        >
          {{
            activeMapId
              ? `${$t('nimi.nimiSavedBadge')}: ${activeMapName}`
              : $t('nimi.guestDraftBadge')
          }}
        </el-tag>
        <el-tag
          v-if="activeMapId && activeMapDirty"
          size="small"
          type="warning"
          data-testid="nimi-library-dirty-badge"
        >
          {{ $t('nimi.unsavedDirtyBadge') }}
        </el-tag>
        <el-button
          v-if="activeMapId"
          size="mini"
          type="text"
          data-testid="nimi-return-guest-btn"
          @click="returnToGuestDraft"
        >
          {{ $t('nimi.returnToGuestBtn') }}
        </el-button>
      </div>

      <!-- Disconnected state -->
      <div v-if="!session.connected" class="disconnectedCard" data-testid="nimi-library-disconnected">
        <p class="disconnectedText">{{ $t('nimi.disconnectedHint') }}</p>
        <el-button
          type="primary"
          size="small"
          :loading="loading"
          data-testid="nimi-library-connect-btn"
          @click="handleConnect"
        >
          {{ $t('nimi.connectNimiPc') }}
        </el-button>
      </div>

      <!-- Connected state -->
      <template v-else>
        <!-- Strict guest-draft isolation prompt (explicit one-time choice) -->
        <div
          v-if="showGuestImportPrompt"
          class="guestImportBanner"
          data-testid="nimi-guest-import-banner"
        >
          <div class="bannerText">
            <strong>{{ $t('nimi.guestImportTitle') }}</strong>
            <p>{{ $t('nimi.guestImportDesc') }}</p>
          </div>
          <div class="bannerActions">
            <el-button
              type="primary"
              size="mini"
              :loading="saving"
              data-testid="nimi-import-guest-btn"
              @click="handleImportGuestDraft"
            >
              {{ $t('nimi.importGuestBtn') }}
            </el-button>
            <el-button
              size="mini"
              data-testid="nimi-keep-local-btn"
              @click="handleDismissGuestPrompt"
            >
              {{ $t('nimi.keepLocalBtn') }}
            </el-button>
          </div>
        </div>

        <!-- Save current mind map -->
        <div class="saveRow">
          <el-input
            v-model="mapName"
            size="small"
            :placeholder="$t('nimi.mapNamePlaceholder')"
            data-testid="nimi-library-name-input"
            @keydown.native.stop
          ></el-input>
          <el-button
            type="primary"
            size="small"
            :loading="saving"
            data-testid="nimi-library-save-btn"
            @click="handleSave(false)"
          >
            {{ $t('nimi.saveCurrentBtn') }}
          </el-button>
          <el-button
            v-if="activeMapId"
            size="small"
            :loading="saving"
            data-testid="nimi-library-save-as-btn"
            @click="handleSave(true)"
          >
            {{ $t('nimi.saveAsNewBtn') }}
          </el-button>
          <el-button
            size="small"
            icon="el-icon-refresh"
            :loading="loading"
            :title="$t('nimi.refreshBtn')"
            @click="refreshList"
          ></el-button>
        </div>

        <!-- Saved maps list -->
        <div class="mapsList customScrollbar" v-loading="loading">
          <div v-if="!loading && entries.length === 0" class="emptyState">
            {{ $t('nimi.emptyLibrary') }}
          </div>
          <div
            v-for="entry in entries"
            :key="entry.id"
            class="mapItem"
            :class="{ active: entry.id === activeMapId }"
            :data-testid="`nimi-library-item-${entry.id}`"
          >
            <div class="mapInfo">
              <div class="mapTitle">{{ entry.name }}</div>
              <div class="mapMeta">
                <span>{{ $t('nimi.nodeCountLabel', { count: entry.nodeCount }) }}</span>
                <span>·</span>
                <span>{{ formatSize(entry.sizeBytes) }}</span>
                <span>·</span>
                <span class="storageTag">{{
                  entry.storageKind === 'assets' ? 'Assets (SHA-256)' : 'JSON'
                }}</span>
                <span>·</span>
                <span>{{ formatDate(entry.savedAt) }}</span>
              </div>
            </div>
            <div class="mapActions">
              <el-button
                size="mini"
                type="primary"
                plain
                :loading="loadingEntryId === entry.id"
                @click="handleLoad(entry)"
              >
                {{ $t('nimi.loadBtn') }}
              </el-button>
              <el-button
                size="mini"
                type="danger"
                plain
                :loading="deletingEntryId === entry.id"
                @click="handleDelete(entry)"
              >
                {{ $t('nimi.deleteBtn') }}
              </el-button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div slot="footer" class="dialog-footer">
      <el-button @click="dialogVisible = false">{{ $t('ai.close') }}</el-button>
    </div>
  </el-dialog>
</template>

<script>
import { mapState } from 'vuex'
import { getGuestData, getGuestRawData } from '@/api'
import { getNimiSessionState, subscribeNimiSession } from '@/nimi/runtime'
import {
  connectAndListSavedMaps,
  deleteMapFromNimiPc,
  dismissGuestMapPrompt,
  getActiveLibraryMapId,
  getActiveLibraryMapName,
  getCachedSavedMaps,
  hasNonEmptyGuestDraft,
  inferMapTitle,
  isActiveLibraryMapDirty,
  isGuestMapPromptDismissed,
  listSavedMapsPassive,
  loadMapFromNimiPc,
  saveMapToNimiPc,
  setActiveLibraryMap,
  subscribeMapLibraryCache
} from '@/nimi/map-storage'

export default {
  props: {
    mindMap: {
      type: Object,
      default: null
    }
  },
  data() {
    return {
      dialogVisible: false,
      session: getNimiSessionState(),
      entries: [...getCachedSavedMaps()],
      activeMapId: getActiveLibraryMapId(),
      activeMapName: getActiveLibraryMapName(),
      activeMapDirty: isActiveLibraryMapDirty(),
      mapName: '',
      loading: false,
      saving: false,
      loadingEntryId: '',
      deletingEntryId: '',
      hasGuestDraft: false,
      guestPromptDismissed: false,
      unsubSession: null,
      unsubCache: null
    }
  },
  computed: {
    ...mapState({
      isDark: state => state.localConfig.isDark
    }),
    showGuestImportPrompt() {
      return (
        this.session.connected &&
        this.activeMapId === null &&
        this.hasGuestDraft &&
        !this.guestPromptDismissed
      )
    }
  },
  created() {
    this.$bus.$on('show_nimi_library', this.openDialog)
    this.unsubSession = subscribeNimiSession(next => {
      const wasConnected = this.session.connected
      this.session = next
      this.syncCacheState()
      if (this.dialogVisible && next.connected && !wasConnected) {
        void this.refreshList()
      }
    })
    this.unsubCache = subscribeMapLibraryCache(() => {
      this.syncCacheState()
    })
  },
  beforeDestroy() {
    this.$bus.$off('show_nimi_library', this.openDialog)
    if (this.unsubSession) this.unsubSession()
    if (this.unsubCache) this.unsubCache()
  },
  methods: {
    openDialog() {
      this.dialogVisible = true
    },

    syncCacheState() {
      this.entries = [...getCachedSavedMaps()]
      this.activeMapId = getActiveLibraryMapId()
      this.activeMapName = getActiveLibraryMapName()
      this.activeMapDirty = isActiveLibraryMapDirty()
      this.guestPromptDismissed = isGuestMapPromptDismissed(this.session.viewKey)
      this.hasGuestDraft = hasNonEmptyGuestDraft(getGuestRawData())
    },

    async handleOpen() {
      this.syncCacheState()
      const currentFullData = this.getCurrentSnapshot()
      this.mapName = this.activeMapName || inferMapTitle(currentFullData)
      if (this.session.connected) {
        await this.refreshList()
      }
    },

    getCurrentSnapshot() {
      if (this.mindMap && typeof this.mindMap.getData === 'function') {
        return this.mindMap.getData(true)
      }
      return getGuestData()
    },

    async handleConnect() {
      this.loading = true
      try {
        const res = await connectAndListSavedMaps()
        if (res.status === 'connected') {
          this.entries = res.entries
          this.syncCacheState()
        }
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.loading = false
      }
    },

    async refreshList() {
      this.loading = true
      try {
        const res = await listSavedMapsPassive()
        this.entries = res.entries
        this.syncCacheState()
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.loading = false
      }
    },

    async handleImportGuestDraft() {
      const guestSnapshot = getGuestData()
      const name = this.mapName.trim() || inferMapTitle(guestSnapshot)
      this.saving = true
      try {
        const res = await saveMapToNimiPc({ name, snapshot: guestSnapshot })
        if (res.status === 'saved') {
          this.entries = res.entries
          this.mapName = res.entry.name
          this.syncCacheState()
          this.$message.success(this.$t('nimi.saveSuccess'))
        }
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.saving = false
      }
    },

    handleDismissGuestPrompt() {
      dismissGuestMapPrompt(this.session.viewKey)
      this.syncCacheState()
    },

    async handleSave(saveAsNew = false) {
      const snapshot = this.getCurrentSnapshot()
      const targetId = !saveAsNew && this.activeMapId ? this.activeMapId : undefined
      const name = this.mapName.trim() || inferMapTitle(snapshot)
      this.saving = true
      try {
        const res = await saveMapToNimiPc({
          id: targetId,
          name,
          snapshot
        })
        if (res.status === 'saved') {
          this.entries = res.entries
          this.mapName = res.entry.name
          this.syncCacheState()
          this.$message.success(this.$t('nimi.saveSuccess'))
        }
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.saving = false
      }
    },

    async handleLoad(entry) {
      this.loadingEntryId = entry.id
      try {
        const res = await loadMapFromNimiPc(entry.id)
        if (res.status === 'loaded') {
          this.$store.commit('setIsHandleLocalFile', false)
          this.$bus.$emit('load_nimi_map_data', res.snapshot)
          this.mapName = res.entry.name
          this.syncCacheState()
          this.$message.success(this.$t('nimi.loadSuccess', { name: res.entry.name }))
          this.dialogVisible = false
        } else if (res.status === 'not-found') {
          await this.refreshList()
        }
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.loadingEntryId = ''
      }
    },

    async handleDelete(entry) {
      try {
        await this.$confirm(
          this.$t('nimi.deleteConfirm', { name: entry.name }),
          this.$t('edit.tip'),
          {
            confirmButtonText: this.$t('edit.yes'),
            cancelButtonText: this.$t('edit.no'),
            type: 'warning'
          }
        )
      } catch {
        return
      }

      this.deletingEntryId = entry.id
      try {
        const wasActive = this.activeMapId === entry.id
        const res = await deleteMapFromNimiPc(entry.id)
        if (res.status === 'deleted') {
          this.entries = res.entries
          this.syncCacheState()
          if (wasActive) {
            this.$bus.$emit('load_nimi_map_data', getGuestData())
          }
          this.$message.success(this.$t('nimi.deleteSuccess'))
        }
      } catch (error) {
        this.$message.error(error?.message || String(error))
      } finally {
        this.deletingEntryId = ''
      }
    },

    returnToGuestDraft() {
      setActiveLibraryMap(null)
      this.$store.commit('setIsHandleLocalFile', false)
      this.$bus.$emit('load_nimi_map_data', getGuestData())
      this.syncCacheState()
      this.$message.info(this.$t('nimi.returnedGuestTip'))
      this.dialogVisible = false
    },

    formatSize(bytes) {
      if (!bytes || bytes < 1024) {
        return `${bytes || 0} B`
      }
      return `${(bytes / 1024).toFixed(1)} KiB`
    },

    formatDate(iso) {
      if (!iso) return ''
      try {
        return new Date(iso).toLocaleString()
      } catch {
        return iso
      }
    }
  }
}
</script>

<style lang="less" scoped>
.nimiLibraryDialog {
  /deep/ .el-dialog__body {
    padding: 14px 20px;
  }

  .libraryBody {
    .subtitle {
      font-size: 13px;
      color: #606266;
      margin-bottom: 12px;
      line-height: 1.5;
    }

    .statusBar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 14px;
    }

    .disconnectedCard {
      padding: 20px;
      border-radius: 8px;
      border: 1px dashed rgba(64, 158, 255, 0.45);
      background: rgba(64, 158, 255, 0.05);
      text-align: center;

      .disconnectedText {
        font-size: 13px;
        line-height: 1.6;
        margin-bottom: 14px;
      }
    }

    .guestImportBanner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 14px;
      margin-bottom: 14px;
      border-radius: 8px;
      border: 1px solid rgba(230, 162, 60, 0.45);
      background: rgba(230, 162, 60, 0.08);

      .bannerText {
        font-size: 12px;
        line-height: 1.5;

        p {
          margin-top: 4px;
          color: #606266;
        }
      }

      .bannerActions {
        display: flex;
        flex-direction: column;
        gap: 6px;
        flex-shrink: 0;
      }
    }

    .saveRow {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 14px;
    }

    .mapsList {
      max-height: 300px;
      overflow-y: auto;
      border: 1px solid rgba(128, 128, 128, 0.2);
      border-radius: 8px;
      padding: 6px;

      .emptyState {
        padding: 28px 16px;
        text-align: center;
        color: #909399;
        font-size: 13px;
      }

      .mapItem {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border-radius: 6px;
        border-bottom: 1px solid rgba(128, 128, 128, 0.12);

        &:last-of-type {
          border-bottom: none;
        }

        &.active {
          background: rgba(64, 158, 255, 0.08);
        }

        .mapInfo {
          min-width: 0;
          flex: 1;

          .mapTitle {
            font-size: 14px;
            font-weight: 600;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            margin-bottom: 4px;
          }

          .mapMeta {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            font-size: 12px;
            color: #909399;

            .storageTag {
              color: #409eff;
              font-weight: 500;
            }
          }
        }

        .mapActions {
          display: flex;
          gap: 6px;
          flex-shrink: 0;
        }
      }
    }
  }

  &.isDark {
    .libraryBody {
      .subtitle,
      .guestImportBanner .bannerText p {
        color: hsla(0, 0%, 100%, 0.72);
      }

      .mapTitle {
        color: hsla(0, 0%, 100%, 0.92);
      }
    }
  }
}
</style>

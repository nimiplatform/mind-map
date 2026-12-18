<template>
  <el-dialog
    class="aiConfigDialog"
    :class="{ isDark: isDark }"
    :title="$t('nimi.aiConfigTitle')"
    :visible.sync="aiConfigDialogVisible"
    width="520px"
    append-to-body
  >
    <div class="aiConfigBox">
      <p class="desc">{{ $t('nimi.aiConfigManagedTip') }}</p>
      <div class="slotRow">
        <span class="slotLabel">{{ $t('nimi.tabCreate') }} (<code>main</code>)</span>
        <nimi-model-pill slot-id="main"></nimi-model-pill>
      </div>
      <div class="slotRow">
        <span class="slotLabel">{{ $t('nimi.tabArtwork') }} (<code>illustration</code>)</span>
        <nimi-model-pill slot-id="illustration"></nimi-model-pill>
      </div>
    </div>
    <div slot="footer" class="dialog-footer">
      <el-button type="primary" @click="close">{{ $t('ai.close') }}</el-button>
    </div>
  </el-dialog>
</template>

<script>
import { mapState } from 'vuex'

export default {
  model: {
    prop: 'visible',
    event: 'change'
  },
  props: {
    visible: {
      type: Boolean,
      default: false
    }
  },
  data() {
    return {
      aiConfigDialogVisible: false
    }
  },
  computed: {
    ...mapState({
      isDark: state => state.localConfig.isDark
    })
  },
  watch: {
    visible(val) {
      this.aiConfigDialogVisible = val
    },
    aiConfigDialogVisible(val, oldVal) {
      if (!val && oldVal) {
        this.close()
      }
    }
  },
  methods: {
    close() {
      this.$emit('change', false)
    }
  }
}
</script>

<style lang="less" scoped>
.aiConfigDialog {
  /deep/ .el-dialog__body {
    padding: 16px 20px;
  }

  .aiConfigBox {
    .desc {
      margin-bottom: 16px;
      padding-left: 12px;
      border-left: 4px solid #409eff;
      line-height: 1.5;
    }

    .slotRow {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid rgba(128, 128, 128, 0.2);
      margin-bottom: 10px;
      gap: 12px;

      .slotLabel {
        font-size: 13px;
        font-weight: 500;
      }
    }
  }
}
</style>

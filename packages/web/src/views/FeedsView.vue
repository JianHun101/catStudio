<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FeedDigest } from '@cat-study/shared'
import { api } from '@/composables/useApi'
import { fmtUtcShort } from '@/utils/time'

/**
 * 前沿（FD-1）：每日一次的前沿汇总。
 *
 * 三条不可退化的产品约束（店长派活单）：
 * 1. **每条都带原始链接**——标题是新标签页打开的 `<a>`，`rel="noopener noreferrer"`；
 * 2. **摘要只来自源数据**，本页不调 LLM、不生成、不翻译；
 * 3. **源失败可见**——顶部横幅列出失败源与原因，其余源照常展示；全失败时仍渲染横幅 + 空态。
 *
 * 三态 + 一态：加载 / 空（`status:'missing'`，今日还没生成）/ 正常列表 / 请求失败（可重试）。
 * `missing` 是 200 的合法响应，**不是错误**——文案不能写成「加载失败」。
 */

const digest = ref<FeedDigest | null>(null)
const loading = ref(true)
const error = ref('')

/** 失败源（顶部横幅）；`ok:false` 且 error 有值。 */
const failedSources = computed(() => (digest.value?.sources ?? []).filter((s) => !s.ok))

/** 成功源数——给页脚的状态行用；全失败时这里会是 0，横幅仍在。 */
const okSourceCount = computed(() => (digest.value?.sources ?? []).filter((s) => s.ok).length)

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    digest.value = await api.getFeedDigest()
  } catch (err: unknown) {
    // 请求失败与 missing 是两件事：这里只接非 2xx / 网络错误。
    error.value = err instanceof Error && err.message ? err.message : '请求失败'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="feeds-view" aria-label="前沿">
    <header class="feeds-header">
      <div class="feeds-title">
        <span class="feeds-icon" aria-hidden="true">📰</span>
        <div>
          <h2>前沿</h2>
          <p class="feeds-sub">每日汇总 · 标题与摘要取自订阅源原文 · 每条可点回原链接核对</p>
        </div>
      </div>
      <div v-if="digest?.status === 'ready'" class="feeds-meta">
        <span>{{ digest.date }}</span>
        <span v-if="digest.generatedAt">生成于 {{ fmtUtcShort(digest.generatedAt) }}</span>
      </div>
    </header>

    <div class="feeds-body">
      <div v-if="loading" class="feeds-state" role="status">
        <span class="feeds-spinner" aria-hidden="true"></span>
        正在加载今日汇总…
      </div>

      <div v-else-if="error" class="feeds-state feeds-state-error" role="alert">
        <p>加载失败：{{ error }}</p>
        <button type="button" class="feeds-retry" @click="load()">重试</button>
      </div>

      <template v-else-if="digest">
        <!-- 源失败横幅：必须在列表之前，且列出「哪个源 + 为什么」——静默吞掉失败源
             会让「今天没新闻」与「今天没抓到」看起来一样。 -->
        <div v-if="failedSources.length > 0" class="feeds-banner" role="alert">
          <div class="feeds-banner-title">
            ⚠️ {{ failedSources.length }} 个源抓取失败（其余源不受影响）
          </div>
          <ul class="feeds-banner-list">
            <li v-for="source in failedSources" :key="source.id">
              <strong>{{ source.name }}</strong>
              <span>{{ source.error || '未知错误' }}</span>
            </li>
          </ul>
        </div>

        <div v-if="digest.status === 'missing'" class="feeds-state">
          <p>今日汇总还没生成（{{ digest.date }}）。</p>
          <p class="feeds-hint">server 启动后 10 秒内会自动跑第一次；也可稍后刷新本页。</p>
        </div>

        <div v-else-if="digest.items.length === 0" class="feeds-state">
          <p>今日汇总已生成，但没有任何新条目。</p>
          <p class="feeds-hint">已收录过的条目不会重复出现；源失败时请先看顶部横幅。</p>
        </div>

        <ul v-else class="feeds-list">
          <li v-for="item in digest.items" :key="item.id" class="feed-item">
            <a
              class="feed-item-title"
              :href="item.url"
              target="_blank"
              rel="noopener noreferrer"
              :title="`在新标签页打开原文：${item.url}`"
            >
              {{ item.title }}
            </a>
            <div class="feed-item-meta">
              <span class="feed-item-source">{{ item.sourceName }}</span>
              <time :datetime="item.publishedAt">{{ fmtUtcShort(item.publishedAt) }}</time>
            </div>
            <p v-if="item.summary" class="feed-item-summary">{{ item.summary }}</p>
          </li>
        </ul>

        <footer v-if="digest.status === 'ready'" class="feeds-footer">
          本期 {{ digest.items.length }} 条 · {{ okSourceCount }}/{{
            digest.sources.length
          }}
          个源成功
        </footer>
      </template>
    </div>
  </section>
</template>

<style scoped>
/* 全屏视图（与 EvaluationView 同款：内容区弹性块，轨道在 App 根级常驻） */
.feeds-view {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-deep);
}

.feeds-header {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 24px;
  border-bottom: 1px solid var(--border-subtle);
}

.feeds-title {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.feeds-icon {
  font-size: 18px;
  line-height: 1.4;
}

.feeds-title h2 {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.3px;
  margin: 0;
}

.feeds-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.feeds-meta {
  flex-shrink: 0;
  display: flex;
  gap: 12px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.feeds-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  box-sizing: border-box;
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 20px 28px 32px;
}

/* ─── 状态块 ───────────────────────────── */

.feeds-state {
  padding: 40px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.7;
}

.feeds-state p {
  margin: 0;
}

.feeds-state-error {
  color: #e0556a;
}

.feeds-hint {
  margin-top: 6px !important;
  font-size: 12px;
  color: var(--text-muted);
}

.feeds-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  margin-right: 8px;
  border: 2px solid var(--border-default);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: feeds-spin 0.8s linear infinite;
  vertical-align: -2px;
}

@keyframes feeds-spin {
  to {
    transform: rotate(360deg);
  }
}

.feeds-retry {
  margin-top: 12px;
  padding: 5px 14px;
  border: 1px solid var(--accent-text);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}

.feeds-retry:hover {
  background: var(--accent);
  color: var(--text-on-accent);
}

/* ─── 源失败横幅 ───────────────────────── */

.feeds-banner {
  margin-bottom: 18px;
  padding: 12px 14px;
  border: 1px solid rgba(224, 85, 106, 0.35);
  border-radius: var(--radius-md);
  background: rgba(224, 85, 106, 0.08);
}

.feeds-banner-title {
  font-size: 13px;
  font-weight: 600;
  color: #e0556a;
}

.feeds-banner-list {
  margin: 8px 0 0;
  padding-left: 18px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
}

.feeds-banner-list strong {
  font-weight: 600;
  margin-right: 6px;
  color: var(--text-primary);
}

/* ─── 条目列表 ─────────────────────────── */

.feeds-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.feed-item {
  padding: 12px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
}

.feed-item-title {
  display: block;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text-primary);
  text-decoration: none;
}

.feed-item-title:hover {
  color: var(--accent-text);
  text-decoration: underline;
}

.feed-item-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.feed-item-source {
  /* 来源是一枚轻量标签，不与标题抢层级 */
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.feed-item-summary {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.feeds-footer {
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
}
</style>

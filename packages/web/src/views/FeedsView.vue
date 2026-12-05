<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { FeedDigest, FeedDigestDate, FeedItem } from '@cat-study/shared'
import { api } from '@/composables/useApi'
import { fmtUtcShort } from '@/utils/time'

/**
 * 前沿（FD-1 / FD-2）：每日一次的前沿汇总。
 *
 * 五条不可退化的产品约束（spec「目标」）：
 * 1. **点标题直接打开原文**——标题就是链接，页面不出现「原文」字样、不加箭头；
 * 2. **摘要是搬运内容的译写**——输入只有标题与源描述；失败/材料不足都如实标注；
 * 3. **排序不交给模型**——有 HN 记录的前置（按 points），其余按来源分组；前端不重排；
 * 4. **源失败与被跳过条目都不静默**——失败横幅 + 每源状态行；`skippedCount` 单列；
 * 5. **技术细节不上正文**——模型名 / 热度来源只进 `title` 悬浮提示。
 *
 * 状态：加载 / 请求失败（可重试）/ `missing`（今日还没生成）/ `ready`（含空态与全源失败）。
 * `missing` 是 200 的合法响应，**不是错误**——文案不能写成「加载失败」。
 */

const digest = ref<FeedDigest | null>(null)
const dates = ref<FeedDigestDate[]>([])
/** server 下发的「今天」；浏览器时区与 server 不一致时以它为准（P3-4） */
const serverToday = ref('')
const selectedDate = ref('')
const loading = ref(true)
const error = ref('')
const notice = ref('')
const retrying = ref(false)
const refreshing = ref(false)

let alive = true
let noticeTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

const failedSources = computed(() => (digest.value?.sources ?? []).filter((s) => !s.ok))
const directCount = computed(
  () => (digest.value?.sources ?? []).filter((s) => s.via === 'direct').length
)
const mirrorCount = computed(
  () => (digest.value?.sources ?? []).filter((s) => s.via === 'mirror').length
)
const disabledCount = computed(() => digest.value?.disabledCount ?? 0)

/** 无摘要条目按四态拆开：`empty` 不能算进「失败」（A3 明确要求） */
const noSummaryStats = computed(() => {
  const items = digest.value?.items ?? []
  const failed = items.filter((i) => i.summaryStatus === 'failed').length
  const empty = items.filter((i) => i.summaryStatus === 'empty').length
  const pending = items.filter((i) => i.summaryStatus === 'pending').length
  const ready = items.filter((i) => i.summaryStatus === 'ready').length
  return { total: items.length, ready, failed, empty, pending, missing: failed + empty + pending }
})

/** 热度轨：接口已排好序，这里只切分，不再排序（排序规则只有服务端一处实现） */
const heatItems = computed<FeedItem[]>(() => (digest.value?.items ?? []).filter((i) => i.heat))

/** 其余条目按来源分组；顺序沿用接口数组顺序（= sources.json 配置顺序） */
const sourceGroups = computed(() => {
  const map = new Map<string, { id: string; name: string; items: FeedItem[] }>()
  for (const item of digest.value?.items ?? []) {
    if (item.heat) continue
    const group = map.get(item.sourceId) ?? { id: item.sourceId, name: item.sourceName, items: [] }
    group.items.push(item)
    map.set(item.sourceId, group)
  }
  return [...map.values()]
})

const allSourcesFailed = computed(
  () =>
    digest.value?.status === 'ready' &&
    digest.value.items.length === 0 &&
    digest.value.sources.length > 0 &&
    digest.value.sources.every((s) => !s.ok)
)

const selectedLabel = computed(() => digest.value?.date ?? '')
/**
 * 只有「今天」允许重抓；历史日期是只读快照（服务端同样拒绝，见 P2-2）。
 * 「今天」取 server 下发的日期，不取浏览器本地日期——远端浏览器时区不同时，
 * 用本地日期会看不到或误开「重新拉取」。
 */
const isToday = computed(
  () => selectedDate.value === '' || selectedDate.value === (serverToday.value || localToday())
)
const canPrev = computed(() => {
  const index = dates.value.findIndex((d) => d.date === selectedLabel.value)
  return index >= 0 && index < dates.value.length - 1
})
const canNext = computed(() => {
  const index = dates.value.findIndex((d) => d.date === selectedLabel.value)
  return index > 0
})

/** 本地日历日（`YYYY-MM-DD`）；服务端 `localDateString` 同一口径 */
function localToday(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function flash(message: string): void {
  notice.value = message
  if (noticeTimer !== null) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    notice.value = ''
    noticeTimer = null
  }, 6000)
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function load(silent = false): Promise<void> {
  if (!silent) loading.value = true
  error.value = ''
  try {
    const data = await api.getFeedDigest(selectedDate.value || undefined)
    if (!alive) return
    digest.value = data
  } catch (err: unknown) {
    if (!alive) return
    // 请求失败与 missing 是两件事：这里只接非 2xx / 网络错误。
    error.value = err instanceof Error && err.message ? err.message : '请求失败'
  } finally {
    if (alive && !silent) loading.value = false
  }
}

async function loadDates(): Promise<void> {
  try {
    const data = await api.getFeedDigests(60)
    if (alive) {
      dates.value = data.dates
      serverToday.value = data.today
    }
  } catch {
    // 日期列表拿不到不影响看今天；不把整页打成错误态。
    // 拿不到时 `isToday` 回退到浏览器本地日期（与旧行为一致）。
    if (alive) {
      dates.value = []
      serverToday.value = ''
    }
  }
}

function onSelect(event: Event): void {
  selectedDate.value = (event.target as HTMLSelectElement).value
  void load()
}

function goToday(): void {
  selectedDate.value = ''
  void load()
}

function step(direction: -1 | 1): void {
  const index = dates.value.findIndex((d) => d.date === selectedLabel.value)
  if (index < 0) return
  const next = dates.value[index + direction * -1]
  if (!next) return
  selectedDate.value = next.date
  void load()
}

/**
 * 轮询直到 `generatedAt` 变化（手动重拉是 202 + 后台跑，没有推送通道）。
 * 单源重试同样更新 `generatedAt`（服务端 `updateFeedDigestSources`），因此成功/失败
 * 都能结束轮询（P2-1）。
 *
 * 窗口 60 × 2s = 120s：单源重试最坏是「抓取 20s（arXiv 源配置）+ 最多 20 条 HN 查询
 * （并发 2、单条 3s ≈ 30s）」，24s 的旧窗口会在操作仍在跑时就报「仍未完成」（P3-3）。
 */
function pollForNewDigest(previousGeneratedAt: string | null, sourceId?: string): void {
  stopPolling()
  let tries = 0
  pollTimer = setInterval(() => {
    tries += 1
    void load(true).then(() => {
      if (!alive) return
      const current = digest.value?.status === 'ready' ? digest.value.generatedAt : null
      if (current !== null && current !== previousGeneratedAt) {
        stopPolling()
        refreshing.value = false
        if (sourceId) {
          const source = digest.value?.sources.find((s) => s.id === sourceId)
          flash(
            source && !source.ok
              ? `${source.name} 重试仍失败：${source.error || '未知错误'}`
              : `${source?.name ?? '该源'} 重试完成`
          )
        } else {
          flash(`今日汇总已生成 · ${digest.value?.items.length ?? 0} 条`)
        }
      } else if (tries >= 60) {
        stopPolling()
        refreshing.value = false
        flash('重拉仍在后台进行（已超过 2 分钟），可稍后刷新页面查看')
      }
    })
  }, 2000)
}

async function refresh(sourceId?: string): Promise<void> {
  if (refreshing.value) return
  if (!isToday.value) {
    flash('历史日期只读：可补摘要，不能重新抓取')
    return
  }
  refreshing.value = true
  const previous = digest.value?.status === 'ready' ? digest.value.generatedAt : null
  try {
    await api.refreshFeedDigest({ sourceId, date: selectedDate.value || undefined })
    flash(sourceId ? '已提交该源重试，正在后台抓取…' : '已提交重新拉取，正在后台抓取…')
    pollForNewDigest(previous, sourceId)
  } catch (err: unknown) {
    refreshing.value = false
    flash(err instanceof Error && err.message ? err.message : '重拉失败')
  }
}

async function retrySummaries(): Promise<void> {
  const date = digest.value?.date
  if (!date || retrying.value) return
  retrying.value = true
  try {
    const result = await api.retryFeedSummaries(date)
    // queued:0 有两种含义：无待补条目，或已在队列/在跑——不能写成「没有需要补的摘要」
    flash(result.queued > 0 ? `已入队 ${result.queued} 条摘要` : '摘要已在队列中，或没有待补条目')
    setTimeout(() => {
      if (alive) void load(true).then(() => void loadDates())
    }, 3000)
  } catch (err: unknown) {
    flash(err instanceof Error && err.message ? err.message : '补摘要失败')
  } finally {
    retrying.value = false
  }
}

function sourceStatusText(source: FeedDigest['sources'][number]): string {
  if (!source.ok) return source.error || '未知错误'
  const day = isToday.value ? '今日' : '该日'
  if (source.stale) return `最近更新早于 60 天 · ${day}无新增`
  if (source.itemCount === 0) return `${day}无新增`
  return `${source.itemCount} 条`
}

onMounted(() => {
  void Promise.all([load(), loadDates()])
})

onBeforeUnmount(() => {
  alive = false
  stopPolling()
  if (noticeTimer !== null) clearTimeout(noticeTimer)
})
</script>

<template>
  <section class="feeds-view" aria-label="前沿">
    <header class="feeds-header">
      <div class="feeds-title">
        <span class="feeds-icon" aria-hidden="true">📰</span>
        <div>
          <h2>前沿</h2>
          <p
            class="feeds-sub"
            title="摘要由本地 qwen3.8:27b 依据源描述生成；热度来自 Hacker News Algolia，只有 points 参与排序"
          >
            每日汇总 · 标题即原链接 · 热度前置，其余按来源
          </p>
        </div>
      </div>
      <div class="feeds-meta">
        <div class="feeds-date-nav">
          <button
            type="button"
            class="feeds-nav-btn"
            :disabled="!canPrev"
            aria-label="上一个有汇总的日期"
            @click="step(-1)"
          >
            ‹
          </button>
          <select class="feeds-date-select" :value="selectedDate" @change="onSelect">
            <option value="">今天</option>
            <option v-for="d in dates" :key="d.date" :value="d.date">
              {{ d.date }}（{{ d.itemCount }} 条）
            </option>
          </select>
          <button
            type="button"
            class="feeds-nav-btn"
            :disabled="!canNext"
            aria-label="下一个有汇总的日期"
            @click="step(1)"
          >
            ›
          </button>
          <button type="button" class="feeds-today-btn" @click="goToday">今天</button>
        </div>
        <span v-if="digest?.generatedAt" class="feeds-generated">
          最近更新 {{ fmtUtcShort(digest.generatedAt) }}
        </span>
      </div>
    </header>

    <div class="feeds-body">
      <div v-if="loading" class="feeds-state" role="status">
        <span class="feeds-spinner" aria-hidden="true"></span>
        正在加载汇总…
      </div>

      <div v-else-if="error" class="feeds-state feeds-state-error" role="alert">
        <p>加载失败：{{ error }}</p>
        <button type="button" class="feeds-retry" @click="load()">重试</button>
      </div>

      <template v-else-if="digest">
        <!-- 状态条：通道汇总 / 已禁用 / 摘要四态 / 代理提示（页面常驻，不弹窗） -->
        <div class="feeds-statusbar" aria-live="polite">
          <span v-if="digest.status === 'ready'" class="feeds-status-item">
            直连 {{ directCount }} · 镜像 {{ mirrorCount }} · 失败 {{ failedSources.length }}
          </span>
          <span v-if="disabledCount > 0" class="feeds-status-item">已禁用 {{ disabledCount }}</span>
          <span v-if="noSummaryStats.missing > 0" class="feeds-status-item">
            {{ noSummaryStats.missing }} 条无摘要（{{ noSummaryStats.failed }} 失败 ·
            {{ noSummaryStats.empty }} 源未提供<template v-if="noSummaryStats.pending > 0">
              · {{ noSummaryStats.pending }} 生成中</template
            >）
          </span>
          <span v-if="failedSources.length > 0" class="feeds-status-item feeds-status-warn">
            {{ failedSources.length }} 个源未能直连，可能需要代理
          </span>
          <span v-if="!isToday" class="feeds-status-item">历史日期只读 · 可补摘要</span>
          <span class="feeds-status-actions">
            <button
              v-if="isToday"
              type="button"
              class="feeds-action"
              :disabled="refreshing"
              title="重跑今日抓取与装配（不重写已生成摘要）"
              @click="refresh()"
            >
              {{ refreshing ? '抓取中…' : '重新拉取' }}
            </button>
            <button
              v-if="noSummaryStats.failed + noSummaryStats.pending > 0"
              type="button"
              class="feeds-action"
              :disabled="retrying"
              title="只补 pending / failed 摘要，不重抓源、不重写 ready"
              @click="retrySummaries()"
            >
              补摘要 {{ noSummaryStats.failed + noSummaryStats.pending }} 条
            </button>
          </span>
        </div>

        <div v-if="notice" class="feeds-notice" role="status">{{ notice }}</div>

        <!-- 源失败横幅：写在列表之前，列出「哪个源 + 为什么」——静默吞掉失败源
             会让「今天没新闻」与「今天没抓到」看起来一样。 -->
        <div v-if="failedSources.length > 0" class="feeds-banner" role="alert">
          <div class="feeds-banner-title">
            ⚠️ {{ failedSources.length }} 个源抓取失败（其余源不受影响）
          </div>
          <ul class="feeds-banner-list">
            <li v-for="source in failedSources" :key="source.id">
              <strong>{{ source.name }}</strong>
              <span>{{ source.error || '未知错误' }}</span>
              <button
                v-if="isToday"
                type="button"
                class="feeds-inline-retry"
                :disabled="refreshing"
                title="重新抓取该源并合并回今日快照"
                @click="refresh(source.id)"
              >
                重试此源
              </button>
            </li>
          </ul>
        </div>

        <!-- 每源一行状态：跳过条数 / stale 两档文案都必须在页面上有出口 -->
        <ul v-if="digest.status === 'ready'" class="feeds-sources">
          <li
            v-for="source in digest.sources"
            :key="source.id"
            class="feeds-source"
            :class="{ 'feeds-source-failed': !source.ok }"
          >
            <span class="feeds-source-name">{{ source.name }}</span>
            <span class="feeds-source-via">{{
              source.via === 'mirror' ? '镜像' : source.via === 'direct' ? '直连' : '失败'
            }}</span>
            <span class="feeds-source-count">{{ sourceStatusText(source) }}</span>
            <span v-if="source.ok && source.skippedCount > 0" class="feeds-source-skipped">
              {{ source.skippedCount }} 条缺发布时间已跳过
            </span>
          </li>
        </ul>

        <div v-if="digest.status === 'missing'" class="feeds-state">
          <p>{{ isToday ? '今日' : '该日' }}汇总还没生成（{{ digest.date }}）。</p>
          <p v-if="isToday" class="feeds-hint">
            server 启动流程完成后 60
            秒会在后台检查并生成，之后每小时检查一次；也可以点上方「重新拉取」。
          </p>
        </div>

        <div v-else-if="allSourcesFailed" class="feeds-state feeds-state-error">
          <p>{{ isToday ? '今日' : '该日' }}汇总已尝试抓取，但所有源都失败了。</p>
          <p class="feeds-hint">失败原因见上方横幅；不会自动重试，可点「重新拉取」或单源重试。</p>
        </div>

        <div v-else-if="digest.items.length === 0" class="feeds-state">
          <p>{{ isToday ? '今日' : '该日' }}汇总已生成，但没有任何新条目。</p>
          <p class="feeds-hint">已收录过的条目不会重复出现；源状态见上方每源一行。</p>
        </div>

        <template v-else>
          <!-- 热度轨：接口已按 points 排好；这里只按名次给前三条更大字号 -->
          <section v-if="heatItems.length > 0" class="feeds-heat" aria-label="热度">
            <h3 class="feeds-section-title">
              热度
              <span
                class="feeds-section-note"
                title="排序依据：Hacker News points 降序；comments 只展示"
              >
                HN 讨论度前置
              </span>
            </h3>
            <ol class="feeds-heat-list">
              <li
                v-for="(item, index) in heatItems"
                :key="item.id"
                class="heat-item"
                :class="{ 'heat-item-top': index < 3 }"
              >
                <span class="heat-rank">{{ index + 1 }}</span>
                <div class="heat-main">
                  <a
                    class="feed-item-title"
                    :href="item.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    :title="`在新标签页打开链接：${item.url}`"
                  >
                    {{ item.title }}
                  </a>
                  <div class="feed-item-meta">
                    <span class="feed-item-source">{{ item.sourceName }}</span>
                    <span
                      class="heat-badge"
                      :title="`Hacker News ${item.heat?.points} points · ${item.heat?.comments} 评论`"
                    >
                      🔥 {{ item.heat?.points }} points · {{ item.heat?.comments }} 评论
                    </span>
                    <time :datetime="item.publishedAt">{{ fmtUtcShort(item.publishedAt) }}</time>
                  </div>
                  <p
                    v-if="item.summaryStatus === 'ready' && item.summary"
                    class="feed-item-summary"
                    :title="'摘要由本地 qwen3.8:27b 依据源描述生成'"
                  >
                    {{ item.summary }}
                  </p>
                  <p v-else-if="item.summaryStatus === 'pending'" class="feed-item-summary muted">
                    摘要生成中…
                  </p>
                  <p v-else-if="item.summaryStatus === 'failed'" class="feed-item-summary muted">
                    无摘要
                  </p>
                  <p v-else class="feed-item-summary muted">源未提供摘要</p>
                </div>
              </li>
            </ol>
          </section>

          <!-- 其余条目按来源分组（组顺序 = sources.json 配置顺序） -->
          <section
            v-for="group in sourceGroups"
            :key="group.id"
            class="feeds-group"
            :aria-label="group.name"
          >
            <h3 class="feeds-section-title">
              {{ group.name }}
              <span class="feeds-section-note">{{ group.items.length }} 条</span>
            </h3>
            <ul class="feeds-list">
              <li v-for="item in group.items" :key="item.id" class="feed-item">
                <a
                  class="feed-item-title"
                  :href="item.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="`在新标签页打开链接：${item.url}`"
                >
                  {{ item.title }}
                </a>
                <div class="feed-item-meta">
                  <span class="feed-item-source">{{ item.sourceName }}</span>
                  <time :datetime="item.publishedAt">{{ fmtUtcShort(item.publishedAt) }}</time>
                </div>
                <p
                  v-if="item.summaryStatus === 'ready' && item.summary"
                  class="feed-item-summary"
                  :title="'摘要由本地 qwen3.8:27b 依据源描述生成'"
                >
                  {{ item.summary }}
                </p>
                <p v-else-if="item.summaryStatus === 'pending'" class="feed-item-summary muted">
                  摘要生成中…
                </p>
                <p v-else-if="item.summaryStatus === 'failed'" class="feed-item-summary muted">
                  无摘要
                </p>
                <p v-else class="feed-item-summary muted">源未提供摘要</p>
              </li>
            </ul>
          </section>
        </template>

        <footer v-if="digest.status === 'ready'" class="feeds-footer">
          本期 {{ digest.items.length }} 条 · 摘要 {{ noSummaryStats.ready }}/{{
            noSummaryStats.total
          }}
          条就绪 · 直连 {{ directCount }} / 镜像 {{ mirrorCount }} /
          {{ digest.sources.length }} 个源参与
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
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.feeds-date-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}

.feeds-nav-btn,
.feeds-today-btn {
  padding: 2px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.feeds-nav-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.feeds-nav-btn:hover:not(:disabled),
.feeds-today-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.feeds-date-select {
  padding: 2px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-raised);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
}

.feeds-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  box-sizing: border-box;
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 16px 28px 32px;
}

/* ─── 状态条 / 通知 ─────────────────────────── */

.feeds-statusbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-bottom: 12px;
  padding: 9px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
  font-size: 12px;
  color: var(--text-secondary);
}

.feeds-status-warn {
  color: #d99a2b;
}

.feeds-status-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.feeds-action {
  padding: 3px 10px;
  border: 1px solid var(--accent-text);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.feeds-action:disabled {
  opacity: 0.5;
  cursor: default;
}

.feeds-notice {
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  font-size: 12px;
  color: var(--text-primary);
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

/* ─── 源失败横幅 / 每源状态 ─────────────────── */

.feeds-banner {
  margin-bottom: 14px;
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

.feeds-inline-retry {
  margin-left: 8px;
  padding: 1px 7px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.feeds-sources {
  list-style: none;
  margin: 0 0 18px;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 11px;
  color: var(--text-muted);
}

.feeds-source {
  display: flex;
  align-items: center;
  gap: 6px;
}

.feeds-source-name {
  color: var(--text-secondary);
}

.feeds-source-via {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-hover);
}

.feeds-source-failed .feeds-source-via {
  color: #e0556a;
}

.feeds-source-skipped {
  color: #d99a2b;
}

/* ─── 区块 / 列表 ─────────────────────────── */

.feeds-section-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 20px 0 10px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary);
}

.feeds-section-note {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

.feeds-heat-list,
.feeds-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.heat-item {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
}

/* 头版：前三条不仅换边框色，字号也要有层级差（spec「版式决定展示尺寸」） */
.heat-item-top {
  border-color: rgba(217, 154, 43, 0.45);
  padding: 14px 14px;
}

.heat-item-top .heat-rank {
  font-size: 22px;
}

.heat-item-top .feed-item-title {
  font-size: 17px;
}

.heat-rank {
  flex-shrink: 0;
  width: 22px;
  font-size: 15px;
  font-weight: 700;
  color: #d99a2b;
  text-align: right;
}

.heat-main {
  flex: 1;
  min-width: 0;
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
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.feed-item-source {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.heat-badge {
  color: #d99a2b;
}

.feed-item-summary {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}

.feed-item-summary.muted {
  color: var(--text-muted);
  font-style: italic;
}

.feeds-footer {
  margin-top: 24px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
}
</style>

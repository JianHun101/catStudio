<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { FeedDigest, FeedDigestDate, FeedItem } from '@cat-study/shared'
import { api } from '@/composables/useApi'
import { fmtUtcShort } from '@/utils/time'

/**
 * 前沿（FD-1 / FD-2）：每日一次的前沿汇总。版式 = 原型 B「热度头版」。
 *
 * 五条不可退化的产品约束（spec「目标」）：
 * 1. **点标题直接打开原文**——标题就是链接，页面不出现「原文」字样、不加箭头；
 * 2. **摘要是搬运内容的译写**——输入只有标题与源描述；失败/材料不足都如实标注；
 * 3. **排序不交给模型**——有 HN 记录的前置（按 points），其余按来源分组；前端不重排；
 * 4. **源失败与被跳过条目都不静默**——失败横幅 + 每源状态行；`skippedCount` 单列；
 * 5. **技术细节不上正文**——模型名 / 热度来源只进 `title` 悬浮提示。
 *
 * 版式（原型 B）：页头（kicker + 34px 衬线标题 + 副题 + 日期 pill + 实底重拉按钮）→
 * 单行状态条 → 头条（第 1 名 hero + 第 2/3 名次条 + 右侧今日数字）→ 双栏主体
 * （左：热度榜第 4 名起的卡片 + 按来源浏览；右：源状态 / 网络图例 / 排序说明）。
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
const okSourceCount = computed(() => (digest.value?.sources ?? []).filter((s) => s.ok).length)

/** 无摘要条目按四态拆开：`empty` 不能算进「失败」（A3 明确要求） */
const noSummaryStats = computed(() => {
  const items = digest.value?.items ?? []
  const failed = items.filter((i) => i.summaryStatus === 'failed').length
  const empty = items.filter((i) => i.summaryStatus === 'empty').length
  const pending = items.filter((i) => i.summaryStatus === 'pending').length
  const ready = items.filter((i) => i.summaryStatus === 'ready').length
  return { total: items.length, ready, failed, empty, pending, missing: failed + empty + pending }
})

/** 热度轨：接口已按 points 排好序，这里只切分，不再排序（排序规则只有服务端一处实现） */
const heatItems = computed<FeedItem[]>(() => (digest.value?.items ?? []).filter((i) => i.heat))
/** 头版：第 1 名 hero；第 2、3 名并排；第 4 名起进两列卡片。不足 3 条不补空位。 */
const heroItem = computed<FeedItem | null>(() => heatItems.value[0] ?? null)
const subItems = computed<FeedItem[]>(() => heatItems.value.slice(1, 3))
const cardItems = computed<FeedItem[]>(() => heatItems.value.slice(3))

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

/**
 * 零条目空态的真实原因（P2-A）：`itemCount:0` 有两种来源——
 * ① 正常源的内容全在 60 天窗口外（`stale:true`）；② 窗口内有候选但全部已收录（`stale:false`）。
 * 两者不能共用一句「已收录」，否则会把「源没新内容」误说成「都收过了」。
 */
const emptyState = computed(() => {
  const day = isToday.value ? '今日' : '该日'
  const sources = digest.value?.sources ?? []
  const ok = sources.filter((s) => s.ok)
  const failed = sources.filter((s) => !s.ok)
  const allStale = ok.length > 0 && ok.every((s) => s.stale)
  const failHint =
    failed.length > 0
      ? `另有 ${failed.length} 个源抓取失败，内容情况未知；失败原因见「源状态」。`
      : ''
  if (allStale) {
    return {
      title: `${day}没有可收录的新内容：正常源的内容都早于 60 天窗口`,
      hint: failHint || '等这些源有新内容后，会重新出现在汇总里。',
    }
  }
  // `stale:false + itemCount:0` 同时覆盖「窗口内全已收录」与「feed 合法返回 0 条」，
  // 统一说「已收录」会把后者说错（P3-3），所以两种可能都写出来。
  return {
    title: `${day}没有新条目：源无更新，或窗口内候选都已收录`,
    hint: failHint || '已收录过的条目不会在同一天重复出现；源有新内容后会进入后续汇总。',
  }
})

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

/** 状态条上的汇总时刻（`MM-DD HH:mm` 只取后半段的 `HH:mm`；解析走 utils/time 唯一入口） */
const generatedHm = computed(() => hm(digest.value?.generatedAt))
/** 失败源的「名字：原因」一行文案（横幅单行展示用） */
const failedSummary = computed(() =>
  failedSources.value.map((s) => `${s.name}：${s.error || '未知错误'}`).join(' · ')
)

/** 本地日历日（`YYYY-MM-DD`）；服务端 `localDateString` 同一口径 */
function localToday(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** `MM-DD HH:mm` → `HH:mm`；无法解析时原样返回（不静默吞成空串） */
function hm(raw: string | null | undefined): string {
  const s = fmtUtcShort(raw)
  return s.length >= 5 ? s.slice(-5) : s
}

function rank(n: number): string {
  return String(n).padStart(2, '0')
}

/** 摘要四态的唯一出口：失败与源未提供必须区分（A3） */
function summaryText(item: FeedItem): string {
  if (item.summaryStatus === 'ready' && item.summary) return item.summary
  if (item.summaryStatus === 'pending') return '摘要生成中…'
  if (item.summaryStatus === 'failed') return '无摘要'
  return '源未提供摘要'
}

function summaryMuted(item: FeedItem): boolean {
  return !(item.summaryStatus === 'ready' && item.summary)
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
function pollForNewDigest(
  previousGeneratedAt: string | null,
  sourceId?: string,
  retriedLabel?: string
): void {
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
        } else if (retriedLabel) {
          flash(`${retriedLabel}重试完成`)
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

/**
 * 批量重试的完成判据（P2-C）：服务端每完成一个源就更新一次快照，
 * 所以不能拿「`generatedAt` 变过一次」当完成——最快的源回来就会误报，
 * 而且第一个源即便仍失败也会被报成完成。改为按目标源逐个看 `ok`：
 * 全部恢复才说「已恢复」；到 120s 按实际恢复数报 K/N，不出现「完成」。
 */
function pollFailedRetry(targets: string[]): void {
  stopPolling()
  let tries = 0
  pollTimer = setInterval(() => {
    tries += 1
    void load(true).then(() => {
      if (!alive) return
      const sources = digest.value?.sources ?? []
      const healed = targets.filter((id) => sources.find((s) => s.id === id)?.ok === true).length
      if (healed === targets.length) {
        stopPolling()
        refreshing.value = false
        flash(`${targets.length} 个失败源已恢复`)
        return
      }
      if (tries >= 60) {
        stopPolling()
        refreshing.value = false
        flash(`${healed}/${targets.length} 个源已恢复，其余仍在后台或仍失败`)
      }
    })
  }, 2000)
}

/** 失败横幅的「重试失败源」：逐源提交（服务端按 `date:sourceId` 分键，互不吞掉） */
async function retryAllFailed(): Promise<void> {
  if (refreshing.value) return
  if (!isToday.value) {
    flash('历史日期只读：可补摘要，不能重新抓取')
    return
  }
  const targets = failedSources.value.map((s) => s.id)
  if (targets.length === 0) return
  refreshing.value = true
  const submitted: string[] = []
  for (const sourceId of targets) {
    try {
      await api.refreshFeedDigest({ sourceId, date: selectedDate.value || undefined })
      submitted.push(sourceId)
    } catch (err: unknown) {
      const message = err instanceof Error && err.message ? err.message : '重拉失败'
      if (submitted.length === 0) {
        // 一个都没提交成功：没有后台任务可跟，直接报错
        refreshing.value = false
        flash(message)
        return
      }
      // 部分提交成功：已提交的源仍在后台跑，继续按目标源轮询，不能让页面停在「重试中…」
      flash(`已提交 ${submitted.length}/${targets.length} 个失败源，其余提交失败：${message}`)
      pollFailedRetry(submitted)
      return
    }
  }
  flash(`已提交 ${targets.length} 个失败源重试，正在后台抓取…`)
  pollFailedRetry(targets)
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

/** 分组头圆点跟该源真实状态走（`source.ok`）；找不到源时保持中性灰，不画成「正常」（P3-6） */
function sourceDotClass(sourceId: string): 'ok' | 'bad' | '' {
  const source = (digest.value?.sources ?? []).find((s) => s.id === sourceId)
  if (!source) return ''
  return source.ok ? 'ok' : 'bad'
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
    <div class="feeds-body">
      <!-- ═══ 页头：kicker + 34px 衬线标题 + 副题 + 日期 pill + 实底重拉 ═══ -->
      <header class="feeds-header">
        <div class="feeds-heading">
          <div class="feeds-kicker">Frontier / Daily Digest</div>
          <h1>前沿</h1>
          <p
            class="feeds-sub"
            title="摘要由本地 qwen3.8:27b 依据源描述生成；热度来自 Hacker News Algolia，只有 points 参与排序"
          >
            AI 前沿 · 每天一次 · 点标题直接跳转
          </p>
        </div>
        <div class="feeds-top-actions">
          <span v-if="digest?.generatedAt" class="feeds-generated">
            最近更新 {{ fmtUtcShort(digest.generatedAt) }}
          </span>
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
            <select
              class="feeds-date-select"
              :value="selectedDate"
              aria-label="选择有汇总的日期"
              @change="onSelect"
            >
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
          </div>
          <button type="button" class="feeds-btn" @click="goToday">今天</button>
          <button
            v-if="isToday"
            type="button"
            class="feeds-btn primary"
            :disabled="refreshing"
            title="重跑今日抓取与装配（不重写已生成摘要）"
            @click="refresh()"
          >
            {{ refreshing ? '抓取中…' : '重新拉取' }}
          </button>
        </div>
      </header>

      <div v-if="loading" class="feeds-state" role="status">
        <span class="feeds-spinner" aria-hidden="true"></span>
        正在加载汇总…
      </div>

      <div v-else-if="error" class="feeds-state feeds-state-error" role="alert">
        <p>加载失败：{{ error }}</p>
        <button type="button" class="feeds-retry" @click="load()">重试</button>
      </div>

      <template v-else-if="digest">
        <!-- ═══ 单行状态条：汇总 / 摘要四态 / 网络四档 / 热度条数 + 右侧动作 ═══ -->
        <div class="feeds-statusbar" aria-live="polite">
          <span class="feeds-status-cell">
            <span
              class="feeds-dot"
              :class="digest.status === 'ready' ? 'ok' : 'warn'"
              aria-hidden="true"
            ></span>
            <span v-if="digest.status === 'ready'">
              {{ isToday ? '今日' : '该日' }}汇总 <b>{{ generatedHm }}</b> 完成
            </span>
            <span v-else>{{ isToday ? '今日' : '该日' }}汇总还没生成</span>
          </span>
          <span v-if="digest.status === 'ready'" class="feeds-status-cell">
            <span
              class="feeds-dot"
              :class="noSummaryStats.missing > 0 ? 'warn' : 'ok'"
              aria-hidden="true"
            ></span>
            <span>
              摘要 <b>{{ noSummaryStats.ready }} / {{ noSummaryStats.total }}</b>
              <template v-if="noSummaryStats.missing > 0">
                · {{ noSummaryStats.missing }} 条无摘要（{{ noSummaryStats.failed }} 失败 ·
                {{ noSummaryStats.empty }} 源未提供<template v-if="noSummaryStats.pending > 0">
                  · {{ noSummaryStats.pending }} 生成中</template
                >）
              </template>
            </span>
          </span>
          <span class="feeds-status-cell">
            <span
              class="feeds-dot"
              :class="failedSources.length > 0 ? 'warn' : 'ok'"
              aria-hidden="true"
            ></span>
            <span>
              网络：直连 {{ directCount }} · 镜像 {{ mirrorCount }} · 失败 {{ failedSources.length
              }}<template v-if="disabledCount > 0"> · 已禁用 {{ disabledCount }}</template>
            </span>
          </span>
          <span v-if="digest.status === 'ready'" class="feeds-status-cell">
            HN 热度 <b>{{ heatItems.length }} 条</b> · 其余按来源
          </span>
          <span class="feeds-status-cell feeds-status-actions">
            <span v-if="!isToday" class="feeds-status-readonly">历史日期只读 · 可补摘要</span>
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

        <!-- ═══ 源失败横幅：单行常驻，不弹窗 ═══ -->
        <div v-if="failedSources.length > 0" class="feeds-banner" role="alert">
          <span class="feeds-dot bad" aria-hidden="true"></span>
          <b>{{ failedSources.length }} 个源未能直连，可能需要代理</b>
          <span class="feeds-banner-detail">{{ failedSummary }}</span>
          <span v-if="okSourceCount > 0" class="feeds-banner-note"
            >· 其余 {{ okSourceCount }} 个源不受影响</span
          >
          <span class="feeds-banner-sp"></span>
          <button
            v-if="isToday"
            type="button"
            class="feeds-btn feeds-banner-action"
            :disabled="refreshing"
            title="逐源重新抓取失败源，并合并回今日快照"
            @click="retryAllFailed"
          >
            {{ refreshing ? '重试中…' : '重试失败源' }}
          </button>
        </div>

        <div v-if="digest.status === 'missing'" class="feeds-state">
          <p>{{ isToday ? '今日' : '该日' }}汇总还没生成（{{ digest.date }}）。</p>
          <p v-if="isToday" class="feeds-hint">
            server 启动流程完成后 60
            秒会在后台检查并生成，之后每小时检查一次；也可以点上方「重新拉取」。
          </p>
        </div>

        <template v-else>
          <!-- ═══ 头条区：hero（第 1 名）+ 次条（第 2/3 名）+ 今日数字（仅当有内容） ═══ -->
          <section v-if="digest.items.length > 0" class="feeds-hero">
            <div v-if="heatItems.length > 0" class="feeds-heat" aria-label="热度">
              <article v-if="heroItem" class="feeds-hero-main">
                <div class="feeds-badge-row">
                  <span class="feeds-rank">{{ rank(1) }}</span>
                  <span class="feeds-src"
                    >{{ heroItem.sourceName }} · {{ fmtUtcShort(heroItem.publishedAt) }}</span
                  >
                  <span
                    class="feeds-heat-badge"
                    :title="`Hacker News ${heroItem.heat?.points} points · ${heroItem.heat?.comments} 评论（Algolia 公开接口，按原文链接反查）`"
                  >
                    🔥 {{ heroItem.heat?.points }} points
                    <span class="feeds-heat-dim">· {{ heroItem.heat?.comments }} 评论</span>
                  </span>
                </div>
                <h2>
                  <a
                    class="feed-item-title"
                    :href="heroItem.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    :title="`在新标签页打开链接：${heroItem.url}`"
                  >
                    {{ heroItem.title }}
                  </a>
                </h2>
                <p
                  class="feeds-hero-lede"
                  :class="{ muted: summaryMuted(heroItem) }"
                  :title="'摘要由本地 qwen3.8:27b 依据源描述生成，非原文照搬'"
                >
                  {{ summaryText(heroItem) }}
                </p>
                <div class="feeds-hero-foot">
                  <span>HN 讨论 {{ heroItem.heat?.comments }} 条</span>
                  <span>·</span>
                  <span>点标题跳到原链接核对</span>
                </div>
              </article>

              <div v-if="subItems.length > 0" class="feeds-hero-sub">
                <article v-for="(item, index) in subItems" :key="item.id">
                  <div class="feeds-badge-row">
                    <span class="feeds-rank">{{ rank(index + 2) }}</span>
                    <span class="feeds-src">{{ item.sourceName }}</span>
                    <span
                      class="feeds-heat-badge small"
                      :title="`Hacker News ${item.heat?.points} points · ${item.heat?.comments} 评论`"
                    >
                      🔥 {{ item.heat?.points }} points
                    </span>
                  </div>
                  <h3>
                    <a
                      class="feed-item-title"
                      :href="item.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      :title="`在新标签页打开链接：${item.url}`"
                    >
                      {{ item.title }}
                    </a>
                  </h3>
                  <div
                    class="feeds-hero-sum"
                    :class="{ muted: summaryMuted(item) }"
                    :title="'摘要由本地 qwen3.8:27b 依据源描述生成，非原文照搬'"
                  >
                    {{ summaryText(item) }}
                  </div>
                  <div class="feeds-hero-subfoot">
                    <span>{{ fmtUtcShort(item.publishedAt) }}</span>
                  </div>
                </article>
              </div>
            </div>

            <div v-else class="feeds-heat feeds-heat-empty">
              <p>今日没有 HN 热度条目，直接看下面的「按来源浏览」。</p>
            </div>

            <aside v-if="digest.status === 'ready'" class="feeds-side">
              <h3>今日数字</h3>
              <div class="feeds-stat">
                <span>收录条目</span><b>{{ noSummaryStats.total }}</b>
              </div>
              <div class="feeds-stat">
                <span>有 HN 讨论</span
                ><b
                  >{{ heatItems.length }} <small>/ {{ noSummaryStats.total }}</small></b
                >
              </div>
              <div class="feeds-stat">
                <span>源成功</span
                ><b
                  >{{ okSourceCount }} <small>/ {{ digest.sources.length }}</small></b
                >
              </div>
              <div class="feeds-stat">
                <span>摘要完成</span
                ><b>
                  {{ noSummaryStats.ready }}
                  <small>/ {{ noSummaryStats.total }}</small>
                </b>
              </div>
              <div class="feeds-note">
                <b>先看热度，再按来源补齐。</b>有 HN
                讨论的条目排前面；其余按出处归类，组名旁注明这个源是什么，方便你判断要不要看。
              </div>
            </aside>
          </section>

          <!-- ═══ 主体双栏：左（内容或空态）/ 右（源状态；空态与全失败态同样渲染） ═══ -->
          <div class="feeds-grid">
            <div class="feeds-main-col">
              <div v-if="allSourcesFailed" class="feeds-state feeds-state-error">
                <p>{{ isToday ? '今日' : '该日' }}汇总已尝试抓取，但所有源都失败了。</p>
                <p class="feeds-hint">
                  <template v-if="isToday">
                    失败原因见上方横幅；不会自动重试，可点「重新拉取」或「源状态」里的「重试此源」。
                  </template>
                  <template v-else> 失败原因见上方横幅；历史日期只读，不能重新抓取。 </template>
                </p>
              </div>

              <div v-else-if="digest.items.length === 0" class="feeds-state">
                <p>{{ emptyState.title }}</p>
                <p class="feeds-hint">{{ emptyState.hint }}</p>
              </div>

              <template v-else>
                <section
                  v-if="cardItems.length > 0"
                  class="feeds-cards-section"
                  aria-label="热度榜"
                >
                  <div class="feeds-col-head">
                    <h2>热度榜</h2>
                    <span>第 4 名起 · 有外部讨论信号</span>
                    <span class="rule"></span>
                  </div>
                  <div class="feeds-cards">
                    <article v-for="(item, index) in cardItems" :key="item.id" class="feeds-card">
                      <div class="feeds-badge-row">
                        <span class="feeds-rank">{{ rank(index + 4) }}</span>
                        <span class="feeds-src">{{ item.sourceName }}</span>
                        <span
                          class="feeds-heat-badge small"
                          :title="`Hacker News ${item.heat?.points} points · ${item.heat?.comments} 评论`"
                        >
                          🔥 {{ item.heat?.points }} points
                        </span>
                      </div>
                      <h3>
                        <a
                          class="feed-item-title"
                          :href="item.url"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="`在新标签页打开链接：${item.url}`"
                        >
                          {{ item.title }}
                        </a>
                      </h3>
                      <div
                        class="feeds-card-sum"
                        :class="{ muted: summaryMuted(item) }"
                        :title="'摘要由本地 qwen3.8:27b 依据源描述生成，非原文照搬'"
                      >
                        {{ summaryText(item) }}
                      </div>
                      <div class="feeds-card-foot">
                        <span>{{ fmtUtcShort(item.publishedAt) }}</span>
                      </div>
                    </article>
                    <!-- 卡片数为奇数时补一个与页面同色的占位格：否则 1px 缝的容器底色会铺满半格 -->
                    <div
                      v-if="cardItems.length % 2 === 1"
                      class="feeds-card feeds-card-placeholder"
                      aria-hidden="true"
                    ></div>
                  </div>
                </section>

                <section class="feeds-rest" aria-label="按来源浏览">
                  <div class="feeds-col-head">
                    <h2>按来源浏览</h2>
                    <span>没有排进热度榜的条目 · 按出处归类，组内按时间倒序</span>
                    <span class="rule"></span>
                  </div>

                  <section
                    v-for="group in sourceGroups"
                    :key="group.id"
                    class="feeds-group"
                    :aria-label="group.name"
                  >
                    <div class="feeds-group-head">
                      <span
                        class="feeds-dot"
                        :class="sourceDotClass(group.id)"
                        aria-hidden="true"
                      ></span>
                      <b>{{ group.name }}</b>
                      <span class="feeds-group-n">{{ group.items.length }} 条</span>
                    </div>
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
                        <p
                          class="feed-item-summary"
                          :class="{ muted: summaryMuted(item) }"
                          :title="'摘要由本地 qwen3.8:27b 依据源描述生成，非原文照搬'"
                        >
                          {{ summaryText(item) }}
                        </p>
                        <time class="feed-item-time" :datetime="item.publishedAt">
                          {{ fmtUtcShort(item.publishedAt) }}
                        </time>
                      </li>
                    </ul>
                  </section>
                </section>
              </template>
            </div>

            <aside class="feeds-side">
              <h3>源状态</h3>
              <!-- 每源一行：渠道 / 计数或错误 / 跳过条数；失败源带单源重试 -->
              <ul v-if="digest.status === 'ready'" class="feeds-sources">
                <li
                  v-for="source in digest.sources"
                  :key="source.id"
                  class="feeds-source"
                  :class="{ 'feeds-source-failed': !source.ok }"
                >
                  <span
                    class="feeds-dot"
                    :class="source.ok ? 'ok' : 'bad'"
                    aria-hidden="true"
                  ></span>
                  <span class="feeds-source-name">{{ source.name }}</span>
                  <span class="feeds-source-count">{{ sourceStatusText(source) }}</span>
                  <span v-if="source.ok && source.skippedCount > 0" class="feeds-source-skipped">
                    {{ source.skippedCount }} 条缺发布时间已跳过
                  </span>
                  <button
                    v-if="!source.ok && isToday"
                    type="button"
                    class="feeds-inline-retry"
                    :disabled="refreshing"
                    title="重新抓取该源并合并回今日快照"
                    @click="refresh(source.id)"
                  >
                    重试此源
                  </button>
                </li>
                <li v-if="disabledCount > 0" class="feeds-source feeds-source-disabled">
                  <span class="feeds-dot" aria-hidden="true"></span>
                  <span class="feeds-source-name">已禁用源</span>
                  <span class="feeds-source-count">{{ disabledCount }} 个 · 不参与抓取</span>
                </li>
              </ul>

              <div class="feeds-netlegend">
                <i>直连</i> = 无需代理即达 · <i>镜像</i> = 主站不通，自动换可用镜像 · <i>失败</i> =
                本日放弃，页面留痕，可手动重试 · <i>已禁用</i> =
                源本身不可用（403），不参与抓取、不计入失败 · <i>休眠</i> = 可抓内容都早于 60
                天，今日无新增，不计失败
              </div>

              <div class="feeds-how">
                <h3>排序怎么来的</h3>
                <ol>
                  <li><b>有 Hacker News 讨论</b>的条目排在前面，按 points 降序</li>
                  <li><b>其余条目</b>按来源归类，组内按发布时间倒序，不另算权重</li>
                  <li><b>热度只看 HN points</b>，不引入其他热度信号，也不做新鲜度加权</li>
                </ol>
                <div class="feeds-how-foot">
                  所有条目都是当天的内容；有热度的在前，其余按来源归类。
                </div>
              </div>
            </aside>
          </div>

          <footer class="feeds-footer">
            <span>最近 60 个有汇总的日期 · 数据不自动删</span>
            <span class="feeds-footer-sp"></span>
            <span v-if="digest.items.length > 0">
              本期 {{ noSummaryStats.total }} 条 · 摘要 {{ noSummaryStats.ready }}/{{
                noSummaryStats.total
              }}
              条就绪
            </span>
          </footer>
        </template>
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

/* 版式契约：满宽（上限 1680），不再照抄 EvaluationView 的 860px 居中窄列。
   1440 视口下可用内容宽 = 1388 - 80 = 1308，与原型 B 一致。 */
.feeds-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  box-sizing: border-box;
  width: 100%;
  max-width: 1680px;
  margin: 0 auto;
  padding: 24px 40px 60px;
}

/* ─── 页头 ───────────────────────────────── */

.feeds-header {
  display: flex;
  align-items: flex-end;
  gap: 18px;
  flex-wrap: wrap;
}

.feeds-kicker {
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--text-muted);
  text-transform: uppercase;
  margin-bottom: 2px;
}

.feeds-heading h1 {
  font-family: var(--font-serif);
  font-size: 34px;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.1;
  margin: 0;
  color: var(--text-primary);
}

.feeds-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.feeds-top-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.feeds-generated {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.feeds-date-nav {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border-default);
  border-radius: 9px;
  background: var(--bg-surface);
}

.feeds-nav-btn {
  width: 26px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 14px;
  cursor: pointer;
}

.feeds-nav-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}

.feeds-nav-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.feeds-date-select {
  max-width: 200px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
}

.feeds-btn {
  padding: 7px 12px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  box-shadow: var(--shadow-sm);
}

.feeds-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.feeds-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.feeds-btn.primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--text-on-accent);
  font-weight: 600;
}

.feeds-btn.primary:hover:not(:disabled) {
  background: var(--accent-hover);
  color: var(--text-on-accent);
}

/* ─── 单行状态条 ─────────────────────────── */

.feeds-statusbar {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  margin-top: 16px;
  border: 1px solid var(--border-default);
  border-radius: 10px;
  background: var(--bg-surface);
  overflow: hidden;
}

.feeds-status-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  font-size: 12px;
  color: var(--text-secondary);
}

.feeds-status-cell b {
  color: var(--text-primary);
  font-weight: 600;
}

.feeds-status-actions {
  margin-left: auto;
  gap: 10px;
}

.feeds-status-readonly {
  font-size: 11px;
  color: var(--text-muted);
}

.feeds-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--text-muted);
}

.feeds-dot.ok {
  background: var(--accent-green);
}

.feeds-dot.warn {
  background: var(--accent-yellow);
}

.feeds-dot.bad {
  background: var(--accent-red);
}

.feeds-action {
  padding: 3px 10px;
  border: 1px solid var(--accent-text);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.feeds-action:disabled {
  opacity: 0.5;
  cursor: default;
}

.feeds-notice {
  margin-top: 10px;
  padding: 8px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  font-size: 12px;
  color: var(--text-primary);
}

/* ─── 失败横幅（单行常驻） ─────────────────── */

.feeds-banner {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 10px;
  padding: 9px 14px;
  border: 1px solid rgba(224, 85, 106, 0.28);
  border-radius: 9px;
  background: rgba(224, 85, 106, 0.07);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.feeds-banner b {
  flex: none;
  color: var(--accent-red);
  font-weight: 600;
}

.feeds-banner-detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.feeds-banner-note {
  flex: none;
  color: var(--text-muted);
}

.feeds-banner-sp {
  flex: 1;
}

.feeds-banner-action {
  flex: none;
  padding: 3px 10px;
  font-size: 11.5px;
}

/* ─── 状态块（加载 / 错误 / missing / 空） ──── */

.feeds-state {
  padding: 40px 16px;
  text-align: center;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.feeds-state p {
  margin: 0;
}

.feeds-state-error {
  color: var(--accent-red);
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
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.feeds-retry:hover {
  background: var(--accent);
  color: var(--text-on-accent);
}

/* ─── 头条区 ─────────────────────────────── */

.feeds-hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 34px;
  margin-top: 22px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--border-default);
}

.feeds-heat {
  min-width: 0;
}

.feeds-heat-empty p {
  margin: 24px 0;
  font-size: 13px;
  color: var(--text-muted);
}

.feeds-badge-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.feeds-rank {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}

.feeds-src {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.feeds-heat-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 5px;
  background: rgba(232, 120, 40, 0.13);
  color: #a8541c;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.feeds-heat-badge.small {
  padding: 1px 5px;
  font-size: 10.5px;
  font-weight: 500;
}

.feeds-heat-dim {
  font-weight: 400;
  opacity: 0.75;
}

.feeds-hero h2 {
  margin: 10px 0 0;
  font-family: var(--font-serif);
  font-size: 30px;
  font-weight: 700;
  line-height: 1.22;
  letter-spacing: -0.01em;
}

/* 标题即链接：可见文本不出现「原文」、不加箭头，也不吃浏览器默认的蓝色下划线 */
.feed-item-title {
  color: inherit;
  text-decoration: none;
}

.feeds-hero h2 .feed-item-title:hover {
  color: var(--accent-text);
}

.feeds-hero-lede {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  max-width: 62ch;
  margin: 10px 0 0;
  font-size: 14.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.feeds-hero-lede.muted {
  color: var(--text-muted);
  font-style: italic;
}

.feeds-hero-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 12px;
  font-size: 12px;
  color: var(--text-muted);
}

.feeds-hero-sub {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 22px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px dashed var(--border-default);
}

.feeds-hero-sub article {
  min-width: 0;
}

.feeds-hero-sub h3 {
  margin: 7px 0 0;
  font-family: var(--font-serif);
  font-size: 18px;
  font-weight: 700;
  line-height: 1.3;
}

.feeds-hero-sub h3 .feed-item-title:hover {
  color: var(--accent-text);
}

.feeds-hero-sum {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-top: 5px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.feeds-hero-sum.muted {
  color: var(--text-muted);
  font-style: italic;
}

.feeds-hero-subfoot {
  margin-top: 7px;
  font-size: 11.5px;
  color: var(--text-muted);
}

/* ─── 右栏（今日数字 / 源状态） ───────────── */

.feeds-side {
  min-width: 0;
}

.feeds-side h3 {
  margin: 0 0 10px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.feeds-stat {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 7px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.feeds-stat b {
  font-family: var(--font-mono);
  font-size: 15px;
  color: var(--text-primary);
}

.feeds-stat b small {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

.feeds-note {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-raised);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.feeds-note b {
  color: var(--text-primary);
}

/* ─── 主体双栏 ───────────────────────────── */

.feeds-grid {
  display: grid;
  /* 列宽与原型一致：1fr + 300px；单列在 <1280px 收起 */
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 34px;
  margin-top: 24px;
}

.feeds-main-col {
  min-width: 0;
}

.feeds-col-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 14px;
}

.feeds-col-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  white-space: nowrap;
  color: var(--text-primary);
}

.feeds-col-head span {
  font-size: 11.5px;
  color: var(--text-muted);
}

.feeds-col-head .rule {
  flex: 1;
  height: 1px;
  background: var(--border-subtle);
}

/* 热度榜第 4 名起：两列卡片网格 */
.feeds-cards {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  border: 1px solid var(--border-subtle);
  border-radius: 10px;
  background: var(--border-subtle);
  overflow: hidden;
}

.feeds-card {
  display: flex;
  flex-direction: column;
  min-height: 132px;
  padding: 14px 15px 12px;
  background: var(--bg-surface);
}

.feeds-card:hover {
  background: var(--bg-raised);
}

/* 奇数张卡片时补的占位格：与卡片同色，只负责让 1px 缝的分隔线在第末行连续 */
.feeds-card-placeholder {
  pointer-events: none;
  background: var(--bg-surface);
}

.feeds-card h3 {
  margin: 7px 0 0;
  font-family: var(--font-serif);
  font-size: 16.5px;
  font-weight: 700;
  line-height: 1.32;
}

.feeds-card h3 .feed-item-title:hover {
  color: var(--accent-text);
}

.feeds-card-sum {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.feeds-card-sum.muted {
  color: var(--text-muted);
  font-style: italic;
}

.feeds-card-foot {
  margin-top: auto;
  padding-top: 9px;
  font-size: 11.5px;
  color: var(--text-muted);
}

/* ─── 按来源浏览（缩排行） ─────────────────── */

.feeds-rest {
  margin-top: 26px;
}

.feeds-group {
  margin-bottom: 18px;
}

.feeds-group-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}

.feeds-group-head b {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.feeds-group-n {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 10.5px;
}

.feeds-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.feed-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 5px 8px;
  border-radius: 6px;
}

.feed-item:hover {
  background: var(--bg-hover);
}

.feed-item .feed-item-title {
  flex: 0 1 auto;
  max-width: 62%;
  overflow: hidden;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.feed-item .feed-item-title:hover {
  color: var(--accent-text);
}

.feed-item-summary {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.feed-item-summary.muted {
  font-style: italic;
}

.feed-item-time {
  flex: none;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

/* ─── 每源状态 / 网络图例 / 排序说明 ───────── */

.feeds-sources {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
}

.feeds-source {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  gap: 7px;
  align-items: center;
  padding: 5px 0;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 11.5px;
}

.feeds-source:last-child {
  border-bottom: 0;
}

.feeds-source-name {
  overflow: hidden;
  color: var(--text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.feeds-source-count {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
}

.feeds-source-failed .feeds-source-count {
  color: var(--accent-red);
}

.feeds-source-skipped {
  grid-column: 2 / -1;
  font-size: 10.5px;
  color: var(--accent-yellow);
}

.feeds-source-disabled {
  opacity: 0.55;
}

.feeds-inline-retry {
  grid-column: 2 / -1;
  justify-self: start;
  padding: 2px 9px;
  border: 1px solid var(--border-default);
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.feeds-inline-retry:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.feeds-inline-retry:disabled {
  opacity: 0.5;
  cursor: default;
}

.feeds-netlegend {
  margin-top: 10px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-muted);
}

.feeds-netlegend i {
  font-style: normal;
  font-weight: 600;
  color: var(--text-secondary);
}

.feeds-how {
  margin-top: 18px;
  padding: 11px 13px;
  border: 1px solid var(--border-default);
  border-radius: 9px;
  background: var(--bg-surface);
}

.feeds-how h3 {
  margin: 0 0 7px;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}

.feeds-how ol {
  margin: 0;
  padding-left: 16px;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--text-secondary);
}

.feeds-how li b {
  color: var(--text-primary);
}

.feeds-how-foot {
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-default);
  font-size: 11px;
  color: var(--text-muted);
}

/* ─── 页脚 ───────────────────────────────── */

.feeds-footer {
  display: flex;
  gap: 18px;
  margin-top: 34px;
  padding-top: 14px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}

.feeds-footer-sp {
  flex: 1;
}

/* ─── 断点：<1280px 收单列；窄屏再收卡片 ───── */

@media (max-width: 1280px) {
  .feeds-hero,
  .feeds-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }

  .feeds-side {
    max-width: 640px;
  }
}

@media (max-width: 760px) {
  .feeds-body {
    padding: 20px 18px 48px;
  }

  .feeds-cards,
  .feeds-hero-sub {
    grid-template-columns: 1fr;
  }

  /* 单列下没有「半格缝隙」需要补，奇数卡片时占位格会变成一块 132px 空白卡（P3-4） */
  .feeds-card-placeholder {
    display: none;
  }

  .feed-item {
    flex-wrap: wrap;
  }

  .feed-item .feed-item-title {
    max-width: 100%;
  }

  .feed-item-summary {
    flex-basis: 100%;
  }
}
</style>

// @vitest-environment jsdom
// 挂载测试需要 DOM（mount + trigger），文件级环境注释与 EvaluationView.test.ts 同款。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import type { FeedDigest, FeedItem } from '@cat-study/shared'
import source from './FeedsView.vue?raw'
import FeedsView from './FeedsView.vue'
import { api } from '@/composables/useApi'

vi.mock('@/composables/useApi', () => ({
  api: {
    getFeedDigest: vi.fn(),
    getFeedDigests: vi.fn(),
    retryFeedSummaries: vi.fn(),
    refreshFeedDigest: vi.fn(),
  },
}))

const getFeedDigest = vi.mocked(api.getFeedDigest)
const getFeedDigests = vi.mocked(api.getFeedDigests)
const retryFeedSummaries = vi.mocked(api.retryFeedSummaries)

const readyDigest: FeedDigest = {
  date: '2026-12-05',
  status: 'ready',
  generatedAt: '2026-12-05T02:00:00.000Z',
  disabledCount: 1,
  sources: [
    {
      id: 'arxiv-cl',
      name: 'arXiv cs.CL',
      ok: true,
      itemCount: 2,
      skippedCount: 3,
      stale: false,
      via: 'direct',
      error: null,
    },
    {
      id: 'qbitai',
      name: '量子位',
      ok: true,
      itemCount: 0,
      skippedCount: 0,
      stale: true,
      via: 'mirror',
      error: null,
    },
    {
      id: 'mit-tr-ai',
      name: 'MIT TR',
      ok: false,
      itemCount: 0,
      skippedCount: 0,
      stale: false,
      via: null,
      error: 'HTTP 500',
    },
    {
      id: 'the-verge-ai',
      name: 'The Verge',
      ok: true,
      itemCount: 0,
      skippedCount: 0,
      stale: false,
      via: 'direct',
      error: null,
    },
  ],
  items: [
    {
      id: 1,
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      title: 'Hot paper',
      url: 'https://arxiv.org/abs/1',
      summary: '热度条目的中文摘要。',
      summaryStatus: 'ready',
      publishedAt: '2026-12-04T00:00:00.000Z',
      heat: { points: 1580, comments: 1056 },
    },
    {
      id: 2,
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      title: 'Failed summary paper',
      url: 'https://arxiv.org/abs/2',
      summary: null,
      summaryStatus: 'failed',
      publishedAt: '2026-12-03T00:00:00.000Z',
      heat: { points: 50, comments: 2 },
    },
    {
      id: 3,
      sourceId: 'qbitai',
      sourceName: '量子位',
      title: 'No material',
      url: 'https://qbitai.com/1',
      summary: null,
      summaryStatus: 'empty',
      publishedAt: '2026-12-02T00:00:00.000Z',
      heat: null,
    },
    {
      id: 4,
      sourceId: 'qbitai',
      sourceName: '量子位',
      title: 'Pending summary',
      url: 'https://qbitai.com/2',
      summary: null,
      summaryStatus: 'pending',
      publishedAt: '2026-12-01T00:00:00.000Z',
      heat: null,
    },
  ],
}

/** 两个源失败（批量重试用例的起点） */
function digestWithTwoFailed(): FeedDigest {
  return {
    ...readyDigest,
    sources: readyDigest.sources.map((s) =>
      s.id === 'mit-tr-ai' || s.id === 'the-verge-ai'
        ? { ...s, ok: false, via: null, error: 'HTTP 500' }
        : s
    ),
  }
}

/** 指定源已恢复（批量重试轮询的中间/终态） */
function digestWithRecovered(ids: string[]): FeedDigest {
  const base = digestWithTwoFailed()
  return {
    ...base,
    generatedAt: '2026-12-05T03:00:00.000Z',
    sources: base.sources.map((s) =>
      ids.includes(s.id) ? { ...s, ok: true, via: 'direct' as const, error: null } : s
    ),
  }
}

describe('FeedsView 静态结构（?raw）', () => {
  it('标题与产品约束文案：前沿 / 标题即原链接 / 技术细节只进 title', () => {
    expect(source).toContain('class="feeds-view" aria-label="前沿"')
    expect(source).toContain('<h1>前沿</h1>')
    // 原型 B 的副题（「标题即原链接」的可见表述）
    expect(source).toContain('点标题直接跳转')
    expect(source).toContain('qwen3.8:27b')
    // 禁止在页面里另写一套时间解析（唯一入口是 utils/time.ts）
    expect(source).toContain('fmtUtcShort')
  })

  it('版式契约（原型 B）：满宽 1680、双栏 1fr + 300px、hero 3 行 / 卡片 2 行截断', () => {
    // 旧实现是 860px 居中窄列，1440 视口下白扔 38% 宽度
    expect(source).not.toContain('max-width: 860px')
    expect(source).toContain('max-width: 1680px')
    expect(source).toContain('grid-template-columns: minmax(0, 1fr) 300px')
    expect(source).toContain('-webkit-line-clamp: 3')
    expect(source).toContain('-webkit-line-clamp: 2')
    expect(source).toContain('var(--font-serif)')
  })

  it('条目链接新标签打开且隔离 opener；不用 v-html', () => {
    expect(source).toContain('target="_blank"')
    expect(source).toContain('rel="noopener noreferrer"')
    expect(source).not.toContain('v-html')
  })

  it('missing 不是错误态：空态文案与错误态分开', () => {
    expect(source).toContain(`digest.status === 'missing'`)
    expect(source).toContain('汇总还没生成')
    expect(source).toContain('加载失败')
  })

  it('≤760 单列时占位格隐藏，避免奇数卡片末尾多一块空白卡（P3-4）', () => {
    const mobile = source.slice(source.indexOf('@media (max-width: 760px)'))
    expect(mobile).toContain('.feeds-card-placeholder')
    expect(mobile).toContain('display: none')
  })
})

describe('FeedsView 挂载', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getFeedDigests.mockResolvedValue({ dates: [], today: '2026-12-05' })
  })

  it('初始加载态', () => {
    getFeedDigest.mockReturnValue(new Promise(() => {}))
    const wrapper = mount(FeedsView)
    expect(wrapper.text()).toContain('正在加载汇总')
  })

  it('今日未生成 → 空态（不是「加载失败」）', async () => {
    getFeedDigest.mockResolvedValue({
      date: '2026-12-05',
      status: 'missing',
      generatedAt: null,
      disabledCount: 1,
      sources: [],
      items: [],
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('今日汇总还没生成')
    expect(wrapper.text()).not.toContain('加载失败')
    expect(wrapper.findAll('.feed-item')).toHaveLength(0)
    expect(wrapper.text()).toContain('已禁用 1')
  })

  it('正常态：标题即链接、可见文本无「原文」；热度轨在前、来源分组在后', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).not.toContain('原文')
    const heat = wrapper.get('.feeds-heat')
    const group = wrapper.get('.feeds-group')
    // 热度区在来源分组之前（DOM 顺序）
    expect(heat.element.compareDocumentPosition(group.element)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )

    const link = wrapper.get('.feeds-heat a.feed-item-title')
    expect(link.text()).toBe('Hot paper')
    expect(link.attributes('href')).toBe('https://arxiv.org/abs/1')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('热度条目的中文摘要。')
    expect(wrapper.text()).toContain('1580 points')
    // 页头「最近更新」：A3 ready 截图被固定评估横幅遮住，这行由单测兜住
    expect(wrapper.get('.feeds-generated').text()).toContain('最近更新')
  })

  it('头版版式：第 1 名 hero、第 2/3 名并排次条、第 4 名起进两列卡片；右栏有今日数字', async () => {
    const extraHeat: FeedItem[] = Array.from({ length: 4 }, (_, i) => ({
      id: 100 + i,
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      title: `Heat paper ${i + 4}`,
      url: `https://arxiv.org/abs/${i + 4}`,
      summary: `第 ${i + 4} 条的热度摘要。`,
      summaryStatus: 'ready',
      publishedAt: '2026-12-04T00:00:00.000Z',
      heat: { points: 40 - i, comments: 3 },
    }))
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      items: [...readyDigest.items.slice(0, 2), ...extraHeat, ...readyDigest.items.slice(2)],
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    // 6 条有 HN 记录：1 hero + 2 次条 + 3 卡片（第 4 名起）
    expect(wrapper.findAll('.feeds-hero-main')).toHaveLength(1)
    expect(wrapper.findAll('.feeds-hero-sub article')).toHaveLength(2)
    expect(wrapper.findAll('.feeds-card:not(.feeds-card-placeholder)')).toHaveLength(3)
    expect(wrapper.findAll('.feeds-rank').map((n) => n.text())).toEqual([
      '01',
      '02',
      '03',
      '04',
      '05',
      '06',
    ])

    const stats = wrapper.get('.feeds-side').text()
    expect(stats).toContain('今日数字')
    expect(stats).toContain('收录条目')
    expect(stats).toContain('有 HN 讨论')
    expect(stats).toContain('源成功')
    expect(stats).toContain('摘要完成')
    expect(wrapper.findAll('.feeds-stat')).toHaveLength(4)
  })

  it('奇数张卡片补同色占位格，末行分隔线不断半格（P2-B）', async () => {
    const heat = Array.from({ length: 4 }, (_, i) => ({
      id: 200 + i,
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      title: `Heat ${i}`,
      url: `https://arxiv.org/abs/${i}`,
      summary: `摘要 ${i}`,
      summaryStatus: 'ready' as const,
      publishedAt: '2026-12-04T00:00:00.000Z',
      heat: { points: 30 - i, comments: 1 },
    }))
    getFeedDigest.mockResolvedValueOnce({ ...readyDigest, items: heat })
    let wrapper = mount(FeedsView)
    await flushPromises()

    // 4 条热度 → 1 张卡片（奇数）→ 补 1 个占位格
    expect(wrapper.findAll('.feeds-card:not(.feeds-card-placeholder)')).toHaveLength(1)
    const placeholder = wrapper.get('.feeds-card-placeholder')
    expect(placeholder.attributes('aria-hidden')).toBe('true')
    wrapper.unmount()

    // 5 条热度 → 2 张卡片（偶数）→ 不补占位
    getFeedDigest.mockResolvedValueOnce({
      ...readyDigest,
      items: [
        ...heat,
        {
          ...heat[0],
          id: 299,
          title: 'Heat 5',
          url: 'https://arxiv.org/abs/5',
        },
      ],
    })
    wrapper = mount(FeedsView)
    await flushPromises()
    expect(wrapper.findAll('.feeds-card:not(.feeds-card-placeholder)')).toHaveLength(2)
    expect(wrapper.findAll('.feeds-card-placeholder')).toHaveLength(0)
    wrapper.unmount()
  })

  it('按来源缩排行恢复 MM-DD HH:mm（P3-2）', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const time = wrapper.get('.feed-item-time').text()
    expect(time).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('分组头圆点跟 source.ok 走：失败源的分组红点，成功源绿点（P3-3）', async () => {
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      items: [
        {
          id: 9,
          sourceId: 'mit-tr-ai',
          sourceName: 'MIT TR',
          title: 'Failed source item',
          url: 'https://example.com/9',
          summary: null,
          summaryStatus: 'empty',
          publishedAt: '2026-12-04T00:00:00.000Z',
          heat: null,
        },
        readyDigest.items[2],
      ],
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const heads = wrapper.findAll('.feeds-group-head')
    const failedHead = heads.find((h) => h.text().includes('MIT TR'))!
    expect(failedHead.get('.feeds-dot').classes()).toContain('bad')
    const okHead = heads.find((h) => h.text().includes('量子位'))!
    expect(okHead.get('.feeds-dot').classes()).toContain('ok')
  })

  it('分组头遇到未知源 → 中性灰点，不画成「正常」绿点（P3-6）', async () => {
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      items: [
        {
          id: 10,
          sourceId: 'unknown-source',
          sourceName: '未知来源',
          title: 'Orphan item',
          url: 'https://example.com/10',
          summary: null,
          summaryStatus: 'empty',
          publishedAt: '2026-12-04T00:00:00.000Z',
          heat: null,
        },
      ],
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const dot = wrapper.get('.feeds-group-head .feeds-dot')
    expect(dot.classes()).not.toContain('ok')
    expect(dot.classes()).not.toContain('bad')
  })

  it('页脚改为「最近 60 个有汇总的日期」（P3-4）', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const footer = wrapper.get('.feeds-footer').text()
    expect(footer).toContain('最近 60 个有汇总的日期 · 数据不自动删')
    expect(footer).not.toContain('近 60 天视图')
  })

  it('批量重试：一快一慢不提前报完成，全部恢复才说「已恢复」（P2-C）', async () => {
    vi.useFakeTimers()
    try {
      getFeedDigest.mockResolvedValueOnce(digestWithTwoFailed())
      // 第 1 次轮询：MIT TR 恢复，The Verge 仍在后台
      getFeedDigest.mockResolvedValueOnce(digestWithRecovered(['mit-tr-ai']))
      // 第 2 次轮询：两个都恢复
      getFeedDigest.mockResolvedValueOnce(digestWithRecovered(['mit-tr-ai', 'the-verge-ai']))

      const wrapper = mount(FeedsView)
      await flushPromises()
      const retry = wrapper.findAll('button').find((b) => b.text().includes('重试失败源'))
      expect(retry).toBeDefined()
      await retry!.trigger('click')
      await flushPromises()

      await vi.advanceTimersByTimeAsync(2100)
      await flushPromises()
      // 最快的源先回来：不能报完成，也不能报已恢复
      expect(wrapper.text()).not.toContain('重试完成')
      expect(wrapper.text()).not.toContain('已恢复')

      await vi.advanceTimersByTimeAsync(2100)
      await flushPromises()
      expect(wrapper.text()).toContain('2 个失败源已恢复')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('批量重试到 120s 仍只有部分恢复 → 报 K/N，不出现「完成」（P2-C）', async () => {
    vi.useFakeTimers()
    try {
      getFeedDigest.mockResolvedValueOnce(digestWithTwoFailed())
      getFeedDigest.mockResolvedValue(digestWithRecovered(['mit-tr-ai']))

      const wrapper = mount(FeedsView)
      await flushPromises()
      const retry = wrapper.findAll('button').find((b) => b.text().includes('重试失败源'))
      await retry!.trigger('click')
      await flushPromises()

      await vi.advanceTimersByTimeAsync(60 * 2000)
      await flushPromises()

      expect(wrapper.text()).toContain('1/2 个源已恢复，其余仍在后台或仍失败')
      expect(wrapper.text()).not.toContain('重试完成')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('批量重试中途提交失败：已提交的源继续轮询，不卡在「重试中…」（P3-5）', async () => {
    vi.useFakeTimers()
    try {
      const refresh = vi.mocked(api.refreshFeedDigest)
      refresh.mockResolvedValueOnce({ accepted: true, date: '2026-12-05', sourceId: 'mit-tr-ai' })
      refresh.mockRejectedValueOnce(new Error('HTTP 500'))
      getFeedDigest.mockResolvedValueOnce(digestWithTwoFailed())
      getFeedDigest.mockResolvedValue(digestWithRecovered(['mit-tr-ai']))

      const wrapper = mount(FeedsView)
      await flushPromises()
      const retry = wrapper.findAll('button').find((b) => b.text().includes('重试失败源'))
      await retry!.trigger('click')
      await flushPromises()

      // 只提交了第一个源：提示部分提交，而不是整轮失败
      expect(wrapper.text()).toContain('已提交 1/2 个失败源')
      expect(wrapper.text()).toContain('HTTP 500')

      // 已提交的源回到 ok：继续轮询并报「已恢复」，refreshing 不再挂着
      await vi.advanceTimersByTimeAsync(2100)
      await flushPromises()
      expect(wrapper.text()).toContain('1 个失败源已恢复')
      expect(wrapper.text()).not.toContain('重试中…')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('按来源浏览：组头 = 源名 + N 条；缩排行标题即链接', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const head = wrapper.get('.feeds-group-head').text()
    expect(head).toContain('量子位')
    expect(head).toContain('2 条')

    const rows = wrapper.findAll('.feeds-group .feed-item')
    expect(rows).toHaveLength(2)
    expect(rows[0].get('a.feed-item-title').attributes('href')).toBe('https://qbitai.com/1')
    expect(rows[0].get('a.feed-item-title').attributes('target')).toBe('_blank')
  })

  it('摘要四态：ready / failed 显示无摘要 / empty 显示源未提供 / pending 显示生成中；empty 不算失败', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('热度条目的中文摘要。')
    expect(text).toContain('无摘要')
    expect(text).toContain('源未提供摘要')
    expect(text).toContain('摘要生成中…')
    // 3 条无摘要（1 失败 · 1 源未提供 · 1 生成中）
    expect(text).toContain('3 条无摘要（1 失败 · 1 源未提供 · 1 生成中）')
  })

  it('失败源横幅常驻「N 个源未能直连，可能需要代理」，含名字与原因；状态条不重复', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const banner = wrapper.get('.feeds-banner').text()
    expect(banner).toContain('1 个源未能直连，可能需要代理')
    expect(banner).toContain('MIT TR')
    expect(banner).toContain('HTTP 500')
    // 提醒只出现一次：状态条那格继续不渲染（避免换行时悬空竖线）
    expect(wrapper.get('.feeds-statusbar').text()).not.toContain('未能直连')

    const text = wrapper.text()
    expect(text).toContain('3 条缺发布时间已跳过')
    expect(text).toContain('最近更新早于 60 天 · 今日无新增')
    // stale:false 且 itemCount:0 只显示「今日无新增」
    expect(wrapper.get('.feeds-sources').text()).toContain('今日无新增')
    expect(wrapper.get('.feeds-sources').text()).not.toContain('The Verge最近更新早于 60 天')
    // 已禁用 N 读顶层 disabledCount
    expect(text).toContain('已禁用 1')
  })

  it('无失败源时没有失败横幅，整页不含「未能直连 / 可能需要代理」（P2-1 反向）', async () => {
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      sources: readyDigest.sources.map((s) => ({ ...s, ok: true, error: null })),
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.find('.feeds-banner').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('未能直连')
    expect(wrapper.text()).not.toContain('可能需要代理')
  })

  it('disabledCount=0 → 状态条不渲染「已禁用 0」（A3 / P3-1）', async () => {
    getFeedDigest.mockResolvedValue({ ...readyDigest, disabledCount: 0 })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const bar = wrapper.get('.feeds-statusbar').text()
    expect(bar).not.toContain('已禁用')
    expect(wrapper.text()).not.toContain('已禁用 0')
  })

  it('「补摘要 N 条」按钮：N = failed + pending，点击投递到同一日期补跑接口', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    retryFeedSummaries.mockResolvedValue({ date: '2026-12-05', queued: 2 })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const button = wrapper.findAll('button').find((b) => b.text().includes('补摘要 2 条'))
    expect(button).toBeDefined()
    await button!.trigger('click')
    await flushPromises()

    expect(retryFeedSummaries).toHaveBeenCalledWith('2026-12-05')
    expect(wrapper.text()).toContain('已入队 2 条摘要')
  })

  it('零条目 + 窗口内无新增 → 空态不再断言「都已收录」，右栏源状态仍渲染（P2-A / P3-3）', async () => {
    getFeedDigest.mockResolvedValue({ ...readyDigest, items: [] })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('今日没有新条目：源无更新，或窗口内候选都已收录')
    expect(wrapper.text()).not.toContain('正常源的内容都早于 60 天窗口')
    expect(wrapper.text()).not.toContain('窗口内的条目都已收录过')
    // 右栏不再因为「没有条目」而整块消失
    const sourcesPanel = wrapper.get('.feeds-sources')
    expect(sourcesPanel.text()).toContain('arXiv cs.CL')
    expect(sourcesPanel.text()).toContain('最近更新早于 60 天 · 今日无新增')
    // 空态提示不再指向不存在的「上方每源一行」
    expect(wrapper.text()).not.toContain('见上方每源一行')
  })

  it('零条目 + 所有正常源 stale → 空态说「早于 60 天窗口」，与「已收录」分开（P2-A）', async () => {
    const staleAll: FeedDigest = {
      ...readyDigest,
      items: [],
      sources: [
        { ...readyDigest.sources[0], itemCount: 0, stale: true, skippedCount: 0 },
        { ...readyDigest.sources[3], itemCount: 0, stale: true },
      ],
    }
    getFeedDigest.mockResolvedValue(staleAll)
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('今日没有可收录的新内容：正常源的内容都早于 60 天窗口')
    expect(wrapper.text()).not.toContain('窗口内的条目都已收录过')
    expect(wrapper.get('.feeds-sources').text()).toContain('最近更新早于 60 天 · 今日无新增')
    expect(wrapper.get('.feeds-sources').text()).toContain('The Verge')
  })

  it('全源失败 → 失败态而不是「还没生成」，右栏源状态仍渲染（P2-A）', async () => {
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      items: [],
      sources: readyDigest.sources.map((s) => ({
        ...s,
        ok: false,
        itemCount: 0,
        via: null,
        error: 'network down',
      })),
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('所有源都失败了')
    expect(wrapper.text()).not.toContain('今日汇总还没生成')
    expect(wrapper.get('.feeds-sources').text()).toContain('network down')
  })

  it('历史日期全源失败 → 提示可补摘要，不指向被隐藏的「重新拉取 / 重试此源」（P3-2）', async () => {
    getFeedDigest.mockResolvedValue({
      ...readyDigest,
      date: '2026-12-04',
      items: [],
      sources: readyDigest.sources.map((s) => ({
        ...s,
        ok: false,
        itemCount: 0,
        via: null,
        error: 'network down',
      })),
    })
    getFeedDigests.mockResolvedValue({
      dates: [{ date: '2026-12-04', itemCount: 0, generatedAt: '2026-12-04T02:00:00.000Z' }],
      today: '2026-12-05',
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    await wrapper.get('.feeds-date-select').setValue('2026-12-04')
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('所有源都失败了')
    expect(text).toContain('历史日期只读，不能重新抓取')
    expect(text).not.toContain('可点「重新拉取」')
    // 历史日期下按钮确实隐藏，提示不能指向不存在的入口
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('重新拉取')
    expect(labels).not.toContain('重试此源')
  })

  it('请求失败 → 错误态 + 重试按钮；重试成功后渲染列表', async () => {
    getFeedDigest.mockRejectedValueOnce(new Error('网络断了'))
    getFeedDigest.mockResolvedValueOnce(readyDigest)

    const wrapper = mount(FeedsView)
    await flushPromises()
    expect(wrapper.text()).toContain('加载失败：网络断了')

    await wrapper.get('.feeds-retry').trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('加载失败')
    expect(wrapper.find('.feeds-heat a.feed-item-title').exists()).toBe(true)
    expect(getFeedDigest).toHaveBeenCalledTimes(2)
  })

  it('单源重试成功 → 出现完成通知，不误报「重拉仍未完成」（P2-1）', async () => {
    vi.useFakeTimers()
    try {
      getFeedDigest.mockResolvedValueOnce(readyDigest)
      getFeedDigest.mockResolvedValue({
        ...readyDigest,
        generatedAt: '2026-12-05T03:00:00.000Z',
        sources: readyDigest.sources.map((s) =>
          s.id === 'mit-tr-ai' ? { ...s, ok: true, via: 'direct' as const, error: null } : s
        ),
      })
      const wrapper = mount(FeedsView)
      await flushPromises()

      const retry = wrapper.findAll('button').find((b) => b.text().includes('重试此源'))
      expect(retry).toBeDefined()
      await retry!.trigger('click')
      await flushPromises()

      await vi.advanceTimersByTimeAsync(2100)
      await flushPromises()

      expect(wrapper.text()).toContain('MIT TR 重试完成')
      expect(wrapper.text()).not.toContain('重拉仍未完成')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('历史日期只读：隐藏「重新拉取」与「重试此源」，显示只读提示（P2-2）', async () => {
    getFeedDigest.mockResolvedValue({ ...readyDigest, date: '2026-12-04' })
    getFeedDigests.mockResolvedValue({
      dates: [{ date: '2026-12-04', itemCount: 5, generatedAt: '2026-12-04T02:00:00.000Z' }],
      today: '2026-12-05',
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const select = wrapper.get('.feeds-date-select')
    await select.setValue('2026-12-04')
    await flushPromises()

    expect(wrapper.text()).toContain('历史日期只读 · 可补摘要')
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('重新拉取')
    expect(labels).not.toContain('重试此源')
  })

  it('「今天」以 server 下发的日期为准，不跟浏览器时区走（P3-4）', async () => {
    // 浏览器在 12-05，server 的今天是 12-04：选 12-04 必须是可重拉，不是只读
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0))
      getFeedDigest.mockResolvedValue({ ...readyDigest, date: '2026-12-04' })
      getFeedDigests.mockResolvedValue({
        dates: [{ date: '2026-12-04', itemCount: 5, generatedAt: '2026-12-04T02:00:00.000Z' }],
        today: '2026-12-04',
      })
      const wrapper = mount(FeedsView)
      await flushPromises()

      await wrapper.get('.feeds-date-select').setValue('2026-12-04')
      await flushPromises()

      expect(wrapper.text()).not.toContain('历史日期只读')
      expect(wrapper.findAll('button').map((b) => b.text())).toContain('重新拉取')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('日期导航：切换日期后按该日期重新拉取', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    getFeedDigests.mockResolvedValue({
      dates: [{ date: '2026-12-04', itemCount: 5, generatedAt: '2026-12-04T02:00:00.000Z' }],
      today: '2026-12-05',
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    const select = wrapper.get('.feeds-date-select')
    await select.setValue('2026-12-04')
    await flushPromises()

    expect(getFeedDigest).toHaveBeenLastCalledWith('2026-12-04')
  })
})

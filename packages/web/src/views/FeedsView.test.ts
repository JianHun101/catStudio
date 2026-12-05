// @vitest-environment jsdom
// 挂载测试需要 DOM（mount + trigger），文件级环境注释与 EvaluationView.test.ts 同款。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import type { FeedDigest } from '@cat-study/shared'
import source from './FeedsView.vue?raw'
import FeedsView from './FeedsView.vue'
import { api } from '@/composables/useApi'

vi.mock('@/composables/useApi', () => ({
  api: {
    getFeedDigest: vi.fn(),
  },
}))

const getFeedDigest = vi.mocked(api.getFeedDigest)

const readyDigest: FeedDigest = {
  date: '2026-12-05',
  status: 'ready',
  generatedAt: '2026-12-05T02:00:00.000Z',
  sources: [
    { id: 'arxiv-cl', name: 'arXiv cs.CL', ok: true, itemCount: 1, error: null },
    { id: 'qbitai', name: '量子位', ok: false, itemCount: 0, error: 'HTTP 500' },
  ],
  items: [
    {
      id: 1,
      sourceId: 'arxiv-cl',
      sourceName: 'arXiv cs.CL',
      title: 'A paper title',
      url: 'https://arxiv.org/abs/2412.00001',
      summary: '源数据自带的摘要。',
      publishedAt: '2026-12-04T00:00:00.000Z',
    },
  ],
}

describe('FeedsView 静态结构（?raw）', () => {
  it('标题与产品约束文案：前沿 / 原文摘要 / 原链接', () => {
    expect(source).toContain('class="feeds-view" aria-label="前沿"')
    expect(source).toContain('<h2>前沿</h2>')
    expect(source).toContain('标题与摘要取自订阅源原文')
    expect(source).toContain('每条可点回原链接核对')
    // 禁止在页面里另写一套时间解析（唯一入口是 utils/time.ts）
    expect(source).toContain('fmtUtcShort')
  })

  it('条目链接新标签打开且隔离 opener', () => {
    expect(source).toContain('target="_blank"')
    expect(source).toContain('rel="noopener noreferrer"')
  })

  it('missing 不是错误态：空态文案与错误态分开', () => {
    expect(source).toContain(`digest.status === 'missing'`)
    expect(source).toContain('今日汇总还没生成')
    expect(source).toContain('加载失败')
    expect(source).not.toContain('v-html')
  })
})

describe('FeedsView 挂载', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('初始加载态', () => {
    getFeedDigest.mockReturnValue(new Promise(() => {}))
    const wrapper = mount(FeedsView)
    expect(wrapper.text()).toContain('正在加载今日汇总')
  })

  it('今日未生成 → 空态（不是「加载失败」）', async () => {
    getFeedDigest.mockResolvedValue({
      date: '2026-12-05',
      status: 'missing',
      generatedAt: null,
      sources: [],
      items: [],
    })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('今日汇总还没生成')
    expect(wrapper.text()).not.toContain('加载失败')
    expect(wrapper.findAll('.feed-item')).toHaveLength(0)
  })

  it('正常态：标题是新标签原链接、摘要与来源可见；失败源横幅同时出现', async () => {
    getFeedDigest.mockResolvedValue(readyDigest)
    const wrapper = mount(FeedsView)
    await flushPromises()

    const link = wrapper.get('a.feed-item-title')
    expect(link.text()).toBe('A paper title')
    expect(link.attributes('href')).toBe('https://arxiv.org/abs/2412.00001')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('源数据自带的摘要。')
    expect(wrapper.text()).toContain('arXiv cs.CL')

    // 失败源：横幅必须列名字 + 原因，且列表照常渲染
    expect(wrapper.get('.feeds-banner').text()).toContain('1 个源抓取失败')
    expect(wrapper.get('.feeds-banner').text()).toContain('量子位')
    expect(wrapper.get('.feeds-banner').text()).toContain('HTTP 500')
    expect(wrapper.findAll('.feed-item')).toHaveLength(1)
    expect(wrapper.get('.feeds-footer').text()).toContain('1/2 个源成功')
  })

  it('已生成但零条目 → 空态；不把「0 条」渲染成失败', async () => {
    getFeedDigest.mockResolvedValue({ ...readyDigest, items: [] })
    const wrapper = mount(FeedsView)
    await flushPromises()

    expect(wrapper.text()).toContain('今日汇总已生成，但没有任何新条目')
    expect(wrapper.text()).not.toContain('加载失败')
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
    expect(wrapper.find('a.feed-item-title').exists()).toBe(true)
    expect(getFeedDigest).toHaveBeenCalledTimes(2)
  })
})

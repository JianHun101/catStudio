import { describe, it, expect } from 'vitest'
import {
  AgentConfigSchema,
  AgentCreateSchema,
  AgentUpdateSchema,
  SessionCreateSchema,
  SessionUpdateSchema,
  MessageSendSchema,
  EmbeddingConfigSchema,
  FeedItemSchema,
  FeedSourceStatusSchema,
  FeedDigestSchema,
} from './schemas.js'

// ─── AgentConfigSchema ─────────────────────────────

describe('AgentConfigSchema', () => {
  const validAgent = {
    id: 'agent-1',
    name: '店长阿暹',
    avatar: '🐱',
    systemPrompt: '你是一只暹罗猫',
    llmProvider: 'deepseek',
    llmModel: 'deepseek-v4-pro',
    llmApiKey: 'sk-test',
    llmBaseUrl: 'https://api.deepseek.com',
  }

  it('accepts a fully valid agent config', () => {
    const result = AgentConfigSchema.safeParse(validAgent)
    expect(result.success).toBe(true)
  })

  it('accepts agent without optional baseUrl', () => {
    const { llmBaseUrl, ...withoutUrl } = validAgent
    const result = AgentConfigSchema.safeParse(withoutUrl)
    expect(result.success).toBe(true)
  })

  it('rejects empty name', () => {
    const result = AgentConfigSchema.safeParse({ ...validAgent, name: '' })
    expect(result.success).toBe(false)
  })

  it('rejects missing required fields', () => {
    const result = AgentConfigSchema.safeParse({})
    expect(result.success).toBe(false)
  })
})

// ─── AgentCreateSchema ─────────────────────────────

describe('AgentCreateSchema', () => {
  const validCreate = {
    name: '新猫',
    avatar: '😺',
    systemPrompt: '你是一只新来的猫',
    llmProvider: 'deepseek',
    llmModel: 'deepseek-v4-pro',
    llmApiKey: 'sk-test',
  }

  it('accepts valid create input', () => {
    const result = AgentCreateSchema.safeParse(validCreate)
    expect(result.success).toBe(true)
  })

  it('does not require id (omitted)', () => {
    // AgentCreateSchema omits id, so passing it should still work
    // (zod strips extra fields by default... let's check)
    const withId = { ...validCreate, id: 'some-id' }
    const result = AgentCreateSchema.safeParse(withId)
    // Zod .omit removes the field from the schema, extra keys are stripped silently
    expect(result.success).toBe(true)
  })

  it('rejects empty name', () => {
    const result = AgentCreateSchema.safeParse({ ...validCreate, name: '' })
    expect(result.success).toBe(false)
  })
})

// ─── AgentUpdateSchema ─────────────────────────────

describe('AgentUpdateSchema', () => {
  it('accepts partial update (single field)', () => {
    const result = AgentUpdateSchema.safeParse({ name: '新名字' })
    expect(result.success).toBe(true)
  })

  it('accepts empty object (all fields optional；empty-body 400 是路由职责)', () => {
    const result = AgentUpdateSchema.safeParse({})
    expect(result.success).toBe(true)
  })

  it('accepts llmEnvExtra (PATCH 独有字段)', () => {
    const result = AgentUpdateSchema.safeParse({
      llmEnvExtra: '{"HTTPS_PROXY":"http://127.0.0.1:7897"}',
    })
    expect(result.success).toBe(true)
  })

  it('rejects empty name', () => {
    const result = AgentUpdateSchema.safeParse({ name: '' })
    expect(result.success).toBe(false)
  })

  it('rejects llmMaxTokens = 0', () => {
    const result = AgentUpdateSchema.safeParse({ llmMaxTokens: 0 })
    expect(result.success).toBe(false)
  })

  it('rejects invalid effortLevel enum', () => {
    const result = AgentUpdateSchema.safeParse({ effortLevel: 'ultra' })
    expect(result.success).toBe(false)
  })

  it('strips unknown fields (对齐 POST 的 strip 语义)', () => {
    const result = AgentUpdateSchema.safeParse({ name: 'ok', unknownField: 'x' })
    expect(result.success).toBe(true)
    if (result.success) {
      expect('unknownField' in result.data).toBe(false)
    }
  })
})

// ─── SessionCreateSchema ───────────────────────────

describe('SessionCreateSchema', () => {
  it('accepts valid session create', () => {
    const result = SessionCreateSchema.safeParse({
      title: '测试会话',
      agentIds: ['agent-1', 'agent-2'],
    })
    expect(result.success).toBe(true)
  })

  it('accepts single agent', () => {
    const result = SessionCreateSchema.safeParse({
      title: '单猫会话',
      agentIds: ['agent-1'],
    })
    expect(result.success).toBe(true)
  })

  it('rejects empty title', () => {
    const result = SessionCreateSchema.safeParse({
      title: '',
      agentIds: ['agent-1'],
    })
    expect(result.success).toBe(false)
  })

  it('rejects title over 100 chars', () => {
    const result = SessionCreateSchema.safeParse({
      title: 'x'.repeat(101),
      agentIds: ['agent-1'],
    })
    expect(result.success).toBe(false)
  })

  it('rejects empty agentIds array', () => {
    const result = SessionCreateSchema.safeParse({
      title: '测试',
      agentIds: [],
    })
    expect(result.success).toBe(false)
  })

  it('rejects missing agentIds', () => {
    const result = SessionCreateSchema.safeParse({
      title: '测试',
    })
    expect(result.success).toBe(false)
  })
})

// ─── SessionUpdateSchema ───────────────────────────

describe('SessionUpdateSchema', () => {
  it('保留 groupId（Zod 默认剥未知键，剥了就是 200 但没动）', () => {
    const parsed = SessionUpdateSchema.parse({ groupId: 'g-1' })
    expect(parsed.groupId).toBe('g-1')
  })

  it('groupId: null 与缺省可区分', () => {
    const cleared = SessionUpdateSchema.parse({ groupId: null })
    expect(cleared.groupId).toBeNull()
    expect('groupId' in cleared).toBe(true)

    const untouched = SessionUpdateSchema.parse({})
    expect('groupId' in untouched).toBe(false)
  })

  it('rejects empty groupId', () => {
    expect(SessionUpdateSchema.safeParse({ groupId: '' }).success).toBe(false)
  })
})

// ─── MessageSendSchema ─────────────────────────────

describe('MessageSendSchema', () => {
  it('accepts valid message', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
      content: '你好',
      mentions: ['店长阿暹'],
    })
    expect(result.success).toBe(true)
  })

  it('defaults mentions to empty array', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
      content: '你好',
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.mentions).toEqual([])
    }
  })

  it('rejects empty content', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
      content: '',
    })
    expect(result.success).toBe(false)
  })

  it('rejects missing content', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
    })
    expect(result.success).toBe(false)
  })

  it('accepts images (base64 dataURL array)', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
      content: '看看这张图',
      images: ['data:image/png;base64,xxx'],
    })
    expect(result.success).toBe(true)
  })

  it('accepts any number of images (4-image cap enforced by server runtime guard)', () => {
    const result = MessageSendSchema.safeParse({
      sessionId: 'session-1',
      content: '图',
      images: Array(5).fill('data:image/png;base64,xxx'),
    })
    expect(result.success).toBe(true)
  })
})

// ─── EmbeddingConfigSchema ─────────────────────────

describe('EmbeddingConfigSchema', () => {
  it('accepts valid embedding config', () => {
    const result = EmbeddingConfigSchema.safeParse({
      provider: 'huggingface',
      model: 'bge-small-zh-v1.5',
      apiKey: 'hf-test',
    })
    expect(result.success).toBe(true)
  })

  it('accepts optional baseUrl', () => {
    const result = EmbeddingConfigSchema.safeParse({
      provider: 'huggingface',
      model: 'bge-small-zh-v1.5',
      apiKey: 'hf-test',
      baseUrl: 'https://hf-mirror.com',
    })
    expect(result.success).toBe(true)
  })

  it('rejects missing provider', () => {
    const result = EmbeddingConfigSchema.safeParse({
      model: 'test',
      apiKey: 'key',
    })
    expect(result.success).toBe(false)
  })
})

// ─── 前沿每日汇总（FD-1 / FD-2）──────────────────

describe('FeedDigestSchema', () => {
  const ready = {
    date: '2026-12-05',
    status: 'ready',
    generatedAt: '2026-12-05T02:00:00.000Z',
    disabledCount: 1,
    sources: [
      {
        id: 'arxiv-cl',
        name: 'arXiv cs.CL',
        ok: true,
        itemCount: 12,
        skippedCount: 2,
        stale: false,
        via: 'direct',
        error: null,
      },
      {
        id: 'qbitai',
        name: '量子位',
        ok: false,
        itemCount: 0,
        skippedCount: 0,
        stale: false,
        via: null,
        error: 'HTTP 500',
      },
    ],
    items: [
      {
        id: 1,
        sourceId: 'arxiv-cl',
        sourceName: 'arXiv cs.CL',
        title: 'A paper',
        url: 'https://arxiv.org/abs/2412.00001',
        summary: '摘要',
        summaryStatus: 'ready',
        publishedAt: '2026-12-04T00:00:00.000Z',
        heat: { points: 1580, comments: 1056 },
      },
    ],
  }

  it('accepts a ready digest with per-source status and heat', () => {
    expect(FeedDigestSchema.safeParse(ready).success).toBe(true)
  })

  it('accepts the missing state (generatedAt null / empty arrays) — 未生成不是 404', () => {
    const missing = {
      date: '2026-12-05',
      status: 'missing',
      generatedAt: null,
      disabledCount: 1,
      sources: [],
      items: [],
    }
    expect(FeedDigestSchema.safeParse(missing).success).toBe(true)
  })

  it('新字段缺省时由 default 补齐（老快照 / 老测试向后兼容）', () => {
    const parsed = FeedDigestSchema.parse({
      date: '2026-12-05',
      status: 'missing',
      generatedAt: null,
      sources: [{ id: 'a', name: 'A', ok: true, itemCount: 0, error: null }],
      items: [
        {
          id: 1,
          sourceId: 'a',
          sourceName: 'A',
          title: 't',
          url: 'https://e.com/a',
          summary: null,
          summaryStatus: 'pending',
          publishedAt: '2026-12-04T00:00:00.000Z',
          heat: null,
        },
      ],
    })
    expect(parsed.disabledCount).toBe(0)
    expect(parsed.sources[0]).toMatchObject({ skippedCount: 0, stale: false, via: null })
  })

  it('rejects a malformed date / unknown status', () => {
    expect(FeedDigestSchema.safeParse({ ...ready, date: '2026-12-5' }).success).toBe(false)
    expect(FeedDigestSchema.safeParse({ ...ready, status: 'pending' }).success).toBe(false)
  })

  it('rejects a non-URL item link（原链接是承重字段，不能是空串/相对路径）', () => {
    const [item] = ready.items
    expect(FeedItemSchema.safeParse({ ...item, url: '/relative/path' }).success).toBe(false)
    // zod 的 `.url()` 放行 ftp；原链接契约只收 http(s)
    expect(FeedItemSchema.safeParse({ ...item, url: 'ftp://example.com/a' }).success).toBe(false)
  })

  it('ready ⇒ generatedAt 非空；missing ⇒ generatedAt 为 null（P3-9 契约层兜底）', () => {
    expect(FeedDigestSchema.safeParse({ ...ready, generatedAt: null }).success).toBe(false)
    expect(
      FeedDigestSchema.safeParse({
        date: '2026-12-05',
        status: 'missing',
        generatedAt: '2026-12-05T02:00:00.000Z',
        disabledCount: 0,
        sources: [],
        items: [],
      }).success
    ).toBe(false)
  })

  it('ok:true ⇒ error 必须为 null（失败原因与成功态不能混用）', () => {
    expect(
      FeedSourceStatusSchema.safeParse({
        id: 'x',
        name: 'X',
        ok: true,
        itemCount: 1,
        skippedCount: 0,
        stale: false,
        via: 'direct',
        error: 'should be null',
      }).success
    ).toBe(false)
  })

  it('rejects a source status with negative itemCount / skippedCount', () => {
    for (const patch of [{ itemCount: -1 }, { skippedCount: -1 }]) {
      expect(
        FeedSourceStatusSchema.safeParse({
          id: 'x',
          name: 'X',
          ok: true,
          itemCount: 0,
          skippedCount: 0,
          stale: false,
          via: null,
          error: null,
          ...patch,
        }).success
      ).toBe(false)
    }
  })

  it('summary 与 summaryStatus 的联动：ready 必须非空，非 ready 必须 null', () => {
    const [item] = ready.items
    expect(FeedItemSchema.safeParse({ ...item, summary: null }).success).toBe(false)
    expect(FeedItemSchema.safeParse({ ...item, summary: '   ' }).success).toBe(false)
    for (const status of ['pending', 'failed', 'empty'] as const) {
      expect(
        FeedItemSchema.safeParse({ ...item, summaryStatus: status, summary: null }).success
      ).toBe(true)
      expect(
        FeedItemSchema.safeParse({ ...item, summaryStatus: status, summary: '不该有值' }).success
      ).toBe(false)
    }
  })
})

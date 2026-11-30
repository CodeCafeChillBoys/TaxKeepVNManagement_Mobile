jest.mock('react-native', () => ({
  Platform: {
    OS: 'web',
    select: jest.fn((dict: Record<string, unknown>) => dict.web ?? dict.default),
  },
}));

jest.mock('./apiClient', () => ({
  apiClient: {
    defaults: { baseURL: 'http://localhost:5000' },
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
  },
  storageHelper: {
    getItem: jest.fn().mockResolvedValue('jwt-token-test'),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}));

import { apiClient } from './apiClient';
import { taxChatApi } from './taxChatApi';

describe('taxChatApi', () => {
  const mockGet = apiClient.get as jest.Mock;
  const mockPost = apiClient.post as jest.Mock;
  const mockPatch = apiClient.patch as jest.Mock;
  const mockDelete = apiClient.delete as jest.Mock;
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('ask calls POST /api/v1/tax-chat with question, session_id, and tax_year', async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          session_id: '550e8400-e29b-41d4-a716-446655440000',
          question: 'Giảm trừ 2026?',
          answer: '15,5 triệu/tháng cho bản thân.',
        },
      },
    });

    const res = await taxChatApi.ask({
      question: 'Giảm trừ 2026?',
      session_id: null,
      tax_year: 2026,
    });

    expect(mockPost).toHaveBeenCalledWith(
      '/api/v1/tax-chat',
      { question: 'Giảm trừ 2026?', session_id: null, tax_year: 2026 },
      { timeout: 90_000 }
    );
    expect(res.answer).toBe('15,5 triệu/tháng cho bản thân.');
  });

  it('streamAsk parses SSE start, chunk, and done events in real time', async () => {
    const ssePayload =
      'data: {"event": "start", "session_id": "550e8400-e29b-41d4-a716-446655440000"}\n\n' +
      'data: {"event": "chunk", "text": "Bản thân: 15,5 triệu"}\n\n' +
      'data: {"event": "chunk", "text": " / NPT: 6,2 triệu."}\n\n' +
      'data: {"event": "done", "session_id": "550e8400-e29b-41d4-a716-446655440000"}\n\n';

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: null,
      text: jest.fn().mockResolvedValue(ssePayload),
    } as unknown as Response);

    const chunks: string[] = [];
    let startedSid = '';
    let doneSid: string | null = null;

    const result = await taxChatApi.streamAsk(
      { question: 'Mức giảm trừ 2026?', tax_year: 2026 },
      {
        onStart: (sid) => {
          startedSid = sid;
        },
        onChunk: (chunk) => {
          chunks.push(chunk);
        },
        onDone: (sid) => {
          doneSid = sid;
        },
      }
    );

    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:5000/api/v1/tax-chat/stream',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Accept: 'text/event-stream',
          Authorization: 'Bearer jwt-token-test',
        }),
      })
    );
    expect(startedSid).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(doneSid).toBe('550e8400-e29b-41d4-a716-446655440000');
    expect(chunks).toEqual(['Bản thân: 15,5 triệu', ' / NPT: 6,2 triệu.']);
    expect(result).toEqual({
      session_id: '550e8400-e29b-41d4-a716-446655440000',
      answer: 'Bản thân: 15,5 triệu / NPT: 6,2 triệu.',
    });
  });

  it('streamAsk falls back to POST /api/v1/tax-chat when SSE transport fails before any chunk', async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new TypeError('Failed to fetch stream'));
    mockPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          session_id: '550e8400-e29b-41d4-a716-446655440099',
          question: 'Fallback test',
          answer: 'Câu trả lời từ fallback.',
        },
      },
    });

    const result = await taxChatApi.streamAsk({ question: 'Fallback test' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(result.answer).toBe('Câu trả lời từ fallback.');
  });

  it('streamAsk throws HTTP 503 error directly without duplicate fallback call', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: jest.fn().mockResolvedValue(
        JSON.stringify({ message: 'Không thể kết nối tới Tax AI Service.' })
      ),
    } as unknown as Response);

    await expect(taxChatApi.streamAsk({ question: 'Test 503' })).rejects.toMatchObject({
      response: { status: 503 },
    });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('getSessions supports pagination with limit and skip', async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          {
            id: 'sess-1',
            user_id: 'user-1',
            title: 'Hỏi về thuế TNCN 2026',
            tax_year: 2026,
            created_at: '2026-11-25T10:00:00Z',
            updated_at: '2026-11-25T10:05:00Z',
          },
        ],
      },
    });

    const sessions = await taxChatApi.getSessions({ limit: 20, skip: 40 });
    expect(mockGet).toHaveBeenCalledWith('/api/v1/tax-chat/sessions', {
      params: { limit: 20, skip: 40 },
    });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].tax_year).toBe(2026);
  });

  it('getMessages returns messages including rating and feedback_comment', async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          {
            id: 'msg-1',
            session_id: 'sess-1',
            role: 'assistant',
            content: 'Nội dung tư vấn',
            rating: 'like',
            feedback_comment: null,
            created_at: '2026-11-25T10:05:00Z',
          },
        ],
      },
    });

    const msgs = await taxChatApi.getMessages('sess-1');
    expect(mockGet).toHaveBeenCalledWith('/api/v1/tax-chat/sessions/sess-1/messages');
    expect(msgs[0].rating).toBe('like');
  });

  it('updateSessionTitle calls PATCH /api/v1/tax-chat/sessions/{id}', async () => {
    mockPatch.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          id: 'sess-1',
          user_id: 'user-1',
          title: 'Quyết toán năm 2026',
          created_at: '2026-11-25T10:00:00Z',
          updated_at: '2026-11-25T10:10:00Z',
        },
      },
    });

    const updated = await taxChatApi.updateSessionTitle('sess-1', '  Quyết toán năm 2026  ');
    expect(mockPatch).toHaveBeenCalledWith('/api/v1/tax-chat/sessions/sess-1', {
      title: 'Quyết toán năm 2026',
    });
    expect(updated.title).toBe('Quyết toán năm 2026');
  });

  it('deleteSession calls DELETE /api/v1/tax-chat/sessions/{id}', async () => {
    mockDelete.mockResolvedValueOnce({ data: { success: true } });
    await taxChatApi.deleteSession('sess-1');
    expect(mockDelete).toHaveBeenCalledWith('/api/v1/tax-chat/sessions/sess-1');
  });

  it('calculateTax calls POST /api/v1/tax-chat/calculate-tax and returns deterministic PIT breakdown', async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          tax_year: 2026,
          monthly_salary: 30_000_000,
          ot_salary: 0,
          ot_exempt_amount: 0,
          total_income: 30_000_000,
          insurance_deduction: 3_150_000,
          personal_deduction: 15_500_000,
          dependents_count: 1,
          dependents_deduction: 6_200_000,
          other_deductions: 0,
          total_deductions: 24_850_000,
          assessable_income: 5_150_000,
          bracket_details: [
            {
              bracket: 1,
              range: '',
              rate: 0,
              taxable_amount: 5_150_000,
              tax_amount: 257_500,
            },
          ],
          total_tax: 257_500,
          net_income: 26_592_500,
        },
      },
    });

    const calc = await taxChatApi.calculateTax({
      monthly_salary: 30_000_000,
      dependents_count: 1,
      tax_year: 2026,
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/tax-chat/calculate-tax', {
      monthly_salary: 30_000_000,
      dependents_count: 1,
      tax_year: 2026,
    });
    expect(calc.total_tax).toBe(257_500);
    expect(calc.net_income).toBe(26_592_500);
  });

  it('submitFeedback calls POST /api/v1/tax-chat/messages/{id}/feedback', async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          message: 'Cảm ơn bạn đã gửi đánh giá cho câu trả lời của AI.',
          message_id: '550e8400-e29b-41d4-a716-446655440011',
          rating: 'dislike',
          feedback_text: 'Thiếu trích dẫn căn cứ pháp lý',
        },
      },
    });

    const fb = await taxChatApi.submitFeedback('550e8400-e29b-41d4-a716-446655440011', {
      rating: 'dislike',
      feedback_text: '  Thiếu trích dẫn căn cứ pháp lý  ',
    });

    expect(mockPost).toHaveBeenCalledWith(
      '/api/v1/tax-chat/messages/550e8400-e29b-41d4-a716-446655440011/feedback',
      {
        rating: 'dislike',
        feedback_text: 'Thiếu trích dẫn căn cứ pháp lý',
      }
    );
    expect(fb.rating).toBe('dislike');
  });
});

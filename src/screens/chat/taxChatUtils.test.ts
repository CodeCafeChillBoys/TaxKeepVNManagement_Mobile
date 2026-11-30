import {
  chatErrorMessage,
  formatChatTime,
  formatCurrencyVnd,
  formatNumberInput,
  isUuid,
  parseNumberInput,
  parseSseChunkBuffer,
  resolveBracketDisplay,
} from './taxChatUtils';

describe('chatErrorMessage', () => {
  it('timeout → báo AI trả lời quá lâu', () => {
    expect(chatErrorMessage({ code: 'ECONNABORTED' })).toBe('AI trả lời quá lâu. Vui lòng thử lại.');
  });

  it('AbortError → trả về chuỗi rỗng (người dùng chủ động dừng stream)', () => {
    expect(chatErrorMessage({ name: 'AbortError' })).toBe('');
  });

  it('503 từ BE (AI Service lỗi) → báo AI tạm không khả dụng', () => {
    expect(
      chatErrorMessage({
        response: { status: 503, data: { message: 'Không thể kết nối tới Tax AI Service.' } },
      })
    ).toBe('Trợ lý AI tạm thời không khả dụng. Vui lòng thử lại sau.');
  });

  it('403 từ BE (IDOR protection) → báo không có quyền truy cập', () => {
    expect(chatErrorMessage({ response: { status: 403, data: {} } })).toBe(
      'Bạn không có quyền truy cập hoặc thao tác trên cuộc trò chuyện này.'
    );
    expect(
      chatErrorMessage({
        response: { status: 403, data: { message: 'Bạn không có quyền xóa phiên trò chuyện này.' } },
      })
    ).toBe('Bạn không có quyền xóa phiên trò chuyện này.');
  });

  it('404 từ BE → báo không tìm thấy phiên hoặc tin nhắn', () => {
    expect(chatErrorMessage({ response: { status: 404, data: {} } })).toBe(
      'Không tìm thấy phiên trò chuyện hoặc tin nhắn.'
    );
  });

  it('không có response (mất mạng) → báo kiểm tra mạng', () => {
    expect(chatErrorMessage(new Error('Network Error'))).toBe(
      'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'
    );
  });

  it('lỗi khác → dùng message của BE, thiếu thì câu mặc định', () => {
    expect(chatErrorMessage({ response: { status: 400, data: { message: 'Câu hỏi trống' } } })).toBe(
      'Câu hỏi trống'
    );
    expect(chatErrorMessage({ response: { status: 500 } })).toBe(
      'Không gửi được câu hỏi. Vui lòng thử lại.'
    );
  });
});

describe('parseSseChunkBuffer', () => {
  it('tách chuẩn các frame start, chunk, done và giữ lại phần chưa hoàn chỉnh', () => {
    const packet1 =
      'data: {"event": "start", "session_id": "11111111-2222-3333-4444-555555555555"}\n\n' +
      'data: {"event": "chunk", "text": "Mức giảm trừ "}\n\n' +
      'data: {"event": "chunk", "text": "năm 2026';

    const first = parseSseChunkBuffer(packet1);
    expect(first.events).toEqual([
      { event: 'start', session_id: '11111111-2222-3333-4444-555555555555' },
      { event: 'chunk', text: 'Mức giảm trừ ' },
    ]);
    expect(first.remainder).toBe('data: {"event": "chunk", "text": "năm 2026');

    const packet2 =
      first.remainder +
      ' là 15,5 triệu/tháng."}\r\n\r\n' +
      'data: {"event": "done", "session_id": "11111111-2222-3333-4444-555555555555"}\r\n\r\n';

    const second = parseSseChunkBuffer(packet2);
    expect(second.events).toEqual([
      { event: 'chunk', text: 'năm 2026 là 15,5 triệu/tháng.' },
      { event: 'done', session_id: '11111111-2222-3333-4444-555555555555' },
    ]);
    expect(second.remainder).toBe('');
  });
});

describe('resolveBracketDisplay', () => {
  it('ưu tiên range_desc và tax_rate_percent từ AI Service', () => {
    expect(
      resolveBracketDisplay(
        {
          bracket: 1,
          range_desc: 'Đến 10 triệu',
          tax_rate_percent: 5,
          taxable_amount: 10_000_000,
          tax_amount: 500_000,
        },
        2026
      )
    ).toEqual({ label: 'Đến 10 triệu', ratePercent: 5 });
  });

  it('tự suy luận đúng nhãn bậc & thuế suất khi BE trả range rỗng và rate = 0', () => {
    expect(
      resolveBracketDisplay(
        {
          bracket: 2,
          range: '',
          rate: 0,
          taxable_amount: 5_000_000,
          tax_amount: 500_000,
        },
        2026
      )
    ).toEqual({ label: 'Trên 10 đến 30 triệu', ratePercent: 10 });

    expect(
      resolveBracketDisplay(
        {
          bracket: 3,
          range: '',
          rate: 0,
          taxable_amount: 4_000_000,
          tax_amount: 600_000,
        },
        2025
      )
    ).toEqual({ label: 'Trên 10 đến 18 triệu', ratePercent: 15 });
  });
});

describe('isUuid & number formatters', () => {
  it('kiểm tra UUID hợp lệ để gửi feedback', () => {
    expect(isUuid('a1b2c3d4-e5f6-4789-abcd-ef0123456789')).toBe(true);
    expect(isUuid('stream-ai-1733000000')).toBe(false);
    expect(isUuid('')).toBe(false);
  });

  it('định dạng và parse số tiền lương chính xác', () => {
    const formatted = formatNumberInput('30000000');
    expect(parseNumberInput(formatted)).toBe(30_000_000);
    expect(formatCurrencyVnd(1_550_000)).toContain('đ');
  });
});

describe('formatChatTime', () => {
  const local = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  it('chuỗi không múi giờ được hiểu là UTC', () => {
    expect(formatChatTime('2026-10-23T03:05:00')).toBe(local('2026-10-23T03:05:00Z'));
  });

  it('chuỗi đã có múi giờ giữ nguyên', () => {
    expect(formatChatTime('2026-10-23T10:05:00+07:00')).toBe(local('2026-10-23T10:05:00+07:00'));
  });

  it('chuỗi lỗi → rỗng', () => {
    expect(formatChatTime('abc')).toBe('');
  });
});

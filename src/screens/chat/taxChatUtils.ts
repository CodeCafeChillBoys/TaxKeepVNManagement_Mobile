import type { TaxBracketDetail, TaxChatStreamEvent } from '../../types/taxChat';

/** Câu hỏi gợi ý khi mở phiên chat mới (tận dụng Redis FAQ Cache & TaxCalculator) */
export const SUGGESTED_QUESTIONS = [
  'Mức giảm trừ gia cảnh năm 2026 là bao nhiêu?',
  'Lương 30 triệu/tháng, 1 người phụ thuộc thì đóng thuế TNCN bao nhiêu?',
  'Những ai phải tự quyết toán thuế TNCN?',
  'Tiền làm thêm giờ có bị tính thuế không?',
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BRACKETS_2026: Record<number, { label: string; ratePercent: number }> = {
  1: { label: 'Đến 10 triệu', ratePercent: 5 },
  2: { label: 'Trên 10 đến 30 triệu', ratePercent: 10 },
  3: { label: 'Trên 30 đến 50 triệu', ratePercent: 20 },
  4: { label: 'Trên 50 đến 80 triệu', ratePercent: 30 },
  5: { label: 'Trên 80 triệu', ratePercent: 35 },
};

const BRACKETS_PRE_2026: Record<number, { label: string; ratePercent: number }> = {
  1: { label: 'Đến 5 triệu', ratePercent: 5 },
  2: { label: 'Trên 5 đến 10 triệu', ratePercent: 10 },
  3: { label: 'Trên 10 đến 18 triệu', ratePercent: 15 },
  4: { label: 'Trên 18 đến 32 triệu', ratePercent: 20 },
  5: { label: 'Trên 32 đến 52 triệu', ratePercent: 25 },
  6: { label: 'Trên 52 đến 80 triệu', ratePercent: 30 },
  7: { label: 'Trên 80 triệu', ratePercent: 35 },
};

export function isUuid(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return false;
  return UUID_REGEX.test(value.trim());
}

/**
 * Tách bộ đệm Server-Sent Events (SSE) thành danh sách sự kiện JSON đã hoàn chỉnh
 * và phần chuỗi dư chưa kết thúc bằng dấu xuống dòng kép (\n\n).
 */
export function parseSseChunkBuffer(buffer: string): {
  events: TaxChatStreamEvent[];
  remainder: string;
} {
  if (!buffer) return { events: [], remainder: '' };

  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: TaxChatStreamEvent[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock.split('\n');
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;

    const jsonStr = dataLines.join('\n').trim();
    if (!jsonStr || jsonStr === '[DONE]') continue;

    try {
      const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
      if (parsed.event === 'start' && typeof parsed.session_id === 'string') {
        events.push({ event: 'start', session_id: parsed.session_id });
      } else if (parsed.event === 'chunk' && typeof parsed.text === 'string') {
        events.push({ event: 'chunk', text: parsed.text });
      } else if (parsed.event === 'done' && typeof parsed.session_id === 'string') {
        events.push({ event: 'done', session_id: parsed.session_id });
      }
    } catch {
      // Bỏ qua frame không đúng định dạng JSON
    }
  }

  return { events, remainder };
}

/**
 * Chuẩn hóa nhãn khoảng thu nhập và thuế suất (%) của từng bậc thuế
 * (tương thích cả field BE 'range'/'rate' lẫn AI Service 'range_desc'/'tax_rate_percent').
 */
export function resolveBracketDisplay(
  item: TaxBracketDetail,
  taxYear = 2026
): { label: string; ratePercent: number } {
  const table = taxYear >= 2026 ? BRACKETS_2026 : BRACKETS_PRE_2026;
  const fallback = table[item.bracket] || { label: `Bậc ${item.bracket}`, ratePercent: 0 };

  const rawLabel = (item.range_desc || item.range || '').trim();
  const label = rawLabel || fallback.label;

  let ratePercent = 0;
  if (typeof item.tax_rate_percent === 'number' && item.tax_rate_percent > 0) {
    ratePercent = Math.round(item.tax_rate_percent);
  } else if (typeof item.rate === 'number' && item.rate > 0) {
    ratePercent = item.rate <= 1 ? Math.round(item.rate * 100) : Math.round(item.rate);
  } else if (item.taxable_amount > 0 && item.tax_amount > 0) {
    ratePercent = Math.round((item.tax_amount / item.taxable_amount) * 100);
  } else {
    ratePercent = fallback.ratePercent;
  }

  return { label, ratePercent };
}

export function formatCurrencyVnd(amount?: number | null): string {
  if (amount === undefined || amount === null || Number.isNaN(amount)) return '0 đ';
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`;
}

export function formatNumberInput(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return Number(digits).toLocaleString('vi-VN');
}

export function parseNumberInput(formatted: string): number {
  const digits = formatted.replace(/\D/g, '');
  if (!digits) return 0;
  return Number(digits);
}

/** Lỗi gọi chat → câu dễ hiểu cho người dùng (BE trả 503 khi AI Service lỗi / không chạy, 403 khi vi phạm IDOR). */
export function chatErrorMessage(err: unknown): string {
  const e = err as {
    code?: string;
    name?: string;
    message?: string;
    response?: { status?: number; data?: { message?: string; detail?: string } };
  };
  if (e?.name === 'AbortError' || e?.code === 'ERR_CANCELED') {
    return '';
  }
  if (e?.code === 'ECONNABORTED') return 'AI trả lời quá lâu. Vui lòng thử lại.';
  const status = e?.response?.status;
  if (status === 503) return 'Trợ lý AI tạm thời không khả dụng. Vui lòng thử lại sau.';
  if (status === 403) {
    return (
      e.response?.data?.message ||
      'Bạn không có quyền truy cập hoặc thao tác trên cuộc trò chuyện này.'
    );
  }
  if (status === 404) {
    return e.response?.data?.message || 'Không tìm thấy phiên trò chuyện hoặc tin nhắn.';
  }
  if (!e?.response) return 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.';
  return e.response.data?.message || 'Không gửi được câu hỏi. Vui lòng thử lại.';
}

/** "23/10/2026 14:05" theo giờ máy; chuỗi lỗi → '' */
export function formatChatTime(iso: string): string {
  // shortcut: AI lưu now() của Postgres không kèm múi giờ, giả định DB chạy UTC → thêm 'Z'; DB đổi múi giờ thì giờ sẽ lệch
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

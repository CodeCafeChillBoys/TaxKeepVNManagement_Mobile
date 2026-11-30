import { Platform } from 'react-native';
import { apiClient, storageHelper } from './apiClient';
import type { ApiResponse } from './authApi';
import { parseSseChunkBuffer } from '../screens/chat/taxChatUtils';
import { emitQuotaExceeded, quotaErrorFrom } from '../utils/subscriptionQuota';
import { emitPermissionDenied, parseForbiddenError } from '../utils/permissionError';
import type {
  TaxCalculationRequest,
  TaxCalculationResponse,
  TaxChatAskRequest,
  TaxChatAskResponse,
  TaxChatFeedbackRequest,
  TaxChatFeedbackResponse,
  TaxChatMessage,
  TaxChatSession,
  TaxChatSessionsQuery,
  TaxChatStreamEvent,
} from '../types/taxChat';

const BASE = '/api/v1/tax-chat';
const ACCESS_TOKEN_KEY = 'taxkeep_access_token';
/** Gemini trả lời dài (từng bước + bảng) có thể mất 20–60s, timeout chung 15s là không đủ */
const ASK_TIMEOUT_MS = 90_000;

export interface TaxChatStreamHandlers {
  onStart?: (sessionId: string) => void;
  onChunk?: (chunkText: string, accumulatedText: string) => void;
  onDone?: (sessionId: string | null, fullText: string) => void;
}

function resolveStreamBaseUrl(): string {
  const clientBase = (apiClient as unknown as { defaults?: { baseURL?: string } })?.defaults
    ?.baseURL;
  if (typeof clientBase === 'string' && clientBase.trim()) {
    return clientBase.trim().replace(/\/+$/, '');
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const cfg = require('../constants/config') as { getLocalApiBaseUrl?: () => string };
    return (cfg.getLocalApiBaseUrl?.() || '').replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function buildStreamHttpError(status: number, rawBody: string): Error {
  let parsedData: Record<string, unknown> = {};
  try {
    parsedData = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  } catch {
    parsedData = rawBody ? { message: rawBody } : {};
  }

  const msg =
    (typeof parsedData.message === 'string' && parsedData.message) ||
    (typeof parsedData.detail === 'string' && parsedData.detail) ||
    `HTTP ${status}`;

  const err = new Error(msg) as Error & {
    response?: { status: number; data: Record<string, unknown> };
  };
  err.response = { status, data: parsedData };

  if (status === 403) {
    const forbidden = parseForbiddenError(err);
    if (forbidden) {
      err.message = forbidden.message;
      emitPermissionDenied(forbidden);
    }
  }

  const quotaErr = quotaErrorFrom(err);
  if (quotaErr) {
    emitQuotaExceeded(quotaErr);
  }

  return err;
}

function dispatchStreamEvents(
  events: TaxChatStreamEvent[],
  state: { sessionId: string | null; fullText: string; doneCalled: boolean },
  handlers?: TaxChatStreamHandlers
): void {
  for (const ev of events) {
    if (ev.event === 'start') {
      state.sessionId = ev.session_id;
      handlers?.onStart?.(ev.session_id);
    } else if (ev.event === 'chunk') {
      state.fullText += ev.text;
      handlers?.onChunk?.(ev.text, state.fullText);
    } else if (ev.event === 'done') {
      state.sessionId = ev.session_id || state.sessionId;
      state.doneCalled = true;
      handlers?.onDone?.(state.sessionId, state.fullText);
    }
  }
}

async function streamViaFetch(
  url: string,
  headers: Record<string, string>,
  payloadJson: string,
  handlers?: TaxChatStreamHandlers,
  signal?: AbortSignal
): Promise<{ session_id: string | null; answer: string }> {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: payloadJson,
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw buildStreamHttpError(response.status, errText);
  }

  const state = { sessionId: null as string | null, fullText: '', doneCalled: false };

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, remainder } = parseSseChunkBuffer(buffer);
      buffer = remainder;
      dispatchStreamEvents(events, state, handlers);
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const { events } = parseSseChunkBuffer(`${buffer}\n\n`);
      dispatchStreamEvents(events, state, handlers);
    }
  } else {
    const raw = await response.text();
    const { events } = parseSseChunkBuffer(`${raw}\n\n`);
    dispatchStreamEvents(events, state, handlers);
  }

  if (!state.doneCalled) {
    handlers?.onDone?.(state.sessionId, state.fullText);
  }

  return { session_id: state.sessionId, answer: state.fullText.trim() };
}

function streamViaXhr(
  url: string,
  headers: Record<string, string>,
  payloadJson: string,
  handlers?: TaxChatStreamHandlers,
  signal?: AbortSignal
): Promise<{ session_id: string | null; answer: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.timeout = ASK_TIMEOUT_MS;

    Object.entries(headers).forEach(([k, v]) => {
      xhr.setRequestHeader(k, v);
    });

    const state = { sessionId: null as string | null, fullText: '', doneCalled: false };
    let processedLength = 0;
    let sseRemainder = '';

    const consumeNewText = (flushAll = false) => {
      const responseText = xhr.responseText || '';
      if (responseText.length > processedLength) {
        sseRemainder += responseText.slice(processedLength);
        processedLength = responseText.length;
      }
      if (!sseRemainder) return;

      const input = flushAll ? `${sseRemainder}\n\n` : sseRemainder;
      const { events, remainder } = parseSseChunkBuffer(input);
      sseRemainder = flushAll ? '' : remainder;
      dispatchStreamEvents(events, state, handlers);
    };

    const handleAbort = () => {
      xhr.abort();
      const abortErr = new Error('Đã dừng câu trả lời.');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };

    if (signal) {
      if (signal.aborted) {
        handleAbort();
        return;
      }
      signal.addEventListener('abort', handleAbort, { once: true });
    }

    xhr.onprogress = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        consumeNewText(false);
      }
    };

    xhr.onload = () => {
      if (signal) signal.removeEventListener('abort', handleAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        consumeNewText(true);
        if (!state.doneCalled) {
          handlers?.onDone?.(state.sessionId, state.fullText);
        }
        resolve({ session_id: state.sessionId, answer: state.fullText.trim() });
      } else {
        reject(buildStreamHttpError(xhr.status, xhr.responseText || ''));
      }
    };

    xhr.onerror = () => {
      if (signal) signal.removeEventListener('abort', handleAbort);
      reject(new Error('Network Error'));
    };

    xhr.ontimeout = () => {
      if (signal) signal.removeEventListener('abort', handleAbort);
      const timeoutErr = new Error('Timeout') as Error & { code?: string };
      timeoutErr.code = 'ECONNABORTED';
      reject(timeoutErr);
    };

    xhr.send(payloadJson);
  });
}

export const taxChatApi = {
  /** POST /api/v1/tax-chat — hỏi AI chế độ tiêu chuẩn (có Redis FAQ Cache); truyền session_id để tiếp tục phiên */
  async ask(body: TaxChatAskRequest): Promise<TaxChatAskResponse> {
    const res = await apiClient.post<ApiResponse<TaxChatAskResponse>>(BASE, body, {
      timeout: ASK_TIMEOUT_MS,
    });
    if (!res.data?.data) throw new Error(res.data?.message || 'AI không trả về câu trả lời.');
    return res.data.data;
  },

  /**
   * POST /api/v1/tax-chat/stream — hỏi AI thời gian thực qua Server-Sent Events (SSE).
   * Tự động fallback sang POST /api/v1/tax-chat nếu kết nối trung gian chặn text/event-stream trước khi nhận chunk đầu tiên.
   */
  async streamAsk(
    body: TaxChatAskRequest,
    handlers?: TaxChatStreamHandlers,
    signal?: AbortSignal
  ): Promise<{ session_id: string | null; answer: string }> {
    const baseUrl = resolveStreamBaseUrl();
    const url = `${baseUrl}${BASE}/stream`;
    const token = await storageHelper.getItem(ACCESS_TOKEN_KEY);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const payloadJson = JSON.stringify(body);
    let receivedAnyChunk = false;

    const wrappedHandlers: TaxChatStreamHandlers = {
      onStart: handlers?.onStart,
      onChunk: (chunk, acc) => {
        receivedAnyChunk = true;
        handlers?.onChunk?.(chunk, acc);
      },
      onDone: handlers?.onDone,
    };

    try {
      const res =
        Platform.OS === 'web' || typeof XMLHttpRequest === 'undefined'
          ? await streamViaFetch(url, headers, payloadJson, wrappedHandlers, signal)
          : await streamViaXhr(url, headers, payloadJson, wrappedHandlers, signal);

      if (!res.answer && !signal?.aborted) {
        const fallback = await taxChatApi.ask(body);
        if (fallback.session_id) handlers?.onStart?.(fallback.session_id);
        if (fallback.answer) handlers?.onChunk?.(fallback.answer, fallback.answer);
        handlers?.onDone?.(fallback.session_id, fallback.answer);
        return { session_id: fallback.session_id, answer: fallback.answer };
      }

      return res;
    } catch (err: unknown) {
      const e = err as { name?: string; response?: { status?: number } };
      if (e?.name === 'AbortError' || signal?.aborted || receivedAnyChunk || e?.response?.status) {
        throw err;
      }
      // Dự phòng sang blocking endpoint nếu tầng mạng chặn SSE streaming
      const fallback = await taxChatApi.ask(body);
      if (fallback.session_id) handlers?.onStart?.(fallback.session_id);
      if (fallback.answer) handlers?.onChunk?.(fallback.answer, fallback.answer);
      handlers?.onDone?.(fallback.session_id, fallback.answer);
      return { session_id: fallback.session_id, answer: fallback.answer };
    }
  },

  /** GET /api/v1/tax-chat/sessions?limit={limit}&skip={skip} — danh sách phiên của user hiện tại (có phân trang) */
  async getSessions(query?: TaxChatSessionsQuery): Promise<TaxChatSession[]> {
    const params: Record<string, number> = {};
    if (query?.limit !== undefined) params.limit = query.limit;
    if (query?.skip !== undefined) params.skip = query.skip;

    const res = await apiClient.get<ApiResponse<TaxChatSession[]>>(
      `${BASE}/sessions`,
      Object.keys(params).length > 0 ? { params } : undefined
    );
    return res.data?.data ?? [];
  },

  /** GET /api/v1/tax-chat/sessions/{id}/messages — lịch sử tin nhắn (bảo vệ IDOR theo JWT userId) */
  async getMessages(sessionId: string): Promise<TaxChatMessage[]> {
    const res = await apiClient.get<ApiResponse<TaxChatMessage[]>>(
      `${BASE}/sessions/${sessionId}/messages`
    );
    return res.data?.data ?? [];
  },

  /** PATCH /api/v1/tax-chat/sessions/{id} — đổi tiêu đề phiên trò chuyện */
  async updateSessionTitle(sessionId: string, title: string): Promise<TaxChatSession> {
    const res = await apiClient.patch<ApiResponse<TaxChatSession>>(
      `${BASE}/sessions/${sessionId}`,
      { title: title.trim() }
    );
    if (!res.data?.data) {
      throw new Error(res.data?.message || 'Không thể cập nhật tiêu đề cuộc trò chuyện.');
    }
    return res.data.data;
  },

  /** DELETE /api/v1/tax-chat/sessions/{id} — xóa phiên trò chuyện (bảo vệ IDOR theo JWT userId) */
  async deleteSession(sessionId: string): Promise<void> {
    await apiClient.delete(`${BASE}/sessions/${sessionId}`);
  },

  /** POST /api/v1/tax-chat/calculate-tax — công cụ tính thuế TNCN chính xác (Luật mới 2026 & kỳ trước) */
  async calculateTax(body: TaxCalculationRequest): Promise<TaxCalculationResponse> {
    const res = await apiClient.post<ApiResponse<TaxCalculationResponse>>(
      `${BASE}/calculate-tax`,
      body
    );
    if (!res.data?.data) {
      throw new Error(res.data?.message || 'Không thể tính thuế TNCN lúc này.');
    }
    return res.data.data;
  },

  /** POST /api/v1/tax-chat/messages/{messageId}/feedback — gửi đánh giá hữu ích (like / dislike) & góp ý */
  async submitFeedback(
    messageId: string,
    body: TaxChatFeedbackRequest
  ): Promise<TaxChatFeedbackResponse> {
    const payload: TaxChatFeedbackRequest = {
      rating: body.rating,
      feedback_text: body.feedback_text?.trim() || undefined,
    };
    const res = await apiClient.post<ApiResponse<TaxChatFeedbackResponse>>(
      `${BASE}/messages/${messageId}/feedback`,
      payload
    );
    if (!res.data?.data) {
      throw new Error(res.data?.message || 'Không thể gửi đánh giá cho câu trả lời.');
    }
    return res.data.data;
  },
};

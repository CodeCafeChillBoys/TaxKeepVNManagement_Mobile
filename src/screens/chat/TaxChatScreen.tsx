import React, { useEffect, useRef, useState, useCallback, memo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import Markdown from 'react-native-markdown-display';
import { theme } from '../../constants/theme';
import { fonts } from '../../constants/fonts';
import { RootNavigationProp, RootStackParamList } from '../../navigation/types';
import { DrumHeader } from '../../components/brand/DrumHeader';
import { useToast } from '../../components/ui/Toast';
import { taxChatApi } from '../../api/taxChatApi';
import type {
  TaxCalculationResponse,
  TaxChatRating,
} from '../../types/taxChat';
import {
  chatErrorMessage,
  formatCurrencyVnd,
  formatNumberInput,
  isUuid,
  parseNumberInput,
  resolveBracketDisplay,
  SUGGESTED_QUESTIONS,
} from './taxChatUtils';

type ChatItem = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Đang nhận dữ liệu SSE theo thời gian thực */
  streaming?: boolean;
  /** Câu hỏi gửi lỗi → hiện "Gửi lại" */
  failed?: boolean;
  rating?: TaxChatRating | null;
  feedbackComment?: string | null;
};

type TaxYearOption = {
  value: number | null;
  label: string;
};

const TAX_YEAR_OPTIONS: TaxYearOption[] = [
  { value: null, label: 'Tự động' },
  { value: 2026, label: 'Luật 2026 (Mới)' },
  { value: 2025, label: 'Luật 2025' },
];

const SALARY_PRESETS = [
  { label: '15 triệu', value: 15_000_000 },
  { label: '25 triệu', value: 25_000_000 },
  { label: '35 triệu', value: 35_000_000 },
  { label: '50 triệu', value: 50_000_000 },
  { label: '80 triệu', value: 80_000_000 },
];

const DISLIKE_QUICK_REASONS = [
  'Số liệu tính thuế chưa khớp',
  'Thiếu trích dẫn căn cứ pháp lý',
  'Chưa đúng kỳ áp dụng luật thuế',
  'Diễn đạt dài hoặc khó hiểu',
];

interface ChatInputBarProps {
  sending: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

const ChatInputBar = memo(({ sending, onSend, onStop }: ChatInputBarProps) => {
  const [text, setText] = useState('');

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    onSend(trimmed);
    setText('');
  };

  return (
    <View style={styles.inputBar}>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        placeholder="Nhập câu hỏi về thuế…"
        placeholderTextColor={theme.colors.textPlaceholder}
        multiline
        maxLength={2000}
        testID="chatInput"
      />
      {sending ? (
        <TouchableOpacity
          style={[styles.sendBtn, styles.stopBtn]}
          onPress={onStop}
          testID="chatStopBtn"
          accessibilityRole="button"
          accessibilityLabel="Dừng câu trả lời"
        >
          <Ionicons name="stop" size={16} color={theme.colors.textOnPrimary} />
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.sendBtn, (!text.trim() || sending) && styles.sendBtnDisabled]}
          onPress={handleSend}
          disabled={!text.trim() || sending}
          testID="chatSendBtn"
          accessibilityRole="button"
          accessibilityLabel="Gửi câu hỏi"
        >
          <Ionicons name="send" size={18} color={theme.colors.textOnPrimary} />
        </TouchableOpacity>
      )}
    </View>
  );
});

interface AiMessageBubbleProps {
  item: ChatItem;
  feedbackSubmittingId: string | null;
  onLike: (item: ChatItem) => void;
  onDislike: (item: ChatItem) => void;
}

const AiMessageBubble = memo(
  ({ item, feedbackSubmittingId, onLike, onDislike }: AiMessageBubbleProps) => {
    const isLiked = item.rating === 'like';
    const isDisliked = item.rating === 'dislike';
    const busy = feedbackSubmittingId === item.id;

    return (
      <View style={styles.aiWrap}>
        <View style={[styles.bubble, styles.aiBubble]} testID="chatAiMessage">
          <Markdown style={markdownStyles}>{item.content}</Markdown>
        </View>

        {!item.streaming && item.content.trim().length > 0 ? (
          <View style={styles.feedbackBar}>
            <TouchableOpacity
              style={[styles.feedbackBtn, isLiked && styles.feedbackBtnLikeActive]}
              onPress={() => onLike(item)}
              disabled={busy}
              testID={`chatFeedbackLike_${item.id}`}
              accessibilityRole="button"
              accessibilityLabel="Câu trả lời hữu ích"
            >
              <Ionicons
                name={isLiked ? 'thumbs-up' : 'thumbs-up-outline'}
                size={13}
                color={isLiked ? '#059669' : theme.colors.textSecondary}
              />
              <Text style={[styles.feedbackBtnText, isLiked && styles.feedbackLikeText]}>
                Hữu ích
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.feedbackBtn, isDisliked && styles.feedbackBtnDislikeActive]}
              onPress={() => onDislike(item)}
              disabled={busy}
              testID={`chatFeedbackDislike_${item.id}`}
              accessibilityRole="button"
              accessibilityLabel="Góp ý câu trả lời"
            >
              <Ionicons
                name={isDisliked ? 'thumbs-down' : 'thumbs-down-outline'}
                size={13}
                color={isDisliked ? theme.colors.error : theme.colors.textSecondary}
              />
              <Text style={[styles.feedbackBtnText, isDisliked && styles.feedbackDislikeText]}>
                {item.feedbackComment ? 'Đã góp ý' : 'Góp ý'}
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    );
  }
);

interface UserMessageBubbleProps {
  item: ChatItem;
  sending: boolean;
  onRetry: (content: string, id: string) => void;
}

const UserMessageBubble = memo(({ item, sending, onRetry }: UserMessageBubbleProps) => (
  <View style={styles.userWrap}>
    <View style={[styles.bubble, styles.userBubble]} testID="chatUserMessage">
      <Text style={styles.userText}>{item.content}</Text>
    </View>
    {item.failed ? (
      <TouchableOpacity
        onPress={() => onRetry(item.content, item.id)}
        disabled={sending}
        style={styles.retryBtn}
        testID="chatRetryBtn"
        accessibilityRole="button"
        accessibilityLabel="Gửi lại câu hỏi"
      >
        <Ionicons name="refresh" size={13} color={theme.colors.error} />
        <Text style={styles.retryText}>Gửi lỗi · Gửi lại</Text>
      </TouchableOpacity>
    ) : null}
  </View>
));

const ChatMessageRow = memo(
  ({
    item,
    sending,
    feedbackSubmittingId,
    onRetry,
    onLike,
    onDislike,
  }: {
    item: ChatItem;
    sending: boolean;
    feedbackSubmittingId: string | null;
    onRetry: (content: string, id: string) => void;
    onLike: (item: ChatItem) => void;
    onDislike: (item: ChatItem) => void;
  }) => {
    if (item.role === 'user') {
      return <UserMessageBubble item={item} sending={sending} onRetry={onRetry} />;
    }
    return (
      <AiMessageBubble
        item={item}
        feedbackSubmittingId={feedbackSubmittingId}
        onLike={onLike}
        onDislike={onDislike}
      />
    );
  }
);

/** Chat tư vấn thuế với AI (SSE Streaming, Redis FAQ Cache, Feedback & Công cụ tính thuế TNCN). */
export const TaxChatScreen: React.FC = () => {
  const navigation = useNavigation<RootNavigationProp>();
  const route = useRoute<RouteProp<RootStackParamList, 'TaxChat'>>();
  const { toast } = useToast();
  const paramSessionId = route.params?.sessionId;
  const nonce = route.params?.nonce;

  const [sessionId, setSessionId] = useState<string | null>(paramSessionId ?? null);
  const [selectedTaxYear, setSelectedTaxYear] = useState<number | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState('');

  // Đánh giá phản hồi câu trả lời AI (like / dislike)
  const [feedbackSubmittingId, setFeedbackSubmittingId] = useState<string | null>(null);
  const [dislikeModalTarget, setDislikeModalTarget] = useState<ChatItem | null>(null);
  const [dislikeComment, setDislikeComment] = useState('');

  // Công cụ tính thuế TNCN xác định (POST /api/v1/tax-chat/calculate-tax)
  const [calcVisible, setCalcVisible] = useState(false);
  const [calcYear, setCalcYear] = useState<number>(2026);
  const [calcSalaryStr, setCalcSalaryStr] = useState<string>('30.000.000');
  const [calcDependents, setCalcDependents] = useState<number>(1);
  const [calcShowAdvanced, setCalcShowAdvanced] = useState<boolean>(false);
  const [calcInsuranceStr, setCalcInsuranceStr] = useState<string>('');
  const [calcOtSalaryStr, setCalcOtSalaryStr] = useState<string>('');
  const [calcOtExemptStr, setCalcOtExemptStr] = useState<string>('');
  const [calcOtherDeductStr, setCalcOtherDeductStr] = useState<string>('');
  const [calcLoading, setCalcLoading] = useState<boolean>(false);
  const [calcError, setCalcError] = useState<string>('');
  const [calcResult, setCalcResult] = useState<TaxCalculationResponse | null>(null);

  const listRef = useRef<FlatList<ChatItem>>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const hydrateMessagesFromServer = useCallback(async (targetSessionId: string) => {
    try {
      const msgs = await taxChatApi.getMessages(targetSessionId);
      if (msgs.length > 0) {
        setItems(
          msgs.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            rating: m.rating ?? null,
            feedbackComment: m.feedback_comment ?? null,
          }))
        );
      }
    } catch {
      // Giữ nguyên dữ liệu đã stream trên màn hình nếu đồng bộ ID nền thất bại
    }
  }, []);

  // Mở phiên khác / phiên mới từ màn Lịch sử (nonce đổi mỗi lần bấm)
  useEffect(() => {
    abortControllerRef.current?.abort();
    setSessionId(paramSessionId ?? null);
    setItems([]);
    setError('');
    if (!paramSessionId) return;
    let alive = true;
    setLoadingHistory(true);
    taxChatApi
      .getMessages(paramSessionId)
      .then((msgs) => {
        if (alive) {
          setItems(
            msgs.map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              rating: m.rating ?? null,
              feedbackComment: m.feedback_comment ?? null,
            }))
          );
        }
      })
      .catch((err) => alive && setError(chatErrorMessage(err)))
      .finally(() => alive && setLoadingHistory(false));
    return () => {
      alive = false;
    };
  }, [paramSessionId, nonce]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleStopStream = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const send = useCallback(
    async (text: string, retryId?: string) => {
      const question = text.trim();
      if (!question || sending) return;

      const userLocalId = retryId ?? `local-${Date.now()}`;
      const streamAiId = `stream-ai-${Date.now()}`;

      setItems((prev) =>
        retryId
          ? prev.map((i) => (i.id === userLocalId ? { ...i, failed: false } : i))
          : [...prev, { id: userLocalId, role: 'user', content: question }]
      );

      setSending(true);
      setError('');

      const controller = new AbortController();
      abortControllerRef.current = controller;
      let resolvedSessionId: string | null = sessionId;

      try {
        const streamRes = await taxChatApi.streamAsk(
          {
            question,
            session_id: sessionId,
            tax_year: selectedTaxYear ?? undefined,
          },
          {
            onStart: (sid) => {
              resolvedSessionId = sid;
              setSessionId(sid);
            },
            onChunk: (_chunk, accumulated) => {
              setItems((prev) => {
                const exists = prev.some((m) => m.id === streamAiId);
                if (!exists) {
                  return [
                    ...prev,
                    {
                      id: streamAiId,
                      role: 'assistant',
                      content: accumulated,
                      streaming: true,
                    },
                  ];
                }
                return prev.map((m) =>
                  m.id === streamAiId ? { ...m, content: accumulated, streaming: true } : m
                );
              });
            },
          },
          controller.signal
        );

        const finalSid = streamRes.session_id || resolvedSessionId;
        if (finalSid) {
          setSessionId(finalSid);
        }

        setItems((prev) => {
          const exists = prev.some((m) => m.id === streamAiId);
          if (!exists) {
            return [
              ...prev,
              {
                id: streamAiId,
                role: 'assistant',
                content: streamRes.answer,
                streaming: false,
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamAiId
              ? { ...m, content: streamRes.answer || m.content, streaming: false }
              : m
          );
        });

        // Đồng bộ UUID thực từ cơ sở dữ liệu để nút Like / Dislike gửi đúng messageId:guid
        if (finalSid) {
          void hydrateMessagesFromServer(finalSid);
        }
      } catch (err: unknown) {
        const isAborted =
          (err as { name?: string })?.name === 'AbortError' || controller.signal.aborted;

        if (isAborted) {
          setItems((prev) =>
            prev
              .filter((m) => !(m.id === streamAiId && !m.content.trim()))
              .map((m) => (m.id === streamAiId ? { ...m, streaming: false } : m))
          );
        } else {
          // BE đảm bảo tính toàn vẹn transaction: lỗi sinh câu trả lời không lưu lượt hỏi dở dang
          setItems((prev) =>
            prev
              .filter((m) => m.id !== streamAiId)
              .map((i) => (i.id === userLocalId ? { ...i, failed: true } : i))
          );
          const msg = chatErrorMessage(err);
          if (msg) setError(msg);
        }
      } finally {
        abortControllerRef.current = null;
        setSending(false);
      }
    },
    [hydrateMessagesFromServer, selectedTaxYear, sending, sessionId]
  );

  const resolveRealMessageUuid = useCallback(
    async (targetItem: ChatItem): Promise<string | null> => {
      if (isUuid(targetItem.id)) return targetItem.id;
      if (!sessionId) return null;

      try {
        const msgs = await taxChatApi.getMessages(sessionId);
        setItems(
          msgs.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            rating: m.rating ?? null,
            feedbackComment: m.feedback_comment ?? null,
          }))
        );
        const matched = [...msgs]
          .reverse()
          .find(
            (m) =>
              m.role === 'assistant' && m.content.trim() === targetItem.content.trim()
          );
        return matched?.id ?? msgs.filter((m) => m.role === 'assistant').pop()?.id ?? null;
      } catch {
        return null;
      }
    },
    [sessionId]
  );

  const submitMessageRating = useCallback(
    async (targetItem: ChatItem, rating: TaxChatRating, comment?: string) => {
      setFeedbackSubmittingId(targetItem.id);
      try {
        const realId = await resolveRealMessageUuid(targetItem);
        if (!realId) {
          toast.warning('Tin nhắn đang được đồng bộ, vui lòng thử lại sau giây lát.', 'Chưa sẵn sàng');
          return;
        }

        const res = await taxChatApi.submitFeedback(realId, {
          rating,
          feedback_text: comment?.trim() || undefined,
        });

        setItems((prev) =>
          prev.map((m) =>
            m.id === realId || m.id === targetItem.id
              ? {
                  ...m,
                  id: realId,
                  rating,
                  feedbackComment: res.feedback_text ?? comment?.trim() ?? m.feedbackComment,
                }
              : m
          )
        );
        toast.success(
          rating === 'like'
            ? 'Cảm ơn bạn đã đánh giá hữu ích cho câu trả lời.'
            : 'Đã ghi nhận góp ý của bạn để cải thiện chất lượng AI.',
          'Đã gửi đánh giá'
        );
      } catch (err: unknown) {
        toast.error(
          chatErrorMessage(err) || 'Không thể gửi đánh giá lúc này.',
          'Gửi đánh giá thất bại'
        );
      } finally {
        setFeedbackSubmittingId(null);
      }
    },
    [resolveRealMessageUuid, toast]
  );

  const handleLikePress = useCallback(
    (item: ChatItem) => {
      void submitMessageRating(item, 'like');
    },
    [submitMessageRating]
  );

  const handleOpenDislikeModal = useCallback((item: ChatItem) => {
    setDislikeModalTarget(item);
    setDislikeComment(item.feedbackComment || '');
  }, []);

  const handleConfirmDislike = useCallback(async () => {
    if (!dislikeModalTarget) return;
    const target = dislikeModalTarget;
    const comment = dislikeComment;
    setDislikeModalTarget(null);
    await submitMessageRating(target, 'dislike', comment);
  }, [dislikeComment, dislikeModalTarget, submitMessageRating]);

  const handleOpenCalculator = useCallback(() => {
    setCalcYear(selectedTaxYear ?? 2026);
    setCalcError('');
    setCalcVisible(true);
  }, [selectedTaxYear]);

  const handleRunCalculation = useCallback(async () => {
    const monthlySalary = parseNumberInput(calcSalaryStr);
    if (monthlySalary <= 0) {
      setCalcError('Vui lòng nhập mức lương Gross hàng tháng lớn hơn 0.');
      return;
    }

    const otSalary = parseNumberInput(calcOtSalaryStr);
    const otExempt = parseNumberInput(calcOtExemptStr);
    const otherDeductions = parseNumberInput(calcOtherDeductStr);
    const insuranceRaw = calcInsuranceStr.trim() ? parseNumberInput(calcInsuranceStr) : null;

    setCalcLoading(true);
    setCalcError('');
    try {
      const res = await taxChatApi.calculateTax({
        monthly_salary: monthlySalary,
        dependents_count: calcDependents,
        tax_year: calcYear,
        insurance_amount: insuranceRaw,
        ot_salary: otSalary,
        ot_exempt_amount: otExempt,
        other_deductions: otherDeductions,
      });
      setCalcResult(res);
    } catch (err: unknown) {
      setCalcError(chatErrorMessage(err) || 'Không thể tính thuế TNCN. Vui lòng kiểm tra lại số liệu.');
    } finally {
      setCalcLoading(false);
    }
  }, [
    calcDependents,
    calcInsuranceStr,
    calcOtherDeductStr,
    calcOtExemptStr,
    calcOtSalaryStr,
    calcSalaryStr,
    calcYear,
  ]);

  const handleAskAiAboutCalc = useCallback(() => {
    if (!calcResult) return;
    const q = `Giải thích chi tiết cách tính thuế TNCN kỳ năm ${calcResult.tax_year} cho mức lương gross ${formatCurrencyVnd(calcResult.monthly_salary)}, ${calcResult.dependents_count} người phụ thuộc${
      calcResult.ot_salary > 0 ? `, tiền OT ${formatCurrencyVnd(calcResult.ot_salary)}` : ''
    } và gợi ý cách tối ưu giảm trừ hợp pháp.`;
    setSelectedTaxYear(calcResult.tax_year);
    setCalcVisible(false);
    void send(q);
  }, [calcResult, send]);

  const renderItem = useCallback(
    ({ item }: { item: ChatItem }) => (
      <ChatMessageRow
        item={item}
        sending={sending}
        feedbackSubmittingId={feedbackSubmittingId}
        onRetry={send}
        onLike={handleLikePress}
        onDislike={handleOpenDislikeModal}
      />
    ),
    [feedbackSubmittingId, handleLikePress, handleOpenDislikeModal, send, sending]
  );

  const keyExtractor = useCallback((i: ChatItem) => i.id, []);

  const showSuggestions = !paramSessionId && items.length === 0;
  const hasStreamingBubble = items.some((i) => i.streaming);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
      <DrumHeader
        title="Hỏi đáp thuế AI"
        onBack={() => navigation.goBack()}
        backTestID="chatBackBtn"
        right={
          <View style={styles.headerRightRow}>
            <TouchableOpacity
              style={styles.headerBtn}
              onPress={handleOpenCalculator}
              testID="chatCalculatorHeaderBtn"
              accessibilityRole="button"
              accessibilityLabel="Công cụ tính thuế TNCN"
            >
              <Ionicons name="calculator-outline" size={22} color={theme.colors.primary} />
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.headerBtn}
              onPress={() => navigation.navigate('TaxChatHistory')}
              testID="chatHistoryBtn"
              accessibilityRole="button"
              accessibilityLabel="Lịch sử trò chuyện"
            >
              <Ionicons name="time-outline" size={24} color={theme.colors.textPrimary} />
            </TouchableOpacity>
          </View>
        }
      />

      {/* Thanh chọn nhanh Kỳ luật thuế & Công cụ tính thuế TNCN chuẩn xác */}
      <View style={styles.toolbarRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.yearPillsScroll}
        >
          {TAX_YEAR_OPTIONS.map((opt) => {
            const active = selectedTaxYear === opt.value;
            return (
              <TouchableOpacity
                key={String(opt.value)}
                style={[styles.yearPill, active && styles.yearPillActive]}
                onPress={() => setSelectedTaxYear(opt.value)}
                disabled={sending}
                testID={`chatTaxYear_${opt.value ?? 'auto'}`}
              >
                <Text style={[styles.yearPillText, active && styles.yearPillTextActive]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            );
          })}

          <TouchableOpacity
            style={styles.calcQuickChip}
            onPress={handleOpenCalculator}
            testID="chatOpenCalculatorBtn"
          >
            <Ionicons name="calculator" size={13} color="#8B1E1E" />
            <Text style={styles.calcQuickChipText}>Tính thuế TNCN</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {/* Android edge-to-edge không tự đẩy nội dung lên khi mở bàn phím → dùng padding cho cả 2 nền tảng */}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        {loadingHistory ? (
          <ActivityIndicator style={styles.loading} color={theme.colors.primary} />
        ) : (
          <FlatList
            ref={listRef}
            data={items}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            contentContainerStyle={styles.listContent}
            onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
            keyboardShouldPersistTaps="handled"
            testID="chatMessageList"
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={7}
            removeClippedSubviews={Platform.OS !== 'web'}
            ListHeaderComponent={
              showSuggestions ? (
                <View style={styles.welcome} testID="chatSuggestions">
                  <Ionicons name="sparkles-outline" size={28} color={theme.colors.gold} />
                  <Text style={styles.welcomeTitle}>Hỏi trợ lý thuế TaxKeep</Text>
                  <Text style={styles.welcomeText}>
                    Giải đáp trực tiếp về thuế TNCN (Luật mới 2026 &amp; hiện hành), giảm trừ gia cảnh, quyết toán. Câu trả lời chỉ mang tính tham khảo.
                  </Text>
                  {SUGGESTED_QUESTIONS.map((q, idx) => (
                    <TouchableOpacity
                      key={q}
                      style={styles.suggestion}
                      onPress={() => void send(q)}
                      disabled={sending}
                      testID={`chatSuggestion_${idx}`}
                    >
                      <Text style={styles.suggestionText}>{q}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : undefined
            }
            ListFooterComponent={
              sending ? (
                <View
                  style={[
                    styles.bubble,
                    styles.aiBubble,
                    styles.typing,
                    hasStreamingBubble && styles.typingCompact,
                  ]}
                  testID="chatTyping"
                >
                  <ActivityIndicator size="small" color={theme.colors.primary} />
                  <Text style={styles.typingText}>
                    {hasStreamingBubble ? 'AI đang phản hồi trực tiếp…' : 'AI đang trả lời…'}
                  </Text>
                </View>
              ) : undefined
            }
          />
        )}

        {error ? (
          <Text style={styles.errorText} testID="chatErrorText">
            {error}
          </Text>
        ) : null}

        <ChatInputBar sending={sending} onSend={send} onStop={handleStopStream} />
      </KeyboardAvoidingView>

      {/* Modal Góp ý câu trả lời của AI (Dislike + Feedback Comment) */}
      <Modal
        visible={Boolean(dislikeModalTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setDislikeModalTarget(null)}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeadRow}>
              <Text style={styles.modalTitle}>Góp ý câu trả lời của AI</Text>
              <TouchableOpacity onPress={() => setDislikeModalTarget(null)}>
                <Ionicons name="close" size={22} color={theme.colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalSubText}>
              Chọn nhanh lý do hoặc nhập nội dung để hệ thống cải thiện độ chính xác:
            </Text>

            <View style={styles.quickReasonWrap}>
              {DISLIKE_QUICK_REASONS.map((reason) => {
                const selected = dislikeComment.includes(reason);
                return (
                  <TouchableOpacity
                    key={reason}
                    style={[styles.quickReasonChip, selected && styles.quickReasonChipSelected]}
                    onPress={() =>
                      setDislikeComment((prev) =>
                        prev.includes(reason) ? prev : prev ? `${prev}; ${reason}` : reason
                      )
                    }
                  >
                    <Text
                      style={[
                        styles.quickReasonChipText,
                        selected && styles.quickReasonChipTextSelected,
                      ]}
                    >
                      {reason}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TextInput
              style={styles.feedbackModalInput}
              placeholder="Nhập chi tiết điểm chưa chính xác (tối đa 500 ký tự)..."
              placeholderTextColor={theme.colors.textPlaceholder}
              multiline
              maxLength={500}
              value={dislikeComment}
              onChangeText={setDislikeComment}
              textAlignVertical="top"
              testID="chatFeedbackCommentInput"
            />

            <View style={styles.modalFooterRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setDislikeModalTarget(null)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalPrimaryBtn}
                onPress={() => void handleConfirmDislike()}
                testID="chatFeedbackSubmitBtn"
              >
                <Text style={styles.modalPrimaryText}>Gửi góp ý</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal Công cụ tính thuế TNCN chính xác (POST /api/v1/tax-chat/calculate-tax) */}
      <Modal
        visible={calcVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCalcVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.calcBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.calcSheet}>
            <View style={styles.modalHeadRow}>
              <View style={styles.calcTitleRow}>
                <Ionicons name="calculator" size={20} color={theme.colors.primary} />
                <Text style={styles.modalTitle}>Công cụ tính thuế TNCN chính xác</Text>
              </View>
              <TouchableOpacity
                onPress={() => setCalcVisible(false)}
                testID="chatCalcCloseBtn"
              >
                <Ionicons name="close" size={22} color={theme.colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.calcScrollContent}
            >
              {/* Kỳ áp dụng */}
              <Text style={styles.calcFieldLabel}>Kỳ tính thuế áp dụng</Text>
              <View style={styles.calcYearToggleRow}>
                <TouchableOpacity
                  style={[
                    styles.calcYearBtn,
                    calcYear === 2026 && styles.calcYearBtnActive,
                  ]}
                  onPress={() => {
                    setCalcYear(2026);
                    setCalcResult(null);
                  }}
                  testID="chatCalcYear2026"
                >
                  <Text
                    style={[
                      styles.calcYearBtnTitle,
                      calcYear === 2026 && styles.calcYearBtnTitleActive,
                    ]}
                  >
                    Năm 2026 (Luật mới)
                  </Text>
                  <Text
                    style={[
                      styles.calcYearBtnSub,
                      calcYear === 2026 && styles.calcYearBtnSubActive,
                    ]}
                  >
                    Giảm trừ 15,5tr / 6,2tr · 5 bậc
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.calcYearBtn,
                    calcYear === 2025 && styles.calcYearBtnActive,
                  ]}
                  onPress={() => {
                    setCalcYear(2025);
                    setCalcResult(null);
                  }}
                  testID="chatCalcYear2025"
                >
                  <Text
                    style={[
                      styles.calcYearBtnTitle,
                      calcYear === 2025 && styles.calcYearBtnTitleActive,
                    ]}
                  >
                    Năm 2025 (Trước đó)
                  </Text>
                  <Text
                    style={[
                      styles.calcYearBtnSub,
                      calcYear === 2025 && styles.calcYearBtnSubActive,
                    ]}
                  >
                    Giảm trừ 11tr / 4,4tr · 7 bậc
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Lương Gross */}
              <Text style={styles.calcFieldLabel}>Lương Gross hàng tháng (VND)</Text>
              <TextInput
                style={styles.calcInput}
                keyboardType="numeric"
                value={calcSalaryStr}
                onChangeText={(v) => setCalcSalaryStr(formatNumberInput(v))}
                placeholder="Ví dụ: 30.000.000"
                placeholderTextColor={theme.colors.textPlaceholder}
                testID="chatCalcSalaryInput"
              />
              <View style={styles.presetRow}>
                {SALARY_PRESETS.map((p) => (
                  <TouchableOpacity
                    key={p.value}
                    style={styles.presetChip}
                    onPress={() => setCalcSalaryStr(p.value.toLocaleString('vi-VN'))}
                  >
                    <Text style={styles.presetChipText}>{p.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Số người phụ thuộc */}
              <View style={styles.stepperRow}>
                <Text style={styles.calcFieldLabelNoMargin}>Số người phụ thuộc</Text>
                <View style={styles.stepperControls}>
                  <TouchableOpacity
                    style={styles.stepperBtn}
                    onPress={() => setCalcDependents((c) => Math.max(0, c - 1))}
                    testID="chatCalcDepMinusBtn"
                  >
                    <Ionicons name="remove" size={18} color={theme.colors.primary} />
                  </TouchableOpacity>
                  <Text style={styles.stepperValue} testID="chatCalcDepValue">
                    {calcDependents}
                  </Text>
                  <TouchableOpacity
                    style={styles.stepperBtn}
                    onPress={() => setCalcDependents((c) => Math.min(20, c + 1))}
                    testID="chatCalcDepPlusBtn"
                  >
                    <Ionicons name="add" size={18} color={theme.colors.primary} />
                  </TouchableOpacity>
                </View>
              </View>

              {/* Tùy chọn nâng cao */}
              <TouchableOpacity
                style={styles.advancedToggleBtn}
                onPress={() => setCalcShowAdvanced((v) => !v)}
              >
                <Text style={styles.advancedToggleText}>
                  {calcShowAdvanced
                    ? 'Ẩn khoản bảo hiểm, OT & giảm trừ khác'
                    : 'Thêm tiền OT, bảo hiểm tự nhập & giảm trừ khác'}
                </Text>
                <Ionicons
                  name={calcShowAdvanced ? 'chevron-up' : 'chevron-down'}
                  size={16}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>

              {calcShowAdvanced ? (
                <View style={styles.advancedBox}>
                  <Text style={styles.calcSmallLabel}>
                    Tiền bảo hiểm bắt buộc (bỏ trống = tự tính 10,5% có áp trần)
                  </Text>
                  <TextInput
                    style={styles.calcInput}
                    keyboardType="numeric"
                    value={calcInsuranceStr}
                    onChangeText={(v) => setCalcInsuranceStr(formatNumberInput(v))}
                    placeholder="Tự động tính 10,5%"
                    placeholderTextColor={theme.colors.textPlaceholder}
                  />

                  <Text style={styles.calcSmallLabel}>Tổng tiền làm thêm giờ - OT (VND)</Text>
                  <TextInput
                    style={styles.calcInput}
                    keyboardType="numeric"
                    value={calcOtSalaryStr}
                    onChangeText={(v) => setCalcOtSalaryStr(formatNumberInput(v))}
                    placeholder="0"
                    placeholderTextColor={theme.colors.textPlaceholder}
                  />

                  <Text style={styles.calcSmallLabel}>Phần tiền OT được miễn thuế (VND)</Text>
                  <TextInput
                    style={styles.calcInput}
                    keyboardType="numeric"
                    value={calcOtExemptStr}
                    onChangeText={(v) => setCalcOtExemptStr(formatNumberInput(v))}
                    placeholder="0"
                    placeholderTextColor={theme.colors.textPlaceholder}
                  />

                  <Text style={styles.calcSmallLabel}>
                    Các khoản giảm trừ hợp lệ khác (từ thiện, hưu trí tự nguyện...)
                  </Text>
                  <TextInput
                    style={styles.calcInput}
                    keyboardType="numeric"
                    value={calcOtherDeductStr}
                    onChangeText={(v) => setCalcOtherDeductStr(formatNumberInput(v))}
                    placeholder="0"
                    placeholderTextColor={theme.colors.textPlaceholder}
                  />
                </View>
              ) : null}

              {calcError ? <Text style={styles.calcErrorText}>{calcError}</Text> : null}

              <TouchableOpacity
                style={styles.calcSubmitBtn}
                onPress={() => void handleRunCalculation()}
                disabled={calcLoading}
                testID="chatCalcSubmitBtn"
              >
                {calcLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Ionicons name="checkmark-done-circle-outline" size={18} color="#FFFFFF" />
                    <Text style={styles.calcSubmitBtnText}>Tính thuế TNCN</Text>
                  </>
                )}
              </TouchableOpacity>

              {/* Kết quả tính thuế */}
              {calcResult ? (
                <View style={styles.calcResultCard} testID="chatCalcResultCard">
                  <View style={styles.calcSummaryHighlight}>
                    <View style={styles.calcSummaryCol}>
                      <Text style={styles.calcSummaryCaption}>Thuế TNCN phải nộp</Text>
                      <Text style={styles.calcTaxAmount}>
                        {formatCurrencyVnd(calcResult.total_tax)}
                      </Text>
                    </View>
                    <View style={styles.calcSummaryDivider} />
                    <View style={styles.calcSummaryCol}>
                      <Text style={styles.calcSummaryCaption}>Thực nhận (NET)</Text>
                      <Text style={styles.calcNetAmount}>
                        {formatCurrencyVnd(calcResult.net_income)}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.calcDetailLine}>
                    <Text style={styles.calcDetailKey}>Tổng thu nhập:</Text>
                    <Text style={styles.calcDetailVal}>
                      {formatCurrencyVnd(calcResult.total_income)}
                    </Text>
                  </View>
                  <View style={styles.calcDetailLine}>
                    <Text style={styles.calcDetailKey}>Bảo hiểm bắt buộc:</Text>
                    <Text style={styles.calcDetailVal}>
                      -{formatCurrencyVnd(calcResult.insurance_deduction)}
                    </Text>
                  </View>
                  <View style={styles.calcDetailLine}>
                    <Text style={styles.calcDetailKey}>Giảm trừ bản thân:</Text>
                    <Text style={styles.calcDetailVal}>
                      -{formatCurrencyVnd(calcResult.personal_deduction)}
                    </Text>
                  </View>
                  <View style={styles.calcDetailLine}>
                    <Text style={styles.calcDetailKey}>
                      Giảm trừ NPT ({calcResult.dependents_count} người):
                    </Text>
                    <Text style={styles.calcDetailVal}>
                      -{formatCurrencyVnd(calcResult.dependents_deduction)}
                    </Text>
                  </View>
                  {calcResult.other_deductions > 0 ? (
                    <View style={styles.calcDetailLine}>
                      <Text style={styles.calcDetailKey}>Giảm trừ khác:</Text>
                      <Text style={styles.calcDetailVal}>
                        -{formatCurrencyVnd(calcResult.other_deductions)}
                      </Text>
                    </View>
                  ) : null}
                  <View style={[styles.calcDetailLine, styles.calcDetailLineBold]}>
                    <Text style={styles.calcDetailKeyBold}>Thu nhập tính thuế (TNTT):</Text>
                    <Text style={styles.calcDetailValBold}>
                      {formatCurrencyVnd(calcResult.assessable_income)}
                    </Text>
                  </View>

                  {calcResult.bracket_details?.length > 0 ? (
                    <View style={styles.bracketsSection}>
                      <Text style={styles.bracketsTitle}>Chi tiết biểu thuế lũy tiến từng phần</Text>
                      {calcResult.bracket_details.map((b) => {
                        const info = resolveBracketDisplay(b, calcResult.tax_year);
                        return (
                          <View key={b.bracket} style={styles.bracketRow}>
                            <View style={styles.flex}>
                              <Text style={styles.bracketLabel}>
                                Bậc {b.bracket} ({info.label}) · {info.ratePercent}%
                              </Text>
                              <Text style={styles.bracketSub}>
                                TN tính thuế bậc này: {formatCurrencyVnd(b.taxable_amount)}
                              </Text>
                            </View>
                            <Text style={styles.bracketTaxVal}>
                              {formatCurrencyVnd(b.tax_amount)}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  <TouchableOpacity
                    style={styles.askAiExplainBtn}
                    onPress={handleAskAiAboutCalc}
                    testID="chatCalcAskAiBtn"
                  >
                    <Ionicons name="sparkles-outline" size={16} color={theme.colors.primary} />
                    <Text style={styles.askAiExplainText}>
                      Nhờ AI giải thích &amp; tư vấn tối ưu giảm trừ
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
};

const markdownStyles = StyleSheet.create({
  body: { fontFamily: fonts.body, fontSize: 14, lineHeight: 21, color: theme.colors.textPrimary },
  strong: { fontFamily: fonts.bodyBold },
  heading1: { fontFamily: fonts.bodyBold, fontSize: 17, marginVertical: 6 },
  heading2: { fontFamily: fonts.bodyBold, fontSize: 16, marginVertical: 6 },
  heading3: { fontFamily: fonts.bodyBold, fontSize: 15, marginVertical: 4 },
  paragraph: { marginTop: 2, marginBottom: 6 },
  table: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, marginVertical: 6 },
  th: { padding: 6, backgroundColor: theme.colors.surfaceSecondary },
  td: { padding: 6 },
  tr: { borderBottomWidth: 1, borderColor: theme.colors.border },
  code_inline: { backgroundColor: theme.colors.surfaceSecondary, fontSize: 13 },
});

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: theme.colors.background },
  flex: { flex: 1 },
  headerRightRow: { flexDirection: 'row', alignItems: 'center' },
  headerBtn: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  toolbarRow: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    paddingVertical: 7,
  },
  yearPillsScroll: {
    paddingHorizontal: 14,
    gap: 8,
    alignItems: 'center',
  },
  yearPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  yearPillActive: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  yearPillText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  yearPillTextActive: {
    fontFamily: fonts.bodySemi,
    color: '#FFFFFF',
  },
  calcQuickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#FFF9E6',
    borderWidth: 1,
    borderColor: '#D99B26',
  },
  calcQuickChipText: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: '#8B1E1E',
  },
  loading: { marginTop: 40 },
  listContent: { padding: 16, gap: 10 },
  welcome: { alignItems: 'center', gap: 8, paddingVertical: 12 },
  welcomeTitle: { ...theme.typography.sectionTitle, color: theme.colors.textPrimary },
  welcomeText: {
    ...theme.typography.helper,
    color: theme.colors.textSecondary,
    textAlign: 'center',
    marginBottom: 6,
  },
  suggestion: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  suggestionText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: theme.colors.primary },
  bubble: { borderRadius: 14, paddingVertical: 8, paddingHorizontal: 12 },
  userWrap: { alignItems: 'flex-end', gap: 4 },
  userBubble: {
    maxWidth: '85%',
    backgroundColor: theme.colors.primary,
    borderBottomRightRadius: 4,
  },
  userText: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textOnPrimary,
  },
  aiWrap: { alignItems: 'flex-start', gap: 5 },
  aiBubble: {
    alignSelf: 'flex-start',
    maxWidth: '95%',
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderBottomLeftRadius: 4,
  },
  feedbackBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 4,
  },
  feedbackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  feedbackBtnLikeActive: {
    borderColor: '#A7F3D0',
    backgroundColor: '#ECFDF5',
  },
  feedbackBtnDislikeActive: {
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  feedbackBtnText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 11.5,
    color: theme.colors.textSecondary,
  },
  feedbackLikeText: {
    fontFamily: fonts.bodySemi,
    color: '#059669',
  },
  feedbackDislikeText: {
    fontFamily: fonts.bodySemi,
    color: theme.colors.error,
  },
  typing: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  typingCompact: { marginTop: 6, paddingVertical: 6 },
  typingText: { ...theme.typography.helper, color: theme.colors.textSecondary },
  retryBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2 },
  retryText: { fontFamily: fonts.bodyMedium, fontSize: 12, color: theme.colors.error },
  errorText: {
    ...theme.typography.helper,
    color: theme.colors.error,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 40,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: theme.colors.inputBackground,
    fontFamily: fonts.body,
    fontSize: 14,
    color: theme.colors.textPrimary,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.primary,
  },
  stopBtn: {
    backgroundColor: theme.colors.error,
  },
  sendBtnDisabled: { opacity: 0.4 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  modalCard: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: theme.colors.surface,
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  modalHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 10,
  },
  modalTitle: {
    flex: 1,
    fontFamily: fonts.serifBold,
    fontSize: 17,
    lineHeight: 23,
    color: theme.colors.primaryDark,
  },
  modalSubText: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.textSecondary,
    marginBottom: 10,
  },
  quickReasonWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  quickReasonChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  quickReasonChipSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: '#FFF5F5',
  },
  quickReasonChipText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  quickReasonChipTextSelected: {
    fontFamily: fonts.bodySemi,
    color: theme.colors.primary,
  },
  feedbackModalInput: {
    minHeight: 88,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.inputBackground,
    padding: 12,
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: theme.colors.textPrimary,
  },
  modalFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  modalCancelBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: {
    fontFamily: fonts.bodySemi,
    fontSize: 13.5,
    color: theme.colors.textSecondary,
  },
  modalPrimaryBtn: {
    flex: 1.3,
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalPrimaryText: {
    fontFamily: fonts.bodyBold,
    fontSize: 13.5,
    color: '#FFFFFF',
  },
  calcBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'flex-end',
  },
  calcSheet: {
    maxHeight: '90%',
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 24,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  calcTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  calcScrollContent: {
    paddingBottom: 20,
  },
  calcFieldLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 13.5,
    color: theme.colors.textPrimary,
    marginTop: 8,
    marginBottom: 6,
  },
  calcFieldLabelNoMargin: {
    fontFamily: fonts.bodySemi,
    fontSize: 13.5,
    color: theme.colors.textPrimary,
  },
  calcYearToggleRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 6,
  },
  calcYearBtn: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    paddingVertical: 9,
    paddingHorizontal: 10,
  },
  calcYearBtnActive: {
    borderColor: theme.colors.primary,
    backgroundColor: '#FFF5F5',
  },
  calcYearBtnTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: theme.colors.textPrimary,
  },
  calcYearBtnTitleActive: {
    color: theme.colors.primary,
  },
  calcYearBtnSub: {
    fontFamily: fonts.body,
    fontSize: 11,
    color: theme.colors.textSecondary,
    marginTop: 2,
  },
  calcYearBtnSubActive: {
    color: '#8B1E1E',
  },
  calcInput: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.inputBackground,
    paddingHorizontal: 12,
    fontFamily: fonts.bodySemi,
    fontSize: 15,
    color: theme.colors.textPrimary,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  presetChipText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: theme.colors.primary,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
  },
  stepperControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stepperBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    minWidth: 28,
    textAlign: 'center',
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: theme.colors.textPrimary,
  },
  advancedToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    paddingVertical: 6,
  },
  advancedToggleText: {
    fontFamily: fonts.bodySemi,
    fontSize: 12.5,
    color: theme.colors.primary,
  },
  advancedBox: {
    gap: 6,
    paddingVertical: 6,
  },
  calcSmallLabel: {
    fontFamily: fonts.body,
    fontSize: 12.5,
    color: theme.colors.textSecondary,
    marginTop: 4,
  },
  calcErrorText: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12.5,
    color: theme.colors.error,
    marginTop: 8,
  },
  calcSubmitBtn: {
    marginTop: 14,
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: theme.colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  calcSubmitBtnText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14.5,
    color: '#FFFFFF',
  },
  calcResultCard: {
    marginTop: 16,
    borderRadius: 14,
    borderWidth: 1.2,
    borderColor: '#D99B26',
    backgroundColor: theme.colors.background,
    padding: 14,
  },
  calcSummaryHighlight: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 12,
    marginBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  calcSummaryCol: {
    flex: 1,
  },
  calcSummaryDivider: {
    width: 1,
    height: 36,
    backgroundColor: theme.colors.border,
    marginHorizontal: 12,
  },
  calcSummaryCaption: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  calcTaxAmount: {
    fontFamily: fonts.bodyBold,
    fontSize: 18,
    lineHeight: 24,
    color: theme.colors.primary,
    marginTop: 2,
  },
  calcNetAmount: {
    fontFamily: fonts.bodyBold,
    fontSize: 18,
    lineHeight: 24,
    color: '#059669',
    marginTop: 2,
  },
  calcDetailLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  calcDetailLineBold: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  calcDetailKey: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  calcDetailVal: {
    fontFamily: fonts.bodySemi,
    fontSize: 13,
    color: theme.colors.textPrimary,
  },
  calcDetailKeyBold: {
    fontFamily: fonts.bodyBold,
    fontSize: 13.5,
    color: theme.colors.textPrimary,
  },
  calcDetailValBold: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: theme.colors.primaryDark,
  },
  bracketsSection: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: 6,
  },
  bracketsTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: theme.colors.primaryDark,
    marginBottom: 2,
  },
  bracketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  bracketLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 12.5,
    color: theme.colors.textPrimary,
  },
  bracketSub: {
    fontFamily: fonts.body,
    fontSize: 11.5,
    color: theme.colors.textSecondary,
    marginTop: 1,
  },
  bracketTaxVal: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: theme.colors.primary,
  },
  askAiExplainBtn: {
    marginTop: 12,
    minHeight: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
  },
  askAiExplainText: {
    fontFamily: fonts.bodySemi,
    fontSize: 12.5,
    color: theme.colors.primary,
  },
});

import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../constants/theme';
import { fonts } from '../../constants/fonts';
import { RootNavigationProp } from '../../navigation/types';
import { DrumHeader } from '../../components/brand/DrumHeader';
import { Dialog } from '../../components/common/Dialog';
import { useToast } from '../../components/ui/Toast';
import { taxChatApi } from '../../api/taxChatApi';
import type { TaxChatSession } from '../../types/taxChat';
import { chatErrorMessage, formatChatTime } from './taxChatUtils';

const PAGE_SIZE = 20;

/** Danh sách phiên chat AI của user: phân trang (limit/skip), mở lại, đổi tiêu đề, xóa, tạo phiên mới. */
export const TaxChatHistoryScreen: React.FC = () => {
  const navigation = useNavigation<RootNavigationProp>();
  const { toast } = useToast();

  const [sessions, setSessions] = useState<TaxChatSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState('');

  // Xóa phiên
  const [confirmDelete, setConfirmDelete] = useState<TaxChatSession | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Đổi tên phiên (PATCH /api/v1/tax-chat/sessions/{sessionId})
  const [renameTarget, setRenameTarget] = useState<TaxChatSession | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renaming, setRenaming] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const firstPage = await taxChatApi.getSessions({ limit: PAGE_SIZE, skip: 0 });
      setSessions(firstPage);
      setHasMore(firstPage.length >= PAGE_SIZE);
      setError('');
    } catch (err) {
      setError(chatErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore || sessions.length === 0) return;
    setLoadingMore(true);
    try {
      const nextPage = await taxChatApi.getSessions({
        limit: PAGE_SIZE,
        skip: sessions.length,
      });
      setSessions((prev) => {
        const existingIds = new Set(prev.map((s) => s.id));
        const uniqueNext = nextPage.filter((s) => !existingIds.has(s.id));
        return [...prev, ...uniqueNext];
      });
      setHasMore(nextPage.length >= PAGE_SIZE);
    } catch (err) {
      setError(chatErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loading, loadingMore, sessions.length]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  // popTo: quay về màn Chat bên dưới (không chồng thêm màn); nonce để Chat nạp lại kể cả khi mở cùng phiên
  const openChat = (sessionId?: string) =>
    navigation.popTo('TaxChat', { sessionId, nonce: Date.now() });

  const handleOpenRename = (session: TaxChatSession) => {
    setRenameTarget(session);
    setRenameTitle(session.title);
  };

  const doRename = async () => {
    if (!renameTarget || renaming) return;
    const trimmed = renameTitle.trim();
    if (!trimmed) {
      toast.warning('Tiêu đề cuộc trò chuyện không được để trống.', 'Thiếu tiêu đề');
      return;
    }

    setRenaming(true);
    try {
      const updated = await taxChatApi.updateSessionTitle(renameTarget.id, trimmed);
      setSessions((prev) =>
        prev.map((s) => (s.id === renameTarget.id ? { ...s, title: updated.title || trimmed } : s))
      );
      setRenameTarget(null);
      setRenameTitle('');
      toast.success('Đã cập nhật tiêu đề cuộc trò chuyện.', 'Thành công');
    } catch (err) {
      toast.error(chatErrorMessage(err) || 'Không thể đổi tên cuộc trò chuyện.', 'Đổi tên thất bại');
    } finally {
      setRenaming(false);
    }
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      await taxChatApi.deleteSession(confirmDelete.id);
      setSessions((prev) => prev.filter((s) => s.id !== confirmDelete.id));
      setError('');
    } catch (err) {
      setError(chatErrorMessage(err));
    } finally {
      setDeleting(false);
      setConfirmDelete(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
      <DrumHeader
        title="Lịch sử trò chuyện"
        onBack={() => navigation.goBack()}
        backTestID="chatHistoryBackBtn"
      />

      <TouchableOpacity
        style={styles.newBtn}
        onPress={() => openChat()}
        testID="chatNewSessionBtn"
        accessibilityRole="button"
      >
        <Ionicons name="add-circle-outline" size={20} color={theme.colors.textOnPrimary} />
        <Text style={styles.newBtnText}>Cuộc trò chuyện mới</Text>
      </TouchableOpacity>

      {error ? (
        <Text style={styles.errorText} testID="chatHistoryError">
          {error}
        </Text>
      ) : null}

      {loading && sessions.length === 0 ? (
        <ActivityIndicator style={styles.loading} color={theme.colors.primary} />
      ) : (
        <FlatList
          data={sessions}
          keyExtractor={(s) => s.id}
          contentContainerStyle={styles.listContent}
          onRefresh={load}
          refreshing={loading}
          onEndReached={loadMore}
          onEndReachedThreshold={0.3}
          testID="chatSessionList"
          ListEmptyComponent={
            error ? undefined : (
              <Text style={styles.empty} testID="chatHistoryEmpty">
                Chưa có cuộc trò chuyện nào.
              </Text>
            )
          }
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator
                size="small"
                color={theme.colors.primary}
                style={styles.loadMoreSpinner}
              />
            ) : undefined
          }
          renderItem={({ item }) => (
            <View style={styles.row}>
              <TouchableOpacity
                style={styles.rowMain}
                onPress={() => openChat(item.id)}
                testID={`chatSession_${item.id}`}
                accessibilityRole="button"
              >
                <Ionicons
                  name="chatbubble-ellipses-outline"
                  size={20}
                  color={theme.colors.primary}
                />
                <View style={styles.rowText}>
                  <Text style={styles.title} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <View style={styles.metaRow}>
                    <Text style={styles.time}>{formatChatTime(item.updated_at)}</Text>
                    {item.tax_year ? (
                      <View style={styles.yearBadge}>
                        <Text style={styles.yearBadgeText}>Kỳ {item.tax_year}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.actionIconBtn}
                onPress={() => handleOpenRename(item)}
                testID={`chatSessionRename_${item.id}`}
                accessibilityRole="button"
                accessibilityLabel="Đổi tên cuộc trò chuyện"
              >
                <Ionicons name="create-outline" size={19} color={theme.colors.textSecondary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.actionIconBtn}
                onPress={() => setConfirmDelete(item)}
                testID={`chatSessionDelete_${item.id}`}
                accessibilityRole="button"
                accessibilityLabel="Xóa cuộc trò chuyện"
              >
                <Ionicons name="trash-outline" size={19} color={theme.colors.error} />
              </TouchableOpacity>
            </View>
          )}
        />
      )}

      {/* Modal Đổi tên tiêu đề phiên trò chuyện */}
      <Modal
        visible={Boolean(renameTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!renaming) setRenameTarget(null);
        }}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeadRow}>
              <Text style={styles.modalTitle}>Đổi tên cuộc trò chuyện</Text>
              <TouchableOpacity
                disabled={renaming}
                onPress={() => setRenameTarget(null)}
              >
                <Ionicons name="close" size={22} color={theme.colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <TextInput
              style={styles.renameInput}
              value={renameTitle}
              onChangeText={setRenameTitle}
              placeholder="Nhập tiêu đề cuộc trò chuyện (tối đa 255 ký tự)..."
              placeholderTextColor={theme.colors.textPlaceholder}
              maxLength={255}
              editable={!renaming}
              autoFocus
              testID="chatRenameInput"
            />

            <View style={styles.modalFooterRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                disabled={renaming}
                onPress={() => setRenameTarget(null)}
              >
                <Text style={styles.cancelBtnText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtn}
                disabled={renaming}
                onPress={() => void doRename()}
                testID="chatRenameSaveBtn"
              >
                {renaming ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.saveBtnText}>Lưu tiêu đề</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Dialog
        visible={!!confirmDelete}
        title="Xóa cuộc trò chuyện?"
        message="Toàn bộ tin nhắn trong cuộc trò chuyện này sẽ bị xóa và không khôi phục được."
        detailLabel="Cuộc trò chuyện"
        detail={confirmDelete?.title}
        primaryLabel={deleting ? 'Đang xóa…' : 'Xóa'}
        secondaryLabel="Hủy"
        destructive
        onPrimary={() => {
          if (!deleting) void doDelete();
        }}
        onSecondary={() => setConfirmDelete(null)}
        testID="chatDeleteDialog"
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: theme.colors.background },
  newBtn: {
    marginHorizontal: 16,
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.primary,
  },
  newBtnText: { fontFamily: fonts.bodySemi, fontSize: 14, color: theme.colors.textOnPrimary },
  errorText: {
    ...theme.typography.helper,
    color: theme.colors.error,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  loading: { marginTop: 40 },
  loadMoreSpinner: { marginVertical: 12 },
  listContent: { padding: 16, gap: 10, flexGrow: 1 },
  empty: {
    ...theme.typography.helper,
    color: theme.colors.textSecondary,
    textAlign: 'center',
    marginTop: 40,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    backgroundColor: theme.colors.surface,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingLeft: 12,
  },
  rowText: { flex: 1, gap: 3 },
  title: { fontFamily: fonts.bodyMedium, fontSize: 14, color: theme.colors.textPrimary },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  time: { ...theme.typography.helper, color: theme.colors.textSecondary },
  yearBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: '#FFF9E6',
    borderWidth: 1,
    borderColor: '#E8D4A2',
  },
  yearBadgeText: {
    fontFamily: fonts.bodySemi,
    fontSize: 10.5,
    color: '#8B1E1E',
  },
  actionIconBtn: {
    width: 40,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  modalCard: {
    width: '100%',
    maxWidth: 440,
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
    marginBottom: 12,
  },
  modalTitle: {
    flex: 1,
    fontFamily: fonts.serifBold,
    fontSize: 17,
    lineHeight: 23,
    color: theme.colors.primaryDark,
  },
  renameInput: {
    minHeight: 46,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.inputBackground,
    paddingHorizontal: 12,
    fontFamily: fonts.body,
    fontSize: 14,
    color: theme.colors.textPrimary,
  },
  modalFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  cancelBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontFamily: fonts.bodySemi,
    fontSize: 13.5,
    color: theme.colors.textSecondary,
  },
  saveBtn: {
    flex: 1.3,
    minHeight: 42,
    borderRadius: 10,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: {
    fontFamily: fonts.bodyBold,
    fontSize: 13.5,
    color: '#FFFFFF',
  },
});

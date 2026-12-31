import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CornerDownRight,
  ExternalLink,
  Info,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  ThumbsUp,
  X,
} from 'lucide-react';
import type {
  SocialCommentCapabilities,
  SocialWallPost,
  UnifiedSocialComment,
} from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { socialApi } from '../../lib/socialApi.ts';

interface ExpandableCommentThreadProps {
  post: SocialWallPost;
  lang: Lang;
  canManage: boolean;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onCommentCountDelta?: (postId: string, delta: number) => void;
}

function isSafeExternalUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatCommentTime(iso: string | undefined, isAr: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins >= 0 && mins < 1) return isAr ? 'الآن' : 'Just now';
  if (mins >= 1 && mins < 60) return isAr ? `منذ ${mins} د` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs >= 1 && hrs < 24) return isAr ? `منذ ${hrs} س` : `${hrs}h ago`;
  return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function AuthorAvatar({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  const safeAvatar = isSafeExternalUrl(avatarUrl) ? avatarUrl : undefined;
  const initials = (name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || '?';

  if (safeAvatar) {
    return (
      <img
        src={safeAvatar}
        alt={name}
        className="w-7 h-7 rounded-full object-cover shrink-0 border"
        style={{ borderColor: 'var(--ar-border)' }}
        loading="lazy"
      />
    );
  }
  return (
    <div
      className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-[11px] font-bold"
      style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
    >
      {initials}
    </div>
  );
}

export function ExpandableCommentThread({
  post,
  lang,
  canManage,
  onToast,
  onCommentCountDelta,
}: ExpandableCommentThreadProps) {
  const isAr = lang === 'ar';
  const [comments, setComments] = useState<UnifiedSocialComment[]>([]);
  const [capabilities, setCapabilities] = useState<SocialCommentCapabilities>(post.commentCapabilities);
  const [moderationView, setModerationView] = useState<'published' | 'heldForReview'>('published');
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Top-level new comment state
  const [newCommentText, setNewCommentText] = useState('');
  const [postingTopLevel, setPostingTopLevel] = useState(false);

  // Inline reply state
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  // Moderation / Like busy state
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});

  const loadComments = useCallback(
    async (opts?: { pageToken?: string; append?: boolean; view?: 'published' | 'heldForReview' }) => {
      const targetView = opts?.view ?? moderationView;
      if (opts?.append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await socialApi.getWallComments({
          accountId: post.accountId,
          postId: post.nativePostId,
          pageToken: opts?.pageToken,
          moderationStatus: post.platform === 'youtube' ? targetView : 'published',
        });
        setCapabilities(res.capabilities);
        setNextPageToken(res.nextPageToken);
        setComments((prev) => {
          if (!opts?.append) return res.comments;
          const existingIds = new Set(prev.map((c) => c.nativeCommentId));
          const fresh = res.comments.filter((c) => !existingIds.has(c.nativeCommentId));
          return [...prev, ...fresh];
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر تحميل التعليقات.'
              : 'Failed to load comments.'
        );
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [post.accountId, post.nativePostId, post.platform, moderationView, isAr]
  );

  useEffect(() => {
    if (!post.commentCapabilities.list.supported) {
      setLoading(false);
      setCapabilities(post.commentCapabilities);
      return;
    }
    void loadComments({ view: moderationView });
  }, [post.accountId, post.nativePostId, post.commentCapabilities, moderationView, loadComments]);

  const handleSendReply = async (parentCommentId: string) => {
    const clean = replyText.trim();
    if (!clean) return;
    setSendingReply(true);
    try {
      await socialApi.replyWallComment({
        accountId: post.accountId,
        postId: post.nativePostId,
        commentId: parentCommentId,
        text: clean,
      });
      setReplyText('');
      setReplyingToId(null);
      onToast(isAr ? 'تم إرسال الرد بنجاح.' : 'Reply posted successfully.');
      onCommentCountDelta?.(post.id, 1);
      await loadComments({ view: moderationView });
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'فشل إرسال الرد.' : 'Failed to send reply.', 'err');
    } finally {
      setSendingReply(false);
    }
  };

  const handleCreateTopLevel = async () => {
    const clean = newCommentText.trim();
    if (!clean) return;
    setPostingTopLevel(true);
    try {
      await socialApi.createWallComment({
        accountId: post.accountId,
        postId: post.nativePostId,
        text: clean,
      });
      setNewCommentText('');
      onToast(isAr ? 'تم نشر التعليق بنجاح.' : 'Comment published successfully.');
      onCommentCountDelta?.(post.id, 1);
      await loadComments({ view: moderationView });
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'فشل نشر التعليق.' : 'Failed to publish comment.', 'err');
    } finally {
      setPostingTopLevel(false);
    }
  };

  const handleModerate = async (commentId: string, action: 'approve' | 'reject' | 'like') => {
    setBusyActionId(`${commentId}:${action}`);
    try {
      await socialApi.moderateWallComment(commentId, {
        accountId: post.accountId,
        action,
      });
      if (action === 'like') {
        setLikedIds((prev) => ({ ...prev, [commentId]: true }));
        onToast(isAr ? 'تم الإعجاب بالتعليق.' : 'Comment liked.');
      } else {
        onToast(
          action === 'approve'
            ? isAr
              ? 'تمت الموافقة على التعليق ونشره.'
              : 'Comment approved and published.'
            : isAr
              ? 'تم رفض التعليق وإخفاؤه.'
              : 'Comment rejected.'
        );
        await loadComments({ view: moderationView });
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setBusyActionId(null);
    }
  };

  const renderCommentNode = (comment: UnifiedSocialComment, isNested = false) => {
    const isReplyingHere = replyingToId === comment.nativeCommentId;
    const isBiz = Boolean(comment.isBusinessAccount);
    const hasLiked = Boolean(likedIds[comment.nativeCommentId]);

    return (
      <div
        key={comment.id}
        className={`${isNested ? 'ps-4 ms-3 border-s' : ''}`}
        style={isNested ? { borderColor: 'var(--ar-border)' } : undefined}
      >
        <div
          className="rounded-lg p-3 transition-colors"
          style={{
            backgroundColor: isBiz ? 'rgba(244, 183, 49, 0.09)' : 'var(--ar-surface)',
            border: isBiz ? '1px solid rgba(244, 183, 49, 0.42)' : '1px solid var(--ar-border-subtle)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <AuthorAvatar name={comment.author.name} avatarUrl={comment.author.avatarUrl} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {isSafeExternalUrl(comment.author.profileUrl) ? (
                    <a
                      href={comment.author.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-semibold hover:underline truncate inline-flex items-center gap-1"
                      style={{ color: 'var(--ar-text)' }}
                    >
                      <span>{comment.author.name}</span>
                      <ExternalLink className="w-2.5 h-2.5 opacity-60 shrink-0" />
                    </a>
                  ) : (
                    <span className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                      {comment.author.name}
                    </span>
                  )}
                  {isBiz && (
                    <span
                      className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--ar-primary)', color: '#1C1B2E' }}
                    >
                      {isAr ? 'حسابك' : 'Channel'}
                    </span>
                  )}
                  {comment.moderationStatus === 'heldForReview' && (
                    <span
                      className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}
                    >
                      {isAr ? 'بانتظار المراجعة' : 'Held for Review'}
                    </span>
                  )}
                </div>
                <span className="text-[11px] tabular-nums shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                  {formatCommentTime(comment.timestamp, isAr)}
                </span>
              </div>

              <p
                className="text-xs leading-relaxed whitespace-pre-wrap break-words"
                style={{ color: 'var(--ar-text)' }}
              >
                {comment.text}
              </p>

              {/* Comment Action Row */}
              <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
                {typeof comment.likeCount === 'number' && (
                  <span className="inline-flex items-center gap-1 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    <ThumbsUp className="w-3 h-3" />
                    <span>{comment.likeCount.toLocaleString()}</span>
                  </span>
                )}

                {/* Real Facebook comment like vs honest disabled notice on other platforms */}
                {canManage && comment.actions.canLike && (
                  <button
                    type="button"
                    disabled={busyActionId === `${comment.nativeCommentId}:like` || hasLiked}
                    onClick={() => void handleModerate(comment.nativeCommentId, 'like')}
                    className="inline-flex items-center gap-1 font-medium cursor-pointer hover:underline disabled:opacity-60"
                    style={{ color: hasLiked ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)' }}
                  >
                    <ThumbsUp className="w-3 h-3" />
                    <span>{hasLiked ? (isAr ? 'أُعجبت به' : 'Liked') : isAr ? 'إعجاب' : 'Like'}</span>
                  </button>
                )}

                {canManage && comment.actions.canReply && (
                  <button
                    type="button"
                    onClick={() => {
                      setReplyingToId(isReplyingHere ? null : comment.nativeCommentId);
                      setReplyText('');
                    }}
                    className="inline-flex items-center gap-1 font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--ar-text-secondary)' }}
                  >
                    <CornerDownRight className="w-3 h-3" />
                    <span>{isAr ? 'رد' : 'Reply'}</span>
                  </button>
                )}

                {/* YouTube Moderation Actions */}
                {canManage && comment.actions.canModerate && comment.moderationStatus === 'heldForReview' && (
                  <>
                    <button
                      type="button"
                      disabled={busyActionId !== null}
                      onClick={() => void handleModerate(comment.nativeCommentId, 'approve')}
                      className="inline-flex items-center gap-1 font-semibold cursor-pointer hover:underline"
                      style={{ color: 'var(--ar-success)' }}
                    >
                      <Check className="w-3 h-3" />
                      <span>{isAr ? 'موافقة' : 'Approve'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyActionId !== null}
                      onClick={() => void handleModerate(comment.nativeCommentId, 'reject')}
                      className="inline-flex items-center gap-1 font-semibold cursor-pointer hover:underline"
                      style={{ color: 'var(--ar-danger)' }}
                    >
                      <X className="w-3 h-3" />
                      <span>{isAr ? 'رفض' : 'Reject'}</span>
                    </button>
                  </>
                )}
              </div>

              {/* Inline Reply Composer */}
              {isReplyingHere && (
                <div className="pt-2 flex items-center gap-2">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendReply(comment.nativeCommentId);
                      }
                    }}
                    placeholder={
                      isAr
                        ? `اكتب ردك على ${comment.author.name}...`
                        : `Write a reply to ${comment.author.name}...`
                    }
                    className="ar-input flex-1 rounded-lg px-3 py-1.5 text-xs"
                    disabled={sendingReply}
                    autoFocus
                  />
                  <button
                    type="button"
                    disabled={sendingReply || !replyText.trim()}
                    onClick={() => void handleSendReply(comment.nativeCommentId)}
                    className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {sendingReply ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>{isAr ? 'إرسال' : 'Send'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Nested Replies */}
        {comment.replies && comment.replies.length > 0 && (
          <div className="mt-2 space-y-2">
            {comment.replies.map((reply) => renderCommentNode(reply, true))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="border-t px-4 py-3.5 space-y-3"
      style={{
        borderColor: 'var(--ar-border)',
        backgroundColor: 'var(--ar-surface-muted)',
      }}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
          <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'التعليقات والردود' : 'Comments & Replies'}
          </span>
          {post.platform === 'youtube' && capabilities.moderate.supported && (
            <div
              className="inline-flex rounded-lg p-0.5 text-[11px] border"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <button
                type="button"
                onClick={() => setModerationView('published')}
                className="px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors"
                style={{
                  backgroundColor: moderationView === 'published' ? 'var(--ar-primary-soft)' : 'transparent',
                  color: moderationView === 'published' ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)',
                }}
              >
                {isAr ? 'المنشورة' : 'Published'}
              </button>
              <button
                type="button"
                onClick={() => setModerationView('heldForReview')}
                className="px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors inline-flex items-center gap-1"
                style={{
                  backgroundColor: moderationView === 'heldForReview' ? 'var(--ar-warning-soft)' : 'transparent',
                  color: moderationView === 'heldForReview' ? 'var(--ar-warning)' : 'var(--ar-text-muted)',
                }}
              >
                <ShieldAlert className="w-3 h-3" />
                <span>{isAr ? 'قيد المراجعة' : 'Held for Review'}</span>
              </button>
            </div>
          )}
        </div>

        {capabilities.list.supported && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadComments({ view: moderationView })}
            className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-50"
            style={{ color: 'var(--ar-text-secondary)' }}
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث' : 'Refresh'}</span>
          </button>
        )}
      </div>

      {/* Platform Limitation Honesty Note (when comment liking or listing isn't supported) */}
      {!capabilities.list.supported ? (
        <div
          className="rounded-lg p-3 border flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-border)',
            color: 'var(--ar-text-secondary)',
          }}
        >
          <Info className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-primary-ink)' }} />
          <div>
            <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'إدارة التعليقات غير مدعومة عبر واجهة هذه المنصة' : 'Comments Unavailable via Platform API'}
            </div>
            <p className="mt-0.5 text-[11px]">{capabilities.list.reason}</p>
          </div>
        </div>
      ) : (
        <>
          {/* Top-level Comment Composer (YouTube + Facebook when authorized) */}
          {canManage && capabilities.createTopLevel.supported && moderationView === 'published' && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newCommentText}
                onChange={(e) => setNewCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleCreateTopLevel();
                  }
                }}
                placeholder={
                  isAr
                    ? `أضف تعليقاً باسم ${post.accountName}...`
                    : `Add a comment as ${post.accountName}...`
                }
                className="ar-input flex-1 rounded-lg px-3 py-2 text-xs"
                disabled={postingTopLevel}
              />
              <button
                type="button"
                disabled={postingTopLevel || !newCommentText.trim()}
                onClick={() => void handleCreateTopLevel()}
                className="ar-btn-primary px-3 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {postingTopLevel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{isAr ? 'تعليق' : 'Comment'}</span>
              </button>
            </div>
          )}

          {/* Capability notice for YouTube / Instagram where comment-liking isn't available */}
          {!capabilities.like.supported && post.platform === 'youtube' && (
            <div
              className="text-[11px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-md"
              style={{ backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text-muted)' }}
            >
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isAr
                  ? 'ملاحظة: لا توفر واجهة YouTube Data API v3 خيار الإعجاب بالتعليقات؛ الرد وإضافة التعليقات والمراجعة مدعومة بالكامل.'
                  : capabilities.like.reason}
              </span>
            </div>
          )}

          {loading ? (
            <div className="py-5 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{isAr ? 'جاري تحميل التعليقات...' : 'Loading comments...'}</span>
            </div>
          ) : error ? (
            <div
              className="rounded-lg p-3 border flex items-start justify-between gap-3 text-xs"
              style={{
                backgroundColor: 'var(--ar-danger-soft)',
                borderColor: 'var(--ar-danger)',
                color: 'var(--ar-danger)',
              }}
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadComments({ view: moderationView })}
                className="underline font-semibold shrink-0 cursor-pointer"
              >
                {isAr ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          ) : comments.length === 0 ? (
            <div className="py-5 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {moderationView === 'heldForReview'
                ? isAr
                  ? 'لا توجد تعليقات معلّقة للمراجعة على هذا الفيديو.'
                  : 'No comments currently held for review on this video.'
                : isAr
                  ? 'لا توجد تعليقات بعد على هذا المنشور.'
                  : 'No comments on this post yet.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {comments.map((comment) => renderCommentNode(comment, false))}
            </div>
          )}

          {nextPageToken && !loading && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadComments({ pageToken: nextPageToken, append: true, view: moderationView })}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {loadingMore ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                <span>{isAr ? 'تحميل المزيد من التعليقات' : 'Load more comments'}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

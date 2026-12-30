import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  FileSpreadsheet,
  MessageSquare,
  Paperclip,
  Plus,
  Search,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  Contact,
  Opportunity,
  StorageFileRecord,
  Task,
  TaskPriority,
  TeamMemberPerformance,
  TeamNotification,
  TeamTaskNote,
  TeamUser,
} from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { teamApi, type TaskSummaryCounts } from '../lib/teamApi.ts';
import { formatCurrency } from '../lib/format.ts';
import { productivityApi, type SavedViewFilters } from '../lib/productivityApi.ts';
import { MarkaFilePickerModal } from '../components/storage/MarkaFilePickerModal.tsx';
import { ContextualTipBanner } from '../components/productivity/ContextualHelp.tsx';
import { SavedViewsBar } from '../components/productivity/SavedViewsBar.tsx';
import { BulkActionsBar, type BulkActionControl } from '../components/productivity/BulkActionsBar.tsx';
import { SmartEmptyState } from '../components/productivity/SmartEmptyState.tsx';
import { ImportAssistantModal } from '../components/productivity/ImportAssistantModal.tsx';

interface TeamPageProps {
  tenantId: string;
  contacts: Contact[];
  opportunities: Opportunity[];
  users: TeamUser[];
  currency: string;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

type TeamTab = 'my' | 'team' | 'today' | 'upcoming' | 'overdue' | 'completed' | 'notifications' | 'performance';

const PRIORITY_COLORS: Record<TaskPriority, string> = {
  low: '#64748b',
  medium: '#2563eb',
  high: '#d97706',
  urgent: '#dc2626',
};

export function TeamPage({
  tenantId,
  contacts,
  opportunities,
  users,
  currency,
  lang,
  onToast,
}: TeamPageProps) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<TeamTab>('my');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [assigneeFilter, setAssigneeFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkPriority, setBulkPriority] = useState('');
  const [bulkDueDate, setBulkDueDate] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [notesByTask, setNotesByTask] = useState<Record<string, TeamTaskNote[]>>({});
  const [summary, setSummary] = useState<TaskSummaryCounts>({ myOpen: 0, teamOpen: 0, today: 0, overdue: 0, completed: 0 });
  const [notifications, setNotifications] = useState<TeamNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [performance, setPerformance] = useState<TeamMemberPerformance[]>([]);
  const [loading, setLoading] = useState(true);

  // Create task modal
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueAt, setDueAt] = useState(() => new Date(Date.now() + 86_400_000).toISOString().slice(0, 16));
  const [assignedUserId, setAssignedUserId] = useState(users[0]?.id || '');
  const [contactId, setContactId] = useState('');
  const [opportunityId, setOpportunityId] = useState('');
  const [attachments, setAttachments] = useState<StorageFileRecord[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Active task note drawer
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [noteInput, setNoteInput] = useState('');

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const view = ['my', 'team', 'today', 'upcoming', 'overdue', 'completed'].includes(tab) ? tab : 'team';
      const [taskRes, notifRes] = await Promise.all([
        teamApi.listTasks({ view, search: search.trim() || undefined }),
        teamApi.listNotifications(),
      ]);
      setTasks(taskRes.tasks);
      setNotesByTask(taskRes.notesByTask);
      setSummary(taskRes.summary);
      setNotifications(notifRes.notifications);
      setUnreadCount(notifRes.unreadCount);
      if (tab === 'performance') {
        const perfRes = await teamApi.getPerformance();
        setPerformance(perfRes.members);
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to load team data.', 'err');
    } finally {
      setLoading(false);
    }
  }, [tab, search, onToast]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await teamApi.createTask({
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        dueAt: new Date(dueAt).toISOString(),
        assignedUserId: assignedUserId || undefined,
        contactId: contactId || undefined,
        opportunityId: opportunityId || undefined,
        attachmentFileIds: attachments.map((f) => f.id),
      });
      onToast?.(isAr ? 'تمت إضافة المهمة.' : 'Task created.', 'ok');
      setCreateOpen(false);
      setTitle('');
      setDescription('');
      setAttachments([]);
      await loadTasks();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to create task.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function toggleDone(task: Task) {
    try {
      await teamApi.updateTask(task.id, { status: task.status === 'done' ? 'open' : 'done' });
      await loadTasks();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask || !noteInput.trim()) return;
    try {
      await teamApi.addTaskNote(selectedTask.id, noteInput.trim());
      setNoteInput('');
      await loadTasks();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to add internal note.', 'err');
    }
  }

  const tabs: Array<{ key: TeamTab; labelEn: string; labelAr: string; badge?: number }> = [
    { key: 'my', labelEn: 'My Tasks', labelAr: 'مهامي', badge: summary.myOpen },
    { key: 'team', labelEn: 'Team Tasks', labelAr: 'مهام الفريق', badge: summary.teamOpen },
    { key: 'today', labelEn: 'Today', labelAr: 'اليوم', badge: summary.today },
    { key: 'upcoming', labelEn: 'Upcoming', labelAr: 'القادمة' },
    { key: 'overdue', labelEn: 'Overdue', labelAr: 'المتأخرة', badge: summary.overdue },
    { key: 'completed', labelEn: 'Completed', labelAr: 'المكتملة', badge: summary.completed },
    { key: 'notifications', labelEn: 'Notifications', labelAr: 'الإشعارات', badge: unreadCount },
    { key: 'performance', labelEn: 'Performance', labelAr: 'أداء الفريق' },
  ];

  const isTaskTab = ['my', 'team', 'today', 'upcoming', 'overdue', 'completed'].includes(tab);

  const visibleTasks = useMemo(() => {
    return tasks.filter((tk) => {
      if (priorityFilter !== 'all' && (tk.priority || 'medium') !== priorityFilter) return false;
      if (assigneeFilter !== 'all') {
        if (assigneeFilter === 'unassigned' && tk.assignedUserId) return false;
        if (assigneeFilter !== 'unassigned' && tk.assignedUserId !== assigneeFilter) return false;
      }
      return true;
    });
  }, [tasks, priorityFilter, assigneeFilter]);

  const currentFilters: SavedViewFilters = useMemo(
    () => ({
      teamView: isTaskTab ? tab : undefined,
      search: search || undefined,
      priority: priorityFilter !== 'all' ? priorityFilter : undefined,
      assignedUserId: assigneeFilter !== 'all' ? assigneeFilter : undefined,
    }),
    [isTaskTab, tab, search, priorityFilter, assigneeFilter]
  );

  const bulkActions: BulkActionControl[] = [
    ...(bulkAssignee
      ? [
          {
            id: 'assign',
            labelEn: 'Assign',
            labelAr: 'إسناد',
            onExecute: () =>
              productivityApi.bulkTasks(selectedIds, 'assign', {
                assignedUserId: bulkAssignee === '__none__' ? null : bulkAssignee,
              }),
          },
        ]
      : []),
    ...(bulkStatus
      ? [
          {
            id: 'status',
            labelEn: 'Set Status',
            labelAr: 'تغيير الحالة',
            onExecute: () => productivityApi.bulkTasks(selectedIds, 'status', { status: bulkStatus }),
          },
        ]
      : []),
    ...(bulkPriority
      ? [
          {
            id: 'priority',
            labelEn: 'Set Priority',
            labelAr: 'الأولوية',
            onExecute: () => productivityApi.bulkTasks(selectedIds, 'priority', { priority: bulkPriority }),
          },
        ]
      : []),
    ...(bulkDueDate
      ? [
          {
            id: 'due_date',
            labelEn: 'Set Due Date',
            labelAr: 'تاريخ الاستحقاق',
            onExecute: () =>
              productivityApi.bulkTasks(selectedIds, 'due_date', {
                dueAt: new Date(bulkDueDate).toISOString(),
              }),
          },
        ]
      : []),
    {
      id: 'delete',
      labelEn: 'Delete',
      labelAr: 'حذف',
      destructive: true,
      onExecute: () => productivityApi.bulkTasks(selectedIds, 'delete'),
    },
  ];

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الفريق والمهام' : 'Team & Tasks'}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'تنظيم مهام الفريق والملاحظات الداخلية والإشعارات ومتابعة الأداء.' : 'Coordinate tasks, internal notes with @mentions, notifications, and team workload.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
          >
            <FileSpreadsheet size={14} />
            {isAr ? 'استيراد مهام' : 'Import Tasks'}
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium text-white cursor-pointer"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            <Plus size={15} />
            {isAr ? 'مهمة جديدة' : 'New Task'}
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 rounded-xl overflow-x-auto" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => {
              setTab(item.key);
              setSelectedIds([]);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
            style={
              tab === item.key
                ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                : { color: 'var(--ar-text-muted)' }
            }
          >
            {isAr ? item.labelAr : item.labelEn}
            {typeof item.badge === 'number' && item.badge > 0 && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold"
                style={{
                  backgroundColor: item.key === 'overdue' ? 'rgba(239,68,68,0.16)' : 'rgba(59,130,246,0.14)',
                  color: item.key === 'overdue' ? '#dc2626' : '#2563eb',
                }}
              >
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Task Views */}
      {isTaskTab && (
        <div className="space-y-3">
          <ContextualTipBanner
            tipId="tasks_productivity_tip"
            titleEn="Work faster"
            titleAr="أنجز بسرعة"
            bodyEn="Save your favorite task filters as Views, select multiple tasks for bulk updates, or import task lists from Excel/CSV."
            bodyAr="احفظ فلاتر المهام كعروض جاهزة، وحدد عدة مهام لتعديلها جماعيًا، أو استورد قوائم المهام من Excel وCSV."
            lang={lang}
          />
          <SavedViewsBar
            entity="tasks"
            currentFilters={currentFilters}
            lang={lang}
            onApplyFilters={(filters) => {
              if (filters.teamView && ['my', 'team', 'today', 'upcoming', 'overdue', 'completed'].includes(filters.teamView)) {
                setTab(filters.teamView as TeamTab);
              }
              setSearch(filters.search || '');
              setPriorityFilter(filters.priority || 'all');
              setAssigneeFilter(filters.assignedUserId || 'all');
            }}
            onToast={onToast}
          />

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search size={14} className="absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--ar-text-muted)' }} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isAr ? 'ابحث في المهام...' : 'Search tasks...'}
                className="w-full ps-9 pe-3 py-2 rounded-lg border text-sm"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="ar-input h-9 rounded-lg px-2.5 text-xs"
            >
              <option value="all">{isAr ? 'كل الأولويات' : 'All priorities'}</option>
              <option value="low">{isAr ? 'منخفضة' : 'Low'}</option>
              <option value="medium">{isAr ? 'متوسطة' : 'Medium'}</option>
              <option value="high">{isAr ? 'مرتفعة' : 'High'}</option>
              <option value="urgent">{isAr ? 'عاجلة' : 'Urgent'}</option>
            </select>
            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="ar-input h-9 rounded-lg px-2.5 text-xs"
            >
              <option value="all">{isAr ? 'كل الأعضاء' : 'All assignees'}</option>
              <option value="unassigned">{isAr ? 'غير مسند' : 'Unassigned'}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>

          <BulkActionsBar
            selectedCount={selectedIds.length}
            totalMatchingCount={visibleTasks.length}
            onSelectAllMatching={() => setSelectedIds(visibleTasks.map((t) => t.id))}
            onClearSelection={() => setSelectedIds([])}
            actions={bulkActions}
            lang={lang}
            extraControls={
              <>
                <select
                  value={bulkAssignee}
                  onChange={(e) => setBulkAssignee(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'المسؤول...' : 'Owner...'}</option>
                  <option value="__none__">{isAr ? 'إلغاء الإسناد' : 'Unassign'}</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
                <select
                  value={bulkStatus}
                  onChange={(e) => setBulkStatus(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'الحالة...' : 'Status...'}</option>
                  <option value="open">{isAr ? 'مفتوحة' : 'Open'}</option>
                  <option value="in_progress">{isAr ? 'قيد التنفيذ' : 'In Progress'}</option>
                  <option value="done">{isAr ? 'مكتملة' : 'Done'}</option>
                  <option value="cancelled">{isAr ? 'ملغاة' : 'Cancelled'}</option>
                </select>
                <select
                  value={bulkPriority}
                  onChange={(e) => setBulkPriority(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'الأولوية...' : 'Priority...'}</option>
                  <option value="low">{isAr ? 'منخفضة' : 'Low'}</option>
                  <option value="medium">{isAr ? 'متوسطة' : 'Medium'}</option>
                  <option value="high">{isAr ? 'مرتفعة' : 'High'}</option>
                  <option value="urgent">{isAr ? 'عاجلة' : 'Urgent'}</option>
                </select>
                <input
                  type="date"
                  value={bulkDueDate}
                  onChange={(e) => setBulkDueDate(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                />
              </>
            }
            onComplete={(res) => {
              if (res.succeeded > 0) {
                setSelectedIds([]);
                void loadTasks();
              }
            }}
          />

          {loading ? (
            <div className="py-12 text-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'جاري التحميل...' : 'Loading tasks...'}</div>
          ) : visibleTasks.length === 0 ? (
            <SmartEmptyState
              compact
              icon={CheckSquare}
              title={isAr ? 'لا توجد مهام في هذا العرض' : 'No tasks in this view'}
              description={
                isAr
                  ? 'أنشئ مهمة جديدة لتنسيق متابعات الفريق أو استورد المهام من ملف Excel/CSV.'
                  : 'Create a task to coordinate follow-ups or import tasks from an Excel/CSV file.'
              }
              primaryLabel={isAr ? 'مهمة جديدة' : 'New Task'}
              onPrimary={() => setCreateOpen(true)}
              secondaryLabel={isAr ? 'استيراد مهام' : 'Import Tasks'}
              onSecondary={() => setShowImport(true)}
            />
          ) : (
            <div className="space-y-2">
              {visibleTasks.map((task) => {
                const assignee = users.find((u) => u.id === task.assignedUserId);
                const contact = contacts.find((c) => c.id === task.contactId);
                const opp = opportunities.find((o) => o.id === task.opportunityId);
                const prio = task.priority || 'medium';
                const notes = notesByTask[task.id] || [];
                const overdue = task.status !== 'done' && task.status !== 'cancelled' && Date.parse(task.dueAt) < Date.now();
                const checked = selectedIds.includes(task.id);
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3"
                    style={{
                      backgroundColor: checked ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                      borderColor: checked ? 'var(--ar-primary)' : 'var(--ar-border)',
                    }}
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedIds((prev) =>
                            prev.includes(task.id) ? prev.filter((x) => x !== task.id) : [...prev, task.id]
                          )
                        }
                        className="mt-1"
                        aria-label={`Select ${task.title}`}
                      />
                      <button type="button" onClick={() => void toggleDone(task)} className="mt-0.5 cursor-pointer" style={{ color: task.status === 'done' ? '#059669' : 'var(--ar-text-muted)' }}>
                        {task.status === 'done' ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className={`text-sm font-semibold ${task.status === 'done' ? 'line-through opacity-60' : ''}`} style={{ color: 'var(--ar-text)' }}>
                          {task.title}
                        </div>
                        {task.description && <p className="text-xs mt-0.5 line-clamp-1" style={{ color: 'var(--ar-text-muted)' }}>{task.description}</p>}
                        <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                          <span className="font-semibold uppercase" style={{ color: PRIORITY_COLORS[prio] }}>{prio}</span>
                          <span className="flex items-center gap-1" style={{ color: overdue ? '#dc2626' : undefined }}>
                            <Clock size={11} /> {task.dueAt.slice(0, 10)}
                          </span>
                          {assignee && <span>• {assignee.name}</span>}
                          {contact && <span>• {contact.name}</span>}
                          {opp && <span>• {opp.title}</span>}
                          {task.attachmentFileIds && task.attachmentFileIds.length > 0 && (
                            <span className="flex items-center gap-0.5"><Paperclip size={11} /> {task.attachmentFileIds.length}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedTask(task)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                      >
                        <MessageSquare size={12} /> {notes.length}
                      </button>
                      <button
                        type="button"
                        onClick={() => void teamApi.deleteTask(task.id).then(loadTasks)}
                        className="p-1.5 rounded-lg text-rose-500 cursor-pointer"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Notifications */}
      {tab === 'notifications' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void teamApi.markAllNotificationsRead().then(loadTasks)}
              className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              {isAr ? 'تحديد الكل كمقروء' : 'Mark all read'}
            </button>
          </div>
          {notifications.length === 0 ? (
            <div className="rounded-xl border p-12 text-center text-sm" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
              <Bell size={22} className="mx-auto mb-2 opacity-50" />
              {isAr ? 'لا توجد إشعارات.' : 'No notifications.'}
            </div>
          ) : (
            <div className="space-y-2">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  onClick={() => {
                    if (!n.readAt) void teamApi.markNotificationRead(n.id).then(loadTasks);
                  }}
                  className="rounded-xl border p-3.5 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: n.readAt ? 'var(--ar-border)' : 'var(--ar-primary)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>{n.title}</span>
                    <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{n.createdAt.slice(0, 16).replace('T', ' ')}</span>
                  </div>
                  <div className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>{n.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Performance */}
      {tab === 'performance' && (
        <div className="rounded-xl border overflow-x-auto" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-xs" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <th className="text-start p-3 flex items-center gap-1.5"><Users size={13} /> {isAr ? 'عضو الفريق' : 'Member'}</th>
                <th className="text-end p-3">{isAr ? 'المهام المسندة' : 'Assigned'}</th>
                <th className="text-end p-3">{isAr ? 'المكتملة' : 'Completed'}</th>
                <th className="text-end p-3">{isAr ? 'المتأخرة' : 'Overdue'}</th>
                <th className="text-end p-3">{isAr ? 'الفرص' : 'Deals'}</th>
                <th className="text-end p-3">{isAr ? 'الإيرادات المغلقة' : 'Won Revenue'}</th>
                <th className="text-end p-3">{isAr ? 'المواعيد' : 'Bookings'}</th>
              </tr>
            </thead>
            <tbody>
              {performance.map((m) => (
                <tr key={m.userId} className="border-b last:border-b-0" style={{ borderColor: 'var(--ar-border)' }}>
                  <td className="p-3">
                    <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>{m.name}</div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{m.role} • {m.email}</div>
                  </td>
                  <td className="p-3 text-end" style={{ color: 'var(--ar-text)' }}>{m.assignedTasksCount}</td>
                  <td className="p-3 text-end text-emerald-600 font-semibold">{m.completedTasksCount}</td>
                  <td className="p-3 text-end font-semibold" style={{ color: m.overdueTasksCount > 0 ? '#dc2626' : 'var(--ar-text-muted)' }}>{m.overdueTasksCount}</td>
                  <td className="p-3 text-end" style={{ color: 'var(--ar-text)' }}>{m.wonOpportunitiesCount}/{m.opportunitiesCount}</td>
                  <td className="p-3 text-end font-semibold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(m.wonRevenue, currency)}</td>
                  <td className="p-3 text-end" style={{ color: 'var(--ar-text)' }}>{m.appointmentsCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Create Task Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreateTask}
            className="w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-xl"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold" style={{ color: 'var(--ar-text)' }}>{isAr ? 'مهمة جديدة' : 'New Task'}</h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="p-1 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}><X size={16} /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'عنوان المهمة' : 'Title'}</label>
                <input required value={title} onChange={(e) => setTitle(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الأولوية' : 'Priority'}</label>
                <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="low">{isAr ? 'منخفضة' : 'Low'}</option>
                  <option value="medium">{isAr ? 'متوسطة' : 'Medium'}</option>
                  <option value="high">{isAr ? 'عالية' : 'High'}</option>
                  <option value="urgent">{isAr ? 'عاجلة' : 'Urgent'}</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'تاريخ الاستحقاق' : 'Due Date'}</label>
                <input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'إسناد إلى' : 'Assign To'}</label>
                <select value={assignedUserId} onChange={(e) => setAssignedUserId(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'جهة الاتصال' : 'Contact (optional)'}</label>
                <select value={contactId} onChange={(e) => setContactId(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="">—</option>
                  {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الفرصة البيعية' : 'Opportunity (optional)'}</label>
                <select value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="">—</option>
                  {opportunities.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'تفاصيل إضافية' : 'Description'}</label>
                <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                >
                  <Paperclip size={13} />
                  {isAr ? `إرفاق ملفات من التخزين (${attachments.length})` : `Attach from Storage (${attachments.length})`}
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="px-3.5 py-2 rounded-lg border text-sm cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium text-white cursor-pointer" style={{ backgroundColor: 'var(--ar-primary)' }}>{saving ? '...' : isAr ? 'حفظ' : 'Create Task'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Internal Notes Drawer */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            className="w-full max-w-md rounded-2xl border p-5 space-y-4 shadow-xl"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>{selectedTask.title}</h3>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'ملاحظات داخلية للفريق فقط (اكتب @ لذكر زميل)' : 'Internal team notes only — use @name to mention'}
                </div>
              </div>
              <button type="button" onClick={() => setSelectedTask(null)} className="p-1 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}><X size={16} /></button>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {(notesByTask[selectedTask.id] || []).length === 0 ? (
                <div className="text-xs py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'لا توجد ملاحظات بعد.' : 'No internal notes yet.'}</div>
              ) : (
                (notesByTask[selectedTask.id] || []).map((n) => (
                  <div key={n.id} className="rounded-lg p-2.5 text-xs" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                    <div className="flex justify-between mb-1">
                      <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{n.authorName}</span>
                      <span style={{ color: 'var(--ar-text-muted)' }}>{n.createdAt.slice(0, 16).replace('T', ' ')}</span>
                    </div>
                    <div style={{ color: 'var(--ar-text)' }}>{n.body}</div>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={handleAddNote} className="flex items-center gap-2">
              <input
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={isAr ? 'أضف ملاحظة داخلية...' : 'Write an internal note...'}
                className="flex-1 px-3 py-2 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
              <button type="submit" className="p-2 rounded-lg text-white cursor-pointer" style={{ backgroundColor: 'var(--ar-primary)' }}>
                <Send size={14} />
              </button>
            </form>
          </div>
        </div>
      )}

      {pickerOpen && (
        <MarkaFilePickerModal
          open={pickerOpen}
          language={lang}
          multiple={true}
          onClose={() => setPickerOpen(false)}
          onSelect={(files: StorageFileRecord[]) => {
            setAttachments(files);
            setPickerOpen(false);
          }}
        />
      )}
      <ImportAssistantModal
        open={showImport}
        entity="tasks"
        lang={lang}
        onClose={() => setShowImport(false)}
        onCompleted={() => {
          void loadTasks();
        }}
      />
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Copy,
  ExternalLink,
  FileSpreadsheet,
  ListTodo,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Video,
} from 'lucide-react';
import type { Lang } from '../lib/i18n.ts';

export interface WorkspaceConfirmAction {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

interface ExtraTabProps {
  lang: Lang;
  searchQuery: string;
  fetchWithToken: (url: string, init?: RequestInit) => Promise<Response>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onRequestConfirm: (dialog: WorkspaceConfirmAction) => void;
  setBusyAction: (busy: boolean) => void;
  closeConfirm: () => void;
}

// =============================================================================
// 1. GOOGLE SHEETS TAB
// =============================================================================

interface SpreadsheetListItem {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

interface SheetTabInfo {
  sheetId: number;
  title: string;
}

export function GoogleSheetsWorkspaceTab({
  lang,
  searchQuery,
  fetchWithToken,
  onToast,
  onRequestConfirm,
  setBusyAction,
  closeConfirm,
}: ExtraTabProps) {
  const isAr = lang === 'ar';
  const [spreadsheets, setSpreadsheets] = useState<SpreadsheetListItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState('');
  const [selected, setSelected] = useState<SpreadsheetListItem | null>(null);
  const [tabs, setTabs] = useState<SheetTabInfo[]>([]);
  const [activeSheet, setActiveSheet] = useState<string>('');
  const [rows, setRows] = useState<string[][]>([]);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [appendValues, setAppendValues] = useState('');

  const loadSpreadsheets = useCallback(async () => {
    setLoadingList(true);
    setError(null);
    try {
      const clauses = [
        "mimeType = 'application/vnd.google-apps.spreadsheet'",
        'trashed = false',
      ];
      if (searchQuery.trim()) {
        const safe = searchQuery.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        clauses.push(`name contains '${safe}'`);
      }
      const url = `https://www.googleapis.com/drive/v3/files?pageSize=25&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,webViewLink)&q=${encodeURIComponent(
        clauses.join(' and ')
      )}`;
      const res = await fetchWithToken(url);
      const data = await res.json();
      setSpreadsheets((data.files || []) as SpreadsheetListItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Google Sheets.');
    } finally {
      setLoadingList(false);
    }
  }, [fetchWithToken, searchQuery]);

  useEffect(() => {
    void loadSpreadsheets();
  }, [loadSpreadsheets]);

  const loadSheetValues = useCallback(
    async (spreadsheetId: string, sheetTitle: string) => {
      setLoadingSheet(true);
      setError(null);
      try {
        const safeRange = `'${sheetTitle.replace(/'/g, "''")}'!A1:Z50`;
        const res = await fetchWithToken(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
            spreadsheetId
          )}/values/${encodeURIComponent(safeRange)}`
        );
        const data = await res.json();
        setRows(Array.isArray(data.values) ? (data.values as string[][]) : []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to read sheet values.');
      } finally {
        setLoadingSheet(false);
      }
    },
    [fetchWithToken]
  );

  const openSpreadsheet = async (item: SpreadsheetListItem) => {
    setSelected(item);
    setTabs([]);
    setActiveSheet('');
    setRows([]);
    setLoadingSheet(true);
    setError(null);
    try {
      // Always fetch spreadsheet metadata first to discover real sheet tab names (never hardcode "Sheet1").
      const metaRes = await fetchWithToken(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          item.id
        )}?fields=properties.title,sheets.properties(sheetId,title)`
      );
      const meta = await metaRes.json();
      const parsedTabs: SheetTabInfo[] = Array.isArray(meta.sheets)
        ? meta.sheets
            .map((s: { properties?: { sheetId?: number; title?: string } }) => ({
              sheetId: Number(s.properties?.sheetId ?? 0),
              title: String(s.properties?.title || ''),
            }))
            .filter((s: SheetTabInfo) => s.title)
        : [];
      setTabs(parsedTabs);
      if (parsedTabs[0]) {
        setActiveSheet(parsedTabs[0].title);
        await loadSheetValues(item.id, parsedTabs[0].title);
      } else {
        setLoadingSheet(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load spreadsheet metadata.');
      setLoadingSheet(false);
    }
  };

  const requestCreateSpreadsheet = () => {
    const title = newTitle.trim();
    if (!title) {
      onToast(isAr ? 'أدخل عنوان جدول البيانات أولاً.' : 'Enter a spreadsheet title first.', 'err');
      return;
    }
    onRequestConfirm({
      title: isAr ? 'إنشاء جدول بيانات جديد؟' : 'Create new Google Sheet?',
      message: isAr
        ? `سيتم إنشاء جدول بيانات جديد في Google Sheets باسم "${title}".`
        : `A new Google Sheet titled "${title}" will be created in your Google account.`,
      confirmLabel: isAr ? 'إنشاء الجدول' : 'Create Sheet',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const res = await fetchWithToken('https://sheets.googleapis.com/v4/spreadsheets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ properties: { title } }),
          });
          const created = await res.json();
          setNewTitle('');
          closeConfirm();
          onToast(isAr ? 'تم إنشاء جدول البيانات بنجاح.' : 'Google Sheet created.');
          await loadSpreadsheets();
          if (created?.spreadsheetId) {
            await openSpreadsheet({
              id: String(created.spreadsheetId),
              name: title,
              webViewLink: typeof created.spreadsheetUrl === 'string' ? created.spreadsheetUrl : undefined,
            });
          }
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to create Google Sheet.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  const requestAppendRow = () => {
    if (!selected || !activeSheet) return;
    const cells = appendValues
      .split(',')
      .map((c) => c.trim())
      .filter((c, i, arr) => !(i === arr.length - 1 && c === ''));
    if (cells.length === 0) {
      onToast(isAr ? 'أدخل قيماً مفصولة بفاصلة لإضافتها.' : 'Enter comma-separated values to append.', 'err');
      return;
    }
    onRequestConfirm({
      title: isAr ? 'إضافة صف إلى الجدول؟' : 'Append row to sheet?',
      message: isAr
        ? `سيتم إضافة الصف التالي إلى "${selected.name}" (${activeSheet}): ${cells.join(' | ')}`
        : `This row will be appended to "${selected.name}" (${activeSheet}): ${cells.join(' | ')}`,
      confirmLabel: isAr ? 'إضافة الصف' : 'Append Row',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const safeRange = `'${activeSheet.replace(/'/g, "''")}'!A1`;
          await fetchWithToken(
            `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
              selected.id
            )}/values/${encodeURIComponent(safeRange)}:append?valueInputOption=USER_ENTERED`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ values: [cells] }),
            }
          );
          setAppendValues('');
          closeConfirm();
          onToast(isAr ? 'تم إضافة الصف بنجاح.' : 'Row appended successfully.');
          await loadSheetValues(selected.id, activeSheet);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to append row.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder={isAr ? 'اسم جدول بيانات جديد...' : 'New spreadsheet title...'}
          className="ar-input flex-1 min-w-[200px] px-3 py-1.5 rounded-lg text-xs"
        />
        <button
          type="button"
          onClick={requestCreateSpreadsheet}
          className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{isAr ? 'إنشاء جدول' : 'New Sheet'}</span>
        </button>
      </div>

      {error && (
        <div
          className="p-3 rounded-lg text-xs border"
          style={{
            borderColor: 'color-mix(in srgb, var(--ar-danger) 35%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--ar-danger) 10%, transparent)',
            color: 'var(--ar-danger)',
          }}
        >
          {error}
        </div>
      )}

      {loadingList ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{isAr ? 'جارٍ تحميل جداول Google Sheets...' : 'Loading Google Sheets...'}</span>
        </div>
      ) : spreadsheets.length === 0 ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr ? 'لا توجد جداول بيانات في حسابك حتى الآن.' : 'No Google Sheets found in your account.'}
        </div>
      ) : (
        <div className="grid lg:grid-cols-[260px_1fr] gap-4">
          <div className="divide-y rounded-lg border overflow-hidden max-h-96 overflow-y-auto" style={{ borderColor: 'var(--ar-border)' }}>
            {spreadsheets.map((item) => {
              const isSelected = selected?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void openSpreadsheet(item)}
                  className="w-full px-3 py-2.5 text-start flex items-center gap-2.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isSelected ? 'var(--ar-surface-muted)' : 'var(--ar-surface)',
                    color: 'var(--ar-text)',
                  }}
                >
                  <FileSpreadsheet className="w-4 h-4 shrink-0 text-teal-600 dark:text-teal-400" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{item.name}</div>
                    {item.modifiedTime && (
                      <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }} dir="ltr">
                        {new Date(item.modifiedTime).toLocaleDateString()}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rounded-lg border p-3.5 space-y-3 min-w-0" style={{ borderColor: 'var(--ar-border)' }}>
            {!selected ? (
              <div className="py-12 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'اختر جدول بيانات لعرض الأوراق والصفوف.' : 'Select a spreadsheet to view tabs and rows.'}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                      {selected.name}
                    </h4>
                  </div>
                  <div className="flex items-center gap-2">
                    {tabs.length > 0 && (
                      <select
                        value={activeSheet}
                        onChange={(e) => {
                          const next = e.target.value;
                          setActiveSheet(next);
                          void loadSheetValues(selected.id, next);
                        }}
                        className="ar-input px-2.5 py-1 rounded-lg text-xs"
                      >
                        {tabs.map((t) => (
                          <option key={t.sheetId} value={t.title}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                    )}
                    {selected.webViewLink && (
                      <a
                        href={selected.webViewLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ar-btn-secondary px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{isAr ? 'فتح' : 'Open'}</span>
                      </a>
                    )}
                  </div>
                </div>

                {loadingSheet ? (
                  <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{isAr ? 'جارٍ قراءة البيانات...' : 'Loading rows...'}</span>
                  </div>
                ) : rows.length === 0 ? (
                  <div className="py-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'هذه الورقة فارغة.' : 'This sheet tab is empty.'}
                  </div>
                ) : (
                  <div className="overflow-auto max-h-64 rounded-lg border" style={{ borderColor: 'var(--ar-border)' }}>
                    <table className="w-full text-xs border-collapse">
                      <tbody>
                        {rows.slice(0, 40).map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            className="border-b last:border-b-0"
                            style={{
                              borderColor: 'var(--ar-border)',
                              backgroundColor: rIdx === 0 ? 'var(--ar-surface-muted)' : 'transparent',
                            }}
                          >
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className={`px-2.5 py-1.5 whitespace-nowrap ${rIdx === 0 ? 'font-semibold' : ''}`}
                                style={{ color: 'var(--ar-text)' }}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {activeSheet && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
                    <input
                      value={appendValues}
                      onChange={(e) => setAppendValues(e.target.value)}
                      placeholder={
                        isAr
                          ? 'إضافة صف (قيم مفصولة بفاصلة مثل: أحمد, 100, نشط)'
                          : 'Append row (comma-separated, e.g. Alice, 100, Active)'
                      }
                      className="ar-input flex-1 min-w-[220px] px-3 py-1.5 rounded-lg text-xs"
                    />
                    <button
                      type="button"
                      onClick={requestAppendRow}
                      className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{isAr ? 'إضافة صف' : 'Append Row'}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// 2. GOOGLE TASKS TAB
// =============================================================================

interface GoogleTaskListItem {
  id: string;
  title: string;
}

interface GoogleTaskItem {
  id: string;
  title: string;
  notes?: string;
  due?: string;
  status: 'needsAction' | 'completed';
}

export function GoogleTasksWorkspaceTab({
  lang,
  searchQuery,
  fetchWithToken,
  onToast,
  onRequestConfirm,
  setBusyAction,
  closeConfirm,
}: ExtraTabProps) {
  const isAr = lang === 'ar';
  const [lists, setLists] = useState<GoogleTaskListItem[]>([]);
  const [activeListId, setActiveListId] = useState('');
  const [tasks, setTasks] = useState<GoogleTaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newDue, setNewDue] = useState('');

  const loadTasksForList = useCallback(
    async (listId: string) => {
      if (!listId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchWithToken(
          `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(
            listId
          )}/tasks?showCompleted=true&showHidden=false&maxResults=100`
        );
        const data = await res.json();
        setTasks((data.items || []) as GoogleTaskItem[]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Google Tasks.');
      } finally {
        setLoading(false);
      }
    },
    [fetchWithToken]
  );

  const loadLists = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithToken('https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=20');
      const data = await res.json();
      const parsed: GoogleTaskListItem[] = Array.isArray(data.items)
        ? data.items.map((l: { id?: string; title?: string }) => ({
            id: String(l.id || ''),
            title: String(l.title || (isAr ? 'قائمة المهام' : 'Tasks')),
          }))
        : [];
      setLists(parsed);
      if (parsed[0]) {
        const target = parsed.find((l) => l.id === activeListId)?.id || parsed[0].id;
        setActiveListId(target);
        await loadTasksForList(target);
      } else {
        setTasks([]);
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Google Task lists.');
      setLoading(false);
    }
  }, [fetchWithToken, activeListId, isAr, loadTasksForList]);

  useEffect(() => {
    void loadLists();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredTasks = searchQuery.trim()
    ? tasks.filter(
        (t) =>
          t.title?.toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
          t.notes?.toLowerCase().includes(searchQuery.trim().toLowerCase())
      )
    : tasks;

  const requestCreateTask = () => {
    const title = newTitle.trim();
    if (!title || !activeListId) {
      onToast(isAr ? 'أدخل عنوان المهمة أولاً.' : 'Enter a task title first.', 'err');
      return;
    }
    onRequestConfirm({
      title: isAr ? 'إضافة مهمة في Google Tasks؟' : 'Add task to Google Tasks?',
      message: isAr ? `سيتم إنشاء المهمة "${title}" في قائمتك.` : `Create the task "${title}" in the selected task list?`,
      confirmLabel: isAr ? 'إضافة المهمة' : 'Add Task',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const payload: Record<string, string> = { title };
          if (newNotes.trim()) payload.notes = newNotes.trim();
          if (newDue) payload.due = new Date(`${newDue}T12:00:00Z`).toISOString();
          await fetchWithToken(
            `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(activeListId)}/tasks`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            }
          );
          setNewTitle('');
          setNewNotes('');
          setNewDue('');
          closeConfirm();
          onToast(isAr ? 'تمت إضافة المهمة.' : 'Task added.');
          await loadTasksForList(activeListId);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to create task.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  const requestToggleTask = (task: GoogleTaskItem) => {
    if (!activeListId) return;
    const nextStatus = task.status === 'completed' ? 'needsAction' : 'completed';
    onRequestConfirm({
      title:
        nextStatus === 'completed'
          ? isAr ? 'تحديد المهمة كمكتملة؟' : 'Mark task as completed?'
          : isAr ? 'إعادة فتح المهمة؟' : 'Reopen task?',
      message: task.title,
      confirmLabel: isAr ? 'تأكيد' : 'Confirm',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await fetchWithToken(
            `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(
              activeListId
            )}/tasks/${encodeURIComponent(task.id)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: nextStatus }),
            }
          );
          closeConfirm();
          await loadTasksForList(activeListId);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to update task.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  const requestDeleteTask = (task: GoogleTaskItem) => {
    if (!activeListId) return;
    onRequestConfirm({
      title: isAr ? 'حذف المهمة من Google Tasks؟' : 'Delete task from Google Tasks?',
      message: isAr
        ? `سيتم حذف المهمة "${task.title}" نهائياً من Google Tasks.`
        : `Permanently delete "${task.title}" from Google Tasks?`,
      confirmLabel: isAr ? 'حذف' : 'Delete',
      danger: true,
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await fetchWithToken(
            `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(
              activeListId
            )}/tasks/${encodeURIComponent(task.id)}`,
            { method: 'DELETE' }
          );
          closeConfirm();
          onToast(isAr ? 'تم حذف المهمة.' : 'Task deleted.');
          await loadTasksForList(activeListId);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to delete task.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {lists.length > 0 && (
          <select
            value={activeListId}
            onChange={(e) => {
              const next = e.target.value;
              setActiveListId(next);
              void loadTasksForList(next);
            }}
            className="ar-input px-3 py-1.5 rounded-lg text-xs"
          >
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => void loadLists()}
          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{isAr ? 'تحديث' : 'Refresh'}</span>
        </button>
      </div>

      <div className="grid sm:grid-cols-[1fr_1fr_150px_auto] gap-2">
        <input
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder={isAr ? 'عنوان المهمة الجديدة...' : 'New task title...'}
          className="ar-input px-3 py-1.5 rounded-lg text-xs"
        />
        <input
          value={newNotes}
          onChange={(e) => setNewNotes(e.target.value)}
          placeholder={isAr ? 'ملاحظات (اختياري)' : 'Notes (optional)'}
          className="ar-input px-3 py-1.5 rounded-lg text-xs"
        />
        <input
          type="date"
          value={newDue}
          onChange={(e) => setNewDue(e.target.value)}
          className="ar-input px-2.5 py-1.5 rounded-lg text-xs"
        />
        <button
          type="button"
          onClick={requestCreateTask}
          className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{isAr ? 'إضافة' : 'Add'}</span>
        </button>
      </div>

      {error && (
        <div
          className="p-3 rounded-lg text-xs border"
          style={{
            borderColor: 'color-mix(in srgb, var(--ar-danger) 35%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--ar-danger) 10%, transparent)',
            color: 'var(--ar-danger)',
          }}
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{isAr ? 'جارٍ تحميل مهام Google Tasks...' : 'Loading Google Tasks...'}</span>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="py-10 text-center text-xs flex flex-col items-center gap-2" style={{ color: 'var(--ar-text-muted)' }}>
          <ListTodo className="w-5 h-5 opacity-60" />
          <span>{isAr ? 'لا توجد مهام في هذه القائمة.' : 'No tasks in this list.'}</span>
        </div>
      ) : (
        <div className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
          {filteredTasks.map((task) => {
            const done = task.status === 'completed';
            return (
              <div key={task.id} className="py-2.5 flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => requestToggleTask(task)}
                  className="flex items-start gap-2.5 text-start flex-1 min-w-0 cursor-pointer"
                >
                  {done ? (
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Circle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs font-medium ${done ? 'line-through opacity-60' : ''}`}
                      style={{ color: 'var(--ar-text)' }}
                    >
                      {task.title || (isAr ? '(مهمة بدون عنوان)' : '(Untitled task)')}
                    </div>
                    {task.notes && (
                      <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                        {task.notes}
                      </div>
                    )}
                    {task.due && (
                      <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }} dir="ltr">
                        {new Date(task.due).toLocaleDateString()}
                      </div>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => requestDeleteTask(task)}
                  title={isAr ? 'حذف المهمة' : 'Delete task'}
                  aria-label={isAr ? 'حذف المهمة' : 'Delete task'}
                  className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer shrink-0"
                  style={{ color: 'var(--ar-danger)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// =============================================================================
// 3. GOOGLE MEET TAB
// =============================================================================

interface MeetSpaceRecord {
  name: string;
  meetingUri: string;
  meetingCode: string;
  accessType?: 'OPEN' | 'TRUSTED' | 'RESTRICTED';
}

interface MeetConferenceRecord {
  name: string;
  startTime?: string;
  endTime?: string;
  space?: string;
}

export function GoogleMeetWorkspaceTab({
  lang,
  fetchWithToken,
  onToast,
  onRequestConfirm,
  setBusyAction,
  closeConfirm,
}: ExtraTabProps) {
  const isAr = lang === 'ar';
  const [accessType, setAccessType] = useState<'OPEN' | 'TRUSTED' | 'RESTRICTED'>('TRUSTED');
  const [spaces, setSpaces] = useState<MeetSpaceRecord[]>([]);
  const [conferences, setConferences] = useState<MeetConferenceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadConferenceHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithToken('https://meet.googleapis.com/v2/conferenceRecords?pageSize=15');
      const data = await res.json();
      setConferences((data.conferenceRecords || []) as MeetConferenceRecord[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Google Meet conference history.');
    } finally {
      setLoading(false);
    }
  }, [fetchWithToken]);

  useEffect(() => {
    void loadConferenceHistory();
  }, [loadConferenceHistory]);

  const requestCreateMeeting = () => {
    onRequestConfirm({
      title: isAr ? 'إنشاء اجتماع Google Meet؟' : 'Create Google Meet space?',
      message: isAr
        ? `سيتم إنشاء غرفة اجتماع جديدة في Google Meet بنوع وصول (${accessType}).`
        : `A new Google Meet space will be created with access type "${accessType}".`,
      confirmLabel: isAr ? 'إنشاء الاجتماع' : 'Create Meeting',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const res = await fetchWithToken('https://meet.googleapis.com/v2/spaces', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ config: { accessType } }),
          });
          const data = await res.json();
          const created: MeetSpaceRecord = {
            name: String(data.name || ''),
            meetingUri: String(data.meetingUri || ''),
            meetingCode: String(data.meetingCode || ''),
            accessType: (data.config?.accessType as MeetSpaceRecord['accessType']) || accessType,
          };
          setSpaces((prev) => [created, ...prev]);
          closeConfirm();
          onToast(isAr ? 'تم إنشاء رابط Google Meet.' : 'Google Meet link created.');
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to create Google Meet space.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  const requestUpdateSpaceAccess = (space: MeetSpaceRecord, nextAccess: 'OPEN' | 'TRUSTED' | 'RESTRICTED') => {
    if (!space.name) return;
    onRequestConfirm({
      title: isAr ? 'تعديل صلاحية دخول الاجتماع؟' : 'Update meeting access type?',
      message: isAr
        ? `تغيير صلاحية الاجتماع ${space.meetingCode} إلى ${nextAccess}؟`
        : `Change access type for meeting ${space.meetingCode} to "${nextAccess}"?`,
      confirmLabel: isAr ? 'تحديث' : 'Update',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await fetchWithToken(
            `https://meet.googleapis.com/v2/${space.name}?updateMask=config.accessType`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ config: { accessType: nextAccess } }),
            }
          );
          setSpaces((prev) => prev.map((s) => (s.name === space.name ? { ...s, accessType: nextAccess } : s)));
          closeConfirm();
          onToast(isAr ? 'تم تحديث إعدادات الاجتماع.' : 'Meeting settings updated.');
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to update meeting space.', 'err');
        } finally {
          setBusyAction(false);
        }
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={accessType}
          onChange={(e) => setAccessType(e.target.value as 'OPEN' | 'TRUSTED' | 'RESTRICTED')}
          className="ar-input px-3 py-1.5 rounded-lg text-xs"
        >
          <option value="OPEN">{isAr ? 'مفتوح للجميع (OPEN)' : 'Open (OPEN)'}</option>
          <option value="TRUSTED">{isAr ? 'موثوق / المؤسسة (TRUSTED)' : 'Trusted (TRUSTED)'}</option>
          <option value="RESTRICTED">{isAr ? 'مقيّد بالمدعوين (RESTRICTED)' : 'Restricted (RESTRICTED)'}</option>
        </select>
        <button
          type="button"
          onClick={requestCreateMeeting}
          className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Video className="w-3.5 h-3.5" />
          <span>{isAr ? 'إنشاء اجتماع جديد' : 'New Meet Space'}</span>
        </button>
        <button
          type="button"
          onClick={() => void loadConferenceHistory()}
          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{isAr ? 'تحديث السجل' : 'Refresh History'}</span>
        </button>
      </div>

      {error && (
        <div
          className="p-3 rounded-lg text-xs border"
          style={{
            borderColor: 'color-mix(in srgb, var(--ar-danger) 35%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--ar-danger) 10%, transparent)',
            color: 'var(--ar-danger)',
          }}
        >
          {error}
        </div>
      )}

      {spaces.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الاجتماعات المنشأة في هذه الجلسة' : 'Created Meeting Spaces'}
          </div>
          <div className="space-y-2">
            {spaces.map((space) => (
              <div
                key={space.name || space.meetingCode}
                className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2"
                style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }} dir="ltr">
                    {space.meetingCode || space.name}
                  </div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }} dir="ltr">
                    {space.meetingUri}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={space.accessType || 'TRUSTED'}
                    onChange={(e) =>
                      requestUpdateSpaceAccess(space, e.target.value as 'OPEN' | 'TRUSTED' | 'RESTRICTED')
                    }
                    className="ar-input px-2 py-1 rounded text-[11px]"
                  >
                    <option value="OPEN">OPEN</option>
                    <option value="TRUSTED">TRUSTED</option>
                    <option value="RESTRICTED">RESTRICTED</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(space.meetingUri);
                      onToast(isAr ? 'تم نسخ رابط الاجتماع.' : 'Meeting link copied.');
                    }}
                    className="ar-btn-secondary px-2 py-1 rounded text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{isAr ? 'نسخ' : 'Copy'}</span>
                  </button>
                  {space.meetingUri && (
                    <a
                      href={space.meetingUri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ar-btn-primary px-2.5 py-1 rounded text-xs inline-flex items-center gap-1"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{isAr ? 'انضمام' : 'Join'}</span>
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
        <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
          {isAr ? 'سجل الاجتماعات السابقة' : 'Recent Conference Records'}
        </div>
        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isAr ? 'جارٍ تحميل سجل Google Meet...' : 'Loading conference records...'}</span>
          </div>
        ) : conferences.length === 0 ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لا توجد اجتماعات سابقة مسجلة.' : 'No past Google Meet conference records found.'}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
            {conferences.map((conf) => (
              <div key={conf.name} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-medium truncate" style={{ color: 'var(--ar-text)' }} dir="ltr">
                    {conf.space || conf.name}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }} dir="ltr">
                    {conf.startTime ? new Date(conf.startTime).toLocaleString() : '—'}
                    {conf.endTime ? ` → ${new Date(conf.endTime).toLocaleTimeString()}` : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

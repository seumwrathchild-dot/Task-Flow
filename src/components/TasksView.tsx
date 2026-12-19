import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  UserProfile,
  TaskItem,
  TaskUpdateItem,
  TaskStatus,
  GridCellData,
} from '../types';
import { supabase } from '../lib/supabase';
import { GridEditor } from './GridEditor';
import { GridView } from './GridView';
import {
  exportWorkbook,
  exportSingleGridExcel,
} from '../lib/exportExcel';
import {
  exportElementPng,
  exportTaskPng,
  cleanGridHtml,
  renderHtmlToPng,
} from '../lib/exportPng';

interface TasksViewProps {
  currentUser: UserProfile;
  members: UserProfile[];
  openModal: (cfg: any) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const todayISO = () => new Date().toISOString().slice(0, 10);

export function TasksView({
  currentUser,
  members,
  openModal,
  showToast,
}: TasksViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [viewingUserId, setViewingUserId] = useState<string>(currentUser.id);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [latestUpdates, setLatestUpdates] = useState<Record<string, TaskUpdateItem>>({});

  // New task form state
  const [newTaskName, setNewTaskName] = useState('');
  const [newTaskDetails, setNewTaskDetails] = useState('');
  const [newTaskDeadline, setNewTaskDeadline] = useState('');
  const [selectedAssignees, setSelectedAssignees] = useState<string[]>([currentUser.id]);
  const [isCreatingTask, setIsCreatingTask] = useState(false);

  // Sorting
  const [sortKey, setSortKey] = useState<'name' | 'created_at' | 'assignee' | 'deadline' | 'status'>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Expanded task / Editing
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskData, setEditTaskData] = useState<{ name: string; details: string; deadline: string }>({
    name: '',
    details: '',
    deadline: '',
  });

  // Task details drawer state
  const [taskUpdates, setTaskUpdates] = useState<Record<string, TaskUpdateItem[]>>({});
  const [updateMode, setUpdateMode] = useState<Record<string, 'line' | 'grid'>>({});
  const [updateNote, setUpdateNote] = useState<Record<string, string>>({});
  const [updateDate, setUpdateDate] = useState<Record<string, string>>({});
  const [activeGridData, setActiveGridData] = useState<Record<string, GridCellData[][]>>({});
  const [fileAttachments, setFileAttachments] = useState<Record<string, File | null>>({});
  const [isPostingUpdate, setIsPostingUpdate] = useState<Record<string, boolean>>({});

  // Editing update
  const [editingUpdateId, setEditingUpdateId] = useState<string | null>(null);
  const [editUpdNote, setEditUpdNote] = useState('');
  const [editUpdDate, setEditUpdDate] = useState('');
  const [editUpdRemoveAtt, setEditUpdRemoveAtt] = useState(false);
  const [editUpdFile, setEditUpdFile] = useState<File | null>(null);

  // Editing details inside drawer
  const [editingDetailsTaskId, setEditingDetailsTaskId] = useState<string | null>(null);
  const [detailsInputVal, setDetailsInputVal] = useState('');

  // Assignee picker popup for task row
  const [whoOpenTaskId, setWhoOpenTaskId] = useState<string | null>(null);

  // Column widths
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('tf_colwidths') || '{}');
    } catch {
      return {};
    }
  });

  const handleColWidthChange = (key: string, width: number) => {
    setColWidths((prev) => {
      const next = { ...prev, [key]: width };
      try {
        localStorage.setItem('tf_colwidths', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const isFull = isAdmin && viewingUserId === 'full';

  // Load Tasks
  const loadTasks = async () => {
    setIsLoading(true);
    try {
      let query = supabase.from('tt_tasks').select('*, assignee:assigned_to(name)');
      const { data, error } = await query;
      if (error) throw error;

      let all: TaskItem[] = data || [];

      // Filter by assignee if not "full"
      if (!isFull) {
        const uid = isAdmin ? viewingUserId : currentUser.id;
        all = all.filter((t) => {
          if (t.assignees && Array.isArray(t.assignees) && t.assignees.length > 0) {
            return t.assignees.includes(uid);
          }
          return t.assigned_to === uid;
        });
      }

      setTasks(all);

      // Load latest updates for visible tasks
      if (all.length > 0) {
        const taskIds = all.map((t) => t.id);
        const { data: ups } = await supabase
          .from('tt_task_updates')
          .select('*')
          .in('task_id', taskIds)
          .order('entry_date', { ascending: false });

        const map: Record<string, TaskUpdateItem> = {};
        (ups || []).forEach((u: TaskUpdateItem) => {
          if (!map[u.task_id]) {
            map[u.task_id] = u;
          }
        });
        setLatestUpdates(map);
      } else {
        setLatestUpdates({});
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to load tasks.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadTasks();
  }, [viewingUserId]);

  // Load updates for a specific task
  const loadUpdatesForTask = async (taskId: string) => {
    try {
      const { data, error } = await supabase
        .from('tt_task_updates')
        .select('*')
        .eq('task_id', taskId)
        .order('entry_date', { ascending: false });
      if (error) throw error;
      setTaskUpdates((prev) => ({ ...prev, [taskId]: data || [] }));
    } catch (err: any) {
      showToast(err.message || 'Failed to load updates.', 'error');
    }
  };

  const handleToggleTask = (taskId: string) => {
    if (expandedTaskId === taskId) {
      setExpandedTaskId(null);
    } else {
      setExpandedTaskId(taskId);
      setEditingUpdateId(null);
      setEditingDetailsTaskId(null);
      loadUpdatesForTask(taskId);
    }
  };

  // Sorting
  const sortedTasks = useMemo(() => {
    const statusOrder: Record<TaskStatus, number> = {
      open: 0,
      in_progress: 1,
      completed: 2,
      closed: 3,
    };

    const copy = [...tasks];
    copy.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'assignee':
          cmp = (a.assignee?.name || '').localeCompare(b.assignee?.name || '');
          break;
        case 'deadline':
          cmp = (a.deadline || '9999-99-99').localeCompare(b.deadline || '9999-99-99');
          break;
        case 'status':
          cmp = statusOrder[a.status] - statusOrder[b.status];
          break;
        case 'created_at':
        default:
          cmp = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [tasks, sortKey, sortDir]);

  const toggleSort = (key: typeof sortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  // Create Task
  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskName.trim()) {
      showToast('Please enter a task name.', 'error');
      return;
    }

    let assignees = selectedAssignees;
    if (isAdmin && !assignees.length) {
      showToast('Pick at least one person to assign this task to.', 'error');
      return;
    }
    if (!isAdmin) {
      assignees = [currentUser.id];
    }

    setIsCreatingTask(true);
    try {
      const code = 'TSK-' + Math.floor(1000 + Math.random() * 9000);
      const { error } = await supabase.from('tt_tasks').insert({
        code,
        name: newTaskName.trim(),
        assigned_to: assignees[0],
        assignees,
        created_by: currentUser.id,
        status: 'open',
        deadline: newTaskDeadline || null,
        details: newTaskDetails.trim() || null,
      });

      if (error) throw error;

      setNewTaskName('');
      setNewTaskDetails('');
      setNewTaskDeadline('');
      setSelectedAssignees([currentUser.id]);
      showToast(`Task ${code} created.`, 'success');
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to create task.', 'error');
    } finally {
      setIsCreatingTask(false);
    }
  };

  // Inline edit task
  const startEditTask = (t: TaskItem) => {
    setEditingTaskId(t.id);
    setEditTaskData({
      name: t.name,
      details: t.details || '',
      deadline: t.deadline || '',
    });
  };

  const saveTaskEdit = async (taskId: string) => {
    if (!editTaskData.name.trim()) return;
    try {
      const { error } = await supabase
        .from('tt_tasks')
        .update({
          name: editTaskData.name.trim(),
          details: editTaskData.details.trim() || null,
          deadline: editTaskData.deadline || null,
        })
        .eq('id', taskId);

      if (error) throw error;
      setEditingTaskId(null);
      showToast('Task updated.', 'success');
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to update task.', 'error');
    }
  };

  const deleteTask = (taskId: string) => {
    openModal({
      isOpen: true,
      title: 'Delete this task?',
      message: 'This will permanently remove the task and its entire update history.',
      type: 'confirm',
      danger: true,
      confirmText: 'Delete Task',
      onConfirm: async () => {
        try {
          const { error } = await supabase.from('tt_tasks').delete().eq('id', taskId);
          if (error) throw error;
          if (expandedTaskId === taskId) setExpandedTaskId(null);
          showToast('Task deleted.', 'success');
          await loadTasks();
        } catch (err: any) {
          showToast(err.message || 'Failed to delete task.', 'error');
        }
      },
    });
  };

  // Toggle Assignee for a task
  const toggleAssignee = async (taskId: string, memberId: string) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    let current = (task.assignees && task.assignees.length > 0)
      ? [...task.assignees]
      : (task.assigned_to ? [task.assigned_to] : []);

    if (current.includes(memberId)) {
      current = current.filter((id) => id !== memberId);
    } else {
      current.push(memberId);
    }

    if (!current.length) {
      showToast('A task must have at least one assignee.', 'error');
      return;
    }

    try {
      const { error } = await supabase
        .from('tt_tasks')
        .update({
          assigned_to: current[0],
          assignees: current,
        })
        .eq('id', taskId);
      if (error) throw error;
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to update assignee.', 'error');
    }
  };

  // Workflow: Status change, Mark Complete, Close Task
  const updateTaskStatus = async (taskId: string, status: TaskStatus) => {
    try {
      const patch: any = { status };
      const now = new Date().toISOString();
      if (status === 'completed') patch.completed_at = now;
      if (status === 'closed') patch.closed_at = now;

      const { error } = await supabase.from('tt_tasks').update(patch).eq('id', taskId);
      if (error) throw error;
      showToast(`Status set to ${status.replace('_', ' ')}.`, 'success');
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to update status.', 'error');
    }
  };

  const handleMarkComplete = (taskId: string) => {
    openModal({
      isOpen: true,
      title: 'Mark Task Complete',
      message: 'Enter completion remarks summarizing the work done:',
      type: 'prompt',
      placeholder: 'e.g. All requirements tested and verified...',
      confirmText: 'Complete Task',
      onConfirm: async (remarks?: string) => {
        if (!remarks || !remarks.trim()) {
          showToast('Please enter completion remarks.', 'error');
          return;
        }

        const now = new Date();
        const dateStr = now.toISOString().slice(0, 10);
        try {
          // 1. Post completion update
          await supabase.from('tt_task_updates').insert({
            task_id: taskId,
            note: '✓ Completed — ' + remarks.trim(),
            entry_date: dateStr,
            created_by: currentUser.id,
            kind: 'line',
          });

          // 2. Transfer task to admin for final close-out
          const admin = members.find((m) => m.role === 'admin');
          const patch: any = {
            status: 'completed',
            completed_at: now.toISOString(),
          };
          if (admin) {
            patch.assigned_to = admin.id;
            patch.assignees = [admin.id];
          }

          const { error } = await supabase.from('tt_tasks').update(patch).eq('id', taskId);
          if (error) throw error;

          showToast('Task marked complete. Sent to admin for closing.', 'success');
          await loadUpdatesForTask(taskId);
          await loadTasks();
        } catch (err: any) {
          showToast(err.message || 'Failed to mark task complete.', 'error');
        }
      },
    });
  };

  const handleCloseTask = (taskId: string) => {
    openModal({
      isOpen: true,
      title: 'Close Task',
      message: 'Enter closing remarks (optional):',
      type: 'prompt',
      placeholder: 'e.g. Approved and archived...',
      confirmText: 'Close Task',
      onConfirm: async (remarks?: string) => {
        const now = new Date();
        const dateStr = now.toISOString().slice(0, 10);
        try {
          if (remarks && remarks.trim()) {
            await supabase.from('tt_task_updates').insert({
              task_id: taskId,
              note: '🔒 Closed — ' + remarks.trim(),
              entry_date: dateStr,
              created_by: currentUser.id,
              kind: 'line',
            });
          }

          const { error } = await supabase
            .from('tt_tasks')
            .update({
              status: 'closed',
              closed_at: now.toISOString(),
            })
            .eq('id', taskId);
          if (error) throw error;

          showToast('Task has been officially closed.', 'success');
          await loadUpdatesForTask(taskId);
          await loadTasks();
        } catch (err: any) {
          showToast(err.message || 'Failed to close task.', 'error');
        }
      },
    });
  };

  // Upload attachment to Supabase Storage
  const uploadAttachment = async (file: File, taskId: string) => {
    const path = `${taskId}/${Date.now()}-${file.name}`;
    const { error } = await supabase.storage.from('tt-attachments').upload(path, file);
    if (error) {
      showToast(`Attachment upload failed: ${error.message}`, 'error');
      return null;
    }
    const { data } = supabase.storage.from('tt-attachments').getPublicUrl(path);
    return { url: data.publicUrl, name: file.name };
  };

  // Post update
  const handlePostUpdate = async (taskId: string) => {
    const mode = updateMode[taskId] || 'line';
    const note = (updateNote[taskId] || '').trim();
    const entry_date = updateDate[taskId] || todayISO();
    const file = fileAttachments[taskId];

    let grid_data: any = null;
    if (mode === 'grid') {
      const currentGrid = activeGridData[taskId] || [];
      const hasContent = currentGrid.some((row) =>
        row.some((cell) => cell && cell.v && cell.v.trim().length > 0)
      );
      if (!hasContent) {
        showToast('The grid is empty — please type or paste data first.', 'error');
        return;
      }
      grid_data = currentGrid;
    } else {
      if (!note) {
        showToast('Please enter an update note.', 'error');
        return;
      }
    }

    setIsPostingUpdate((prev) => ({ ...prev, [taskId]: true }));
    try {
      let attachment_url = null;
      let attachment_name = null;
      if (file) {
        const res = await uploadAttachment(file, taskId);
        if (res) {
          attachment_url = res.url;
          attachment_name = res.name;
        }
      }

      const { error } = await supabase.from('tt_task_updates').insert({
        task_id: taskId,
        note: mode === 'grid' ? '[grid update]' : note,
        entry_date,
        created_by: currentUser.id,
        attachment_url,
        attachment_name,
        kind: mode,
        grid_data,
      });

      if (error) throw error;

      // Reset form state for this task
      setUpdateNote((prev) => ({ ...prev, [taskId]: '' }));
      setFileAttachments((prev) => ({ ...prev, [taskId]: null }));
      setUpdateMode((prev) => ({ ...prev, [taskId]: 'line' }));
      showToast('Update posted.', 'success');

      await loadUpdatesForTask(taskId);
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to post update.', 'error');
    } finally {
      setIsPostingUpdate((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  // Edit / Delete Update
  const startEditUpdate = (u: TaskUpdateItem) => {
    setEditingUpdateId(u.id);
    setEditUpdNote(u.note);
    setEditUpdDate(u.entry_date);
    setEditUpdRemoveAtt(false);
    setEditUpdFile(null);
  };

  const saveUpdateEdit = async (taskId: string, updateId: string) => {
    if (!editUpdNote.trim()) return;

    try {
      const patch: any = {
        note: editUpdNote.trim(),
        entry_date: editUpdDate,
      };

      if (editUpdFile) {
        const uploaded = await uploadAttachment(editUpdFile, taskId);
        if (uploaded) {
          patch.attachment_url = uploaded.url;
          patch.attachment_name = uploaded.name;
        }
      } else if (editUpdRemoveAtt) {
        patch.attachment_url = null;
        patch.attachment_name = null;
      }

      const { error } = await supabase
        .from('tt_task_updates')
        .update(patch)
        .eq('id', updateId);
      if (error) throw error;

      setEditingUpdateId(null);
      showToast('Update modified.', 'success');
      await loadUpdatesForTask(taskId);
    } catch (err: any) {
      showToast(err.message || 'Failed to save update edit.', 'error');
    }
  };

  const deleteUpdate = (taskId: string, updateId: string) => {
    openModal({
      isOpen: true,
      title: 'Delete update?',
      message: 'This update will be permanently removed from this task timeline.',
      type: 'confirm',
      danger: true,
      confirmText: 'Delete',
      onConfirm: async () => {
        try {
          const { error } = await supabase
            .from('tt_task_updates')
            .delete()
            .eq('id', updateId);
          if (error) throw error;
          showToast('Update deleted.', 'success');
          await loadUpdatesForTask(taskId);
          await loadTasks();
        } catch (err: any) {
          showToast(err.message || 'Failed to delete update.', 'error');
        }
      },
    });
  };

  // Save Task Details
  const saveDetails = async (taskId: string) => {
    try {
      const { error } = await supabase
        .from('tt_tasks')
        .update({ details: detailsInputVal.trim() || null })
        .eq('id', taskId);
      if (error) throw error;
      setEditingDetailsTaskId(null);
      showToast('Details updated.', 'success');
      await loadTasks();
    } catch (err: any) {
      showToast(err.message || 'Failed to update details.', 'error');
    }
  };

  // EXPORT HANDLERS
  const handleDownloadSummaryExcel = async () => {
    if (!tasks.length) {
      showToast('No tasks to export.', 'info');
      return;
    }

    try {
      showToast('Generating Excel report with styled sheets...', 'info');
      // Fetch all updates for these tasks
      const taskIds = tasks.map((t) => t.id);
      const { data: ups } = await supabase
        .from('tt_task_updates')
        .select('*')
        .in('task_id', taskIds)
        .order('entry_date', { ascending: false });

      const updatesByTask: Record<string, TaskUpdateItem[]> = {};
      (ups || []).forEach((u: TaskUpdateItem) => {
        if (!updatesByTask[u.task_id]) updatesByTask[u.task_id] = [];
        updatesByTask[u.task_id].push(u);
      });

      await exportWorkbook(tasks, updatesByTask, `Task Report ${todayISO()}.xlsx`);
      showToast('Excel report downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Excel export failed.', 'error');
    }
  };

  const handleDownloadSummaryPNG = async () => {
    try {
      showToast('Generating Summary PNG...', 'info');
      await exportElementPng('tasksTableContainer', `Task Summary ${todayISO()}.png`);
      showToast('Summary PNG downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'PNG capture failed.', 'error');
    }
  };

  const handleDownloadTaskExcel = async (taskId: string) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    try {
      const ups = taskUpdates[taskId] || [];
      await exportWorkbook([task], { [taskId]: ups }, `${task.code} ${todayISO()}.xlsx`);
      showToast('Task Excel downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Excel export failed.', 'error');
    }
  };

  const handleDownloadTaskPNG = async (task: TaskItem) => {
    try {
      showToast('Generating Task PNG...', 'info');
      const ups = taskUpdates[task.id] || [];
      await exportTaskPng(task, ups, `${task.code} ${todayISO()}.png`);
      showToast('Task PNG downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'PNG export failed.', 'error');
    }
  };

  const handleDownloadGridExcel = async (u: TaskUpdateItem) => {
    try {
      await exportSingleGridExcel(u, `Grid ${u.entry_date}.xlsx`);
      showToast('Grid Excel downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Export failed.', 'error');
    }
  };

  const handleDownloadGridPNG = async (u: TaskUpdateItem) => {
    try {
      if (!u.grid_data || !u.grid_data.length) {
        showToast('Grid is empty.', 'error');
        return;
      }
      const html = cleanGridHtml(u.grid_data as any[][]);
      if (!html) {
        showToast('Nothing to capture.', 'error');
        return;
      }
      await renderHtmlToPng(html, `Grid ${u.entry_date}.png`);
      showToast('Grid PNG downloaded.', 'success');
    } catch (err: any) {
      showToast(err.message || 'Export failed.', 'error');
    }
  };

  // Stats calculation
  const nOpen = tasks.filter((t) => t.status === 'open').length;
  const nProg = tasks.filter((t) => t.status === 'in_progress').length;
  const nDone = tasks.filter((t) => t.status === 'completed').length;
  const nClosed = tasks.filter((t) => t.status === 'closed').length;

  return (
    <div className="space-y-5">
      {/* Topbar */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
          {isAdmin ? 'Dashboard' : 'My Tasks'}
        </h1>

        {isAdmin && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#7A756C]">View:</span>
            <select
              value={viewingUserId}
              onChange={(e) => {
                setViewingUserId(e.target.value);
                setExpandedTaskId(null);
                setEditingTaskId(null);
              }}
              className="h-9 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white font-medium text-[#1C1A17] shadow-xs focus:outline-none focus:border-[#C1622E]"
            >
              <option value="full">Full (everyone)</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.role === 'admin' ? ' (You)' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-[#E6E2D9] rounded-xl p-4 shadow-xs relative overflow-hidden before:absolute before:left-0 before:top-0 before:bottom-0 before:w-1 before:bg-[#C1622E]">
          <div className="text-xs text-[#7A756C] font-medium">
            {isFull ? 'Total tasks' : 'Assigned'}
          </div>
          <div className="text-2xl font-semibold font-['Space_Grotesk'] mt-1 text-[#1C1A17]">
            {tasks.length}
          </div>
        </div>

        <div className="bg-white border border-[#E6E2D9] rounded-xl p-4 shadow-xs relative overflow-hidden before:absolute before:left-0 before:top-0 before:bottom-0 before:w-1 before:bg-[#B0ABA1]">
          <div className="text-xs text-[#7A756C] font-medium">Open</div>
          <div className="text-2xl font-semibold font-['Space_Grotesk'] mt-1 text-[#6E6A62]">
            {nOpen}
          </div>
        </div>

        <div className="bg-white border border-[#E6E2D9] rounded-xl p-4 shadow-xs relative overflow-hidden before:absolute before:left-0 before:top-0 before:bottom-0 before:w-1 before:bg-[#D9A23D]">
          <div className="text-xs text-[#7A756C] font-medium">In progress</div>
          <div className="text-2xl font-semibold font-['Space_Grotesk'] mt-1 text-[#8A5D17]">
            {nProg}
          </div>
        </div>

        <div className="bg-white border border-[#E6E2D9] rounded-xl p-4 shadow-xs relative overflow-hidden before:absolute before:left-0 before:top-0 before:bottom-0 before:w-1 before:bg-[#3D7A56]">
          <div className="text-xs text-[#7A756C] font-medium">
            {isAdmin ? 'To close' : 'Completed'}
          </div>
          <div className="text-2xl font-semibold font-['Space_Grotesk'] mt-1 text-[#2F6B49]">
            {nDone}
          </div>
        </div>

        <div className="bg-white border border-[#E6E2D9] rounded-xl p-4 shadow-xs relative overflow-hidden before:absolute before:left-0 before:top-0 before:bottom-0 before:w-1 before:bg-[#7A756C]">
          <div className="text-xs text-[#7A756C] font-medium">Closed</div>
          <div className="text-2xl font-semibold font-['Space_Grotesk'] mt-1 text-[#4A4740]">
            {nClosed}
          </div>
        </div>
      </div>

      {/* New Task Creation Form */}
      <div className="bg-white border border-[#E6E2D9] rounded-xl p-5 shadow-xs">
        <form onSubmit={handleCreateTask}>
          <div className="flex gap-2.5 items-start flex-wrap">
            <input
              type="text"
              value={newTaskName}
              onChange={(e) => setNewTaskName(e.target.value)}
              placeholder="New task name…"
              className="grow min-w-[220px] h-10 px-3.5 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
            />
            <input
              type="text"
              value={newTaskDetails}
              onChange={(e) => setNewTaskDetails(e.target.value)}
              placeholder="Details (optional)"
              className="grow min-w-[200px] h-10 px-3.5 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
            />
            <input
              type="date"
              value={newTaskDeadline}
              onChange={(e) => setNewTaskDeadline(e.target.value)}
              title="Deadline (optional)"
              className="h-10 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white text-[#7A756C] focus:outline-none focus:border-[#C1622E]"
            />
            <button
              type="submit"
              disabled={isCreatingTask}
              className="h-10 px-4 bg-white border border-[#E6E2D9] hover:bg-[#FAF9F6] text-[#4A4740] text-xs font-semibold rounded-lg shadow-xs active:translate-y-px transition-all disabled:opacity-50"
            >
              {isCreatingTask ? 'Creating...' : `+ ${isAdmin ? 'Assign task' : 'Create task'}`}
            </button>
          </div>

          {/* Admin Assignee Chips */}
          {isAdmin && (
            <div className="flex items-center gap-2 flex-wrap mt-3 pt-3 border-t border-dashed border-[#E6E2D9]">
              <span className="text-[11px] font-medium text-[#7A756C]">Assign to:</span>
              {members.map((m) => {
                const isSelected = selectedAssignees.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedAssignees((prev) =>
                        prev.includes(m.id)
                          ? prev.filter((id) => id !== m.id)
                          : [...prev, m.id]
                      );
                    }}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                      isSelected
                        ? 'bg-[#FBF3EC] border-[#E3C3AC] text-[#9C4C22] font-semibold'
                        : 'bg-white border-[#E6E2D9] text-[#7A756C] hover:bg-[#FAF9F6]'
                    }`}
                  >
                    {m.name}
                    {m.role === 'admin' ? ' (you)' : ''}
                  </button>
                );
              })}
            </div>
          )}

          <div className="text-[11.5px] text-[#7A756C] mt-2">
            Deadline is optional.{isAdmin ? ' Tap a name above to toggle assignment.' : ''}
          </div>
        </form>
      </div>

      {/* Tasks Table Card */}
      <div className="bg-white border border-[#E6E2D9] rounded-xl overflow-hidden shadow-xs">
        <div className="p-4 border-b border-[#EFEDE7] bg-[#FEFDFB] flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-base font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
            Tasks ({tasks.length})
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={handleDownloadSummaryExcel}
              className="h-8 px-3 rounded-md border border-[#E6E2D9] bg-white text-xs font-semibold text-[#4A4740] shadow-xs hover:bg-[#FAF9F6]"
            >
              Download Summary Excel
            </button>
            <button
              onClick={handleDownloadSummaryPNG}
              className="h-8 px-3 rounded-md border border-[#E6E2D9] bg-white text-xs font-semibold text-[#4A4740] shadow-xs hover:bg-[#FAF9F6]"
            >
              Download Summary PNG
            </button>
          </div>
        </div>

        <div id="tasksTableContainer" className="overflow-x-auto">
          {!tasks.length ? (
            <div className="p-8 text-center text-sm text-[#7A756C]">
              {isLoading ? 'Loading tasks...' : 'No tasks assigned yet.'}
            </div>
          ) : (
            <table className="w-full border-collapse table-fixed text-sm">
              <thead>
                <tr className="bg-[#FBFAF7] border-b border-[#E6E2D9] text-[10.5px] font-bold text-[#7A756C] uppercase tracking-wider select-none">
                  <th
                    onClick={() => toggleSort('name')}
                    style={{ width: colWidths['task_col_0'] || 240 }}
                    className="p-3.5 text-left cursor-pointer hover:text-[#9C4C22] relative group"
                  >
                    Name {sortKey === 'name' ? (sortDir === 'asc' ? '▲' : '▼') : '▲'}
                  </th>
                  <th
                    style={{ width: colWidths['task_col_1'] || (isAdmin ? 220 : 280) }}
                    className="p-3.5 text-left"
                  >
                    Latest update
                  </th>
                  <th
                    onClick={() => toggleSort('created_at')}
                    style={{ width: colWidths['task_col_2'] || 120 }}
                    className="p-3.5 text-left cursor-pointer hover:text-[#9C4C22]"
                  >
                    Assign date {sortKey === 'created_at' ? (sortDir === 'asc' ? '▲' : '▼') : '▲'}
                  </th>
                  {isAdmin && (
                    <th
                      onClick={() => toggleSort('assignee')}
                      style={{ width: colWidths['task_col_3'] || 180 }}
                      className="p-3.5 text-left cursor-pointer hover:text-[#9C4C22]"
                    >
                      Assigned person {sortKey === 'assignee' ? (sortDir === 'asc' ? '▲' : '▼') : '▲'}
                    </th>
                  )}
                  <th style={{ width: 280 }} className="p-3.5 text-right">
                    Options
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFEDE7]">
                {sortedTasks.map((t) => {
                  const isExpanded = expandedTaskId === t.id;
                  const isEditing = editingTaskId === t.id;
                  const assignDate = t.created_at ? t.created_at.slice(0, 10) : '—';
                  const deadlineTxt = t.deadline ? `Due ${t.deadline}` : '';
                  const latest = latestUpdates[t.id];

                  // Assignee names
                  const whoIds = (t.assignees && t.assignees.length > 0)
                    ? t.assignees
                    : (t.assigned_to ? [t.assigned_to] : []);
                  const whoNames = whoIds
                    .map((id) => members.find((m) => m.id === id)?.name)
                    .filter(Boolean);

                  if (isEditing) {
                    return (
                      <tr key={t.id} className="bg-[#FAF9F6]">
                        <td colSpan={isAdmin ? 5 : 4} className="p-4">
                          <div className="flex gap-2 items-center flex-wrap">
                            <input
                              type="text"
                              value={editTaskData.name}
                              onChange={(e) =>
                                setEditTaskData((prev) => ({ ...prev, name: e.target.value }))
                              }
                              className="grow min-w-[200px] h-9 border border-[#E6E2D9] rounded-md px-3 text-sm"
                            />
                            <input
                              type="text"
                              value={editTaskData.details}
                              onChange={(e) =>
                                setEditTaskData((prev) => ({ ...prev, details: e.target.value }))
                              }
                              placeholder="Details (optional)"
                              className="grow min-w-[220px] h-9 border border-[#E6E2D9] rounded-md px-3 text-xs"
                            />
                            <input
                              type="date"
                              value={editTaskData.deadline}
                              onChange={(e) =>
                                setEditTaskData((prev) => ({ ...prev, deadline: e.target.value }))
                              }
                              className="h-9 border border-[#E6E2D9] rounded-md px-2 text-xs"
                            />
                            <button
                              onClick={() => saveTaskEdit(t.id)}
                              className="text-xs font-semibold text-[#9C4C22] px-2 py-1"
                            >
                              Save
                            </button>
                            <button
                              onClick={() => setEditingTaskId(null)}
                              className="text-xs font-semibold text-[#7A756C] px-2 py-1"
                            >
                              Cancel
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <React.Fragment key={t.id}>
                      <tr
                        className={`transition-colors ${
                          isExpanded ? 'bg-[#FBF3EC]' : 'hover:bg-[#FCFBF8]'
                        }`}
                      >
                        {/* Name Cell */}
                        <td className="p-4 align-top break-words">
                          <div className="font-semibold text-[#1C1A17]">{t.name}</div>
                          <div className="text-[11.5px] text-[#A9A49B] font-mono mt-1">
                            {t.code}
                            {deadlineTxt && ` · ${deadlineTxt}`}
                          </div>
                        </td>

                        {/* Latest Update */}
                        <td className="p-4 align-top text-xs text-[#7A756C] break-words">
                          {latest ? (
                            <div>
                              <div className="line-clamp-2 leading-relaxed text-[#4A4740]">
                                {latest.kind === 'grid' ? '▦ Grid update' : latest.note}
                              </div>
                              <div className="text-[11px] text-[#A9A49B] mt-1 font-mono">
                                {latest.entry_date}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[#C9C4B8]">—</span>
                          )}
                        </td>

                        {/* Assign Date */}
                        <td className="p-4 align-top text-xs text-[#7A756C] whitespace-nowrap">
                          {assignDate}
                        </td>

                        {/* Assignee Cell (Admin interactive) */}
                        {isAdmin && (
                          <td className="p-4 align-top text-xs relative">
                            <button
                              type="button"
                              onClick={() =>
                                setWhoOpenTaskId((prev) => (prev === t.id ? null : t.id))
                              }
                              className="w-full text-left border border-[#E6E2D9] rounded-md bg-white text-[#1C1A17] text-xs p-1.5 min-h-[32px] relative shadow-xs hover:border-[#CFC9BD]"
                            >
                              {whoNames.length ? (
                                whoNames.map((name, i) => (
                                  <span
                                    key={i}
                                    className="inline-block bg-[#FBF3EC] text-[#9C4C22] rounded px-1.5 py-0.5 text-[11px] font-semibold mr-1 mb-0.5"
                                  >
                                    {name}
                                  </span>
                                ))
                              ) : (
                                <span className="text-[#A9A49B]">Unassigned</span>
                              )}
                              <span className="absolute right-2 top-2 text-[10px] text-[#7A756C]">
                                ▾
                              </span>
                            </button>

                            {/* Assignee dropdown panel */}
                            {whoOpenTaskId === t.id && (
                              <div className="absolute z-30 left-4 top-14 w-52 bg-white border border-[#E6E2D9] rounded-lg shadow-xl p-2 space-y-1">
                                <div className="text-[10px] font-bold uppercase text-[#7A756C] px-2 py-1">
                                  Select assignees
                                </div>
                                {members.map((m) => {
                                  const checked = whoIds.includes(m.id);
                                  return (
                                    <label
                                      key={m.id}
                                      className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs cursor-pointer ${
                                        checked
                                          ? 'bg-[#FBF3EC] font-semibold text-[#9C4C22]'
                                          : 'hover:bg-[#F7F5F0] text-[#1C1A17]'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleAssignee(t.id, m.id)}
                                        className="rounded border-[#E6E2D9] accent-[#C1622E]"
                                      />
                                      <span>
                                        {m.name}
                                        {m.role === 'admin' ? ' (you)' : ''}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        )}

                        {/* Options */}
                        <td className="p-4 align-top">
                          <div className="flex items-center justify-end gap-2 flex-wrap">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                                t.status === 'open'
                                  ? 'bg-[#EDEBE4] text-[#6E6A62]'
                                  : t.status === 'in_progress'
                                  ? 'bg-[#FAEBCE] text-[#8A5D17]'
                                  : t.status === 'completed'
                                  ? 'bg-[#DCEDE2] text-[#2F6B49]'
                                  : 'bg-[#E4E1DA] text-[#4A4740]'
                              }`}
                            >
                              {t.status.replace('_', ' ')}
                            </span>

                            <button
                              onClick={() => startEditTask(t)}
                              className="text-xs font-semibold text-[#9C4C22] px-1 hover:underline"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => deleteTask(t.id)}
                              className="text-xs font-semibold text-[#B5432E] px-1 hover:underline"
                            >
                              Delete
                            </button>
                            <button
                              onClick={() => handleToggleTask(t.id)}
                              className="text-xs font-semibold text-[#9C4C22] px-1 hover:underline"
                            >
                              {isExpanded ? '▲ Hide' : '▼ See more'}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Detail Drawer */}
                      {isExpanded && (
                        <tr>
                          <td colSpan={isAdmin ? 5 : 4} className="p-0 border-b-0">
                            <div className="bg-[#FBFAF7] p-5 border-b border-[#EFEDE7] shadow-inner space-y-4">
                              {/* Action Row */}
                              <div className="flex items-center justify-between gap-3 flex-wrap">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={() =>
                                      setUpdateMode((prev) => ({ ...prev, [t.id]: 'line' }))
                                    }
                                    className={`h-7 px-3 rounded border text-xs font-semibold transition-all ${
                                      (updateMode[t.id] || 'line') === 'line'
                                        ? 'bg-[#4A4740] text-white border-[#4A4740]'
                                        : 'bg-white text-[#4A4740] border-[#D3CEC3] hover:bg-[#F7F5F0]'
                                    }`}
                                  >
                                    Update in Line
                                  </button>
                                  <button
                                    onClick={() =>
                                      setUpdateMode((prev) => ({ ...prev, [t.id]: 'grid' }))
                                    }
                                    className={`h-7 px-3 rounded border text-xs font-semibold transition-all ${
                                      updateMode[t.id] === 'grid'
                                        ? 'bg-[#4A4740] text-white border-[#4A4740]'
                                        : 'bg-white text-[#4A4740] border-[#D3CEC3] hover:bg-[#F7F5F0]'
                                    }`}
                                  >
                                    Update in Grid
                                  </button>
                                </div>

                                <div className="flex items-center gap-2 flex-wrap">
                                  {/* Completion / Close buttons */}
                                  {t.status === 'closed' ? (
                                    <span className="text-[10px] font-bold px-3 py-1 rounded-full uppercase tracking-wider bg-[#E4E1DA] text-[#4A4740]">
                                      CLOSED {t.closed_at ? `· ${t.closed_at.slice(0, 10)}` : ''}
                                    </span>
                                  ) : t.status === 'completed' ? (
                                    isAdmin ? (
                                      <button
                                        onClick={() => handleCloseTask(t.id)}
                                        className="h-8 px-3 rounded-lg text-xs font-semibold bg-[#4A4740] text-white shadow-xs hover:bg-[#33312C] transition-all"
                                      >
                                        🔒 Close task
                                      </button>
                                    ) : (
                                      <span className="text-[10px] font-bold px-3 py-1 rounded-full uppercase tracking-wider bg-[#DCEDE2] text-[#2F6B49]">
                                        COMPLETED — with admin
                                      </span>
                                    )
                                  ) : (
                                    <button
                                      onClick={() => handleMarkComplete(t.id)}
                                      className="h-8 px-3 rounded-lg text-xs font-semibold bg-[#3D7A56] text-white shadow-xs hover:bg-[#2F6B49] transition-all"
                                    >
                                      ✓ Mark as Complete
                                    </button>
                                  )}

                                  <button
                                    onClick={() => handleDownloadTaskExcel(t.id)}
                                    className="h-8 px-3 rounded-md border border-[#E6E2D9] bg-white text-xs font-semibold text-[#4A4740] shadow-xs hover:bg-[#FAF9F6]"
                                  >
                                    Download Excel
                                  </button>
                                  <button
                                    onClick={() => handleDownloadTaskPNG(t)}
                                    className="h-8 px-3 rounded-md border border-[#E6E2D9] bg-white text-xs font-semibold text-[#4A4740] shadow-xs hover:bg-[#FAF9F6]"
                                  >
                                    Download PNG
                                  </button>

                                  <select
                                    value={t.status}
                                    onChange={(e) =>
                                      updateTaskStatus(t.id, e.target.value as TaskStatus)
                                    }
                                    className="h-8 border border-[#E6E2D9] rounded-md px-2 text-xs bg-white focus:outline-none"
                                  >
                                    <option value="open">Open</option>
                                    <option value="in_progress">In progress</option>
                                    <option value="completed">Completed</option>
                                    <option value="closed">Closed</option>
                                  </select>
                                </div>
                              </div>

                              {/* Task Details Box */}
                              <div className="bg-white border border-[#E6E2D9] rounded-lg p-3.5 shadow-xs">
                                <div className="flex items-center justify-between mb-1.5">
                                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#7A756C]">
                                    Details
                                  </span>
                                  {editingDetailsTaskId === t.id ? (
                                    <div className="space-x-2">
                                      <button
                                        onClick={() => saveDetails(t.id)}
                                        className="text-xs font-semibold text-[#9C4C22]"
                                      >
                                        Save
                                      </button>
                                      <button
                                        onClick={() => setEditingDetailsTaskId(null)}
                                        className="text-xs font-semibold text-[#7A756C]"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      onClick={() => {
                                        setEditingDetailsTaskId(t.id);
                                        setDetailsInputVal(t.details || '');
                                      }}
                                      className="text-xs font-semibold text-[#9C4C22] hover:underline"
                                    >
                                      {t.details ? 'Edit' : '+ Add details'}
                                    </button>
                                  )}
                                </div>

                                {editingDetailsTaskId === t.id ? (
                                  <textarea
                                    value={detailsInputVal}
                                    onChange={(e) => setDetailsInputVal(e.target.value)}
                                    placeholder="Background, scope, links, anything worth keeping with this task…"
                                    rows={3}
                                    className="w-full border border-[#E6E2D9] rounded-md p-2 text-xs text-[#1C1A17] focus:outline-none focus:border-[#C1622E]"
                                  />
                                ) : (
                                  <div
                                    className={`text-xs leading-relaxed whitespace-pre-wrap ${
                                      t.details ? 'text-[#4A4740]' : 'text-[#A9A49B] italic'
                                    }`}
                                  >
                                    {t.details || 'No details added — optional.'}
                                  </div>
                                )}
                              </div>

                              {/* Grid Editor (if grid mode is on) */}
                              {updateMode[t.id] === 'grid' && (
                                <GridEditor
                                  gridId={`grid-${t.id}`}
                                  colWidths={colWidths}
                                  onColWidthChange={handleColWidthChange}
                                  onChange={(newGrid) =>
                                    setActiveGridData((prev) => ({
                                      ...prev,
                                      [t.id]: newGrid,
                                    }))
                                  }
                                />
                              )}

                              {/* Update Posting Form */}
                              <div className="flex items-center gap-2 flex-wrap">
                                {updateMode[t.id] !== 'grid' && (
                                  <input
                                    type="text"
                                    value={updateNote[t.id] || ''}
                                    onChange={(e) =>
                                      setUpdateNote((prev) => ({
                                        ...prev,
                                        [t.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Add an update on this task…"
                                    className="grow min-w-[240px] h-9 border border-[#E6E2D9] rounded-lg px-3 text-xs bg-white focus:outline-none focus:border-[#C1622E]"
                                  />
                                )}
                                <input
                                  type="date"
                                  value={updateDate[t.id] || todayISO()}
                                  onChange={(e) =>
                                    setUpdateDate((prev) => ({
                                      ...prev,
                                      [t.id]: e.target.value,
                                    }))
                                  }
                                  className="h-9 border border-[#E6E2D9] rounded-lg px-2 text-xs bg-white text-[#4A4740] focus:outline-none"
                                />
                                <input
                                  type="file"
                                  onChange={(e) =>
                                    setFileAttachments((prev) => ({
                                      ...prev,
                                      [t.id]: e.target.files?.[0] || null,
                                    }))
                                  }
                                  className="text-xs text-[#7A756C] max-w-[190px]"
                                />
                                <button
                                  onClick={() => handlePostUpdate(t.id)}
                                  disabled={isPostingUpdate[t.id]}
                                  className="h-9 px-4 bg-[#C1622E] hover:bg-[#9C4C22] text-white text-xs font-semibold rounded-lg shadow-xs active:translate-y-px transition-all disabled:opacity-50"
                                >
                                  {isPostingUpdate[t.id] ? 'Posting...' : 'Post'}
                                </button>
                              </div>

                              {/* Timeline of updates */}
                              <div className="pt-3 space-y-4">
                                {(taskUpdates[t.id] || []).length === 0 ? (
                                  <div className="text-xs text-[#7A756C] italic">
                                    No updates yet.
                                  </div>
                                ) : (
                                  (taskUpdates[t.id] || []).map((u, idx) => {
                                    const isEditingThis = editingUpdateId === u.id;

                                    if (isEditingThis) {
                                      return (
                                        <div key={u.id} className="flex gap-3 text-xs bg-white p-3 rounded-lg border border-[#E6E2D9]">
                                          <div className="grow space-y-2">
                                            <div className="flex gap-2">
                                              <input
                                                type="date"
                                                value={editUpdDate}
                                                onChange={(e) => setEditUpdDate(e.target.value)}
                                                className="h-8 border border-[#E6E2D9] rounded px-2 text-xs"
                                              />
                                              <input
                                                type="text"
                                                value={editUpdNote}
                                                onChange={(e) => setEditUpdNote(e.target.value)}
                                                className="grow h-8 border border-[#E6E2D9] rounded px-2 text-xs"
                                              />
                                            </div>
                                            <div className="flex items-center gap-3">
                                              {u.attachment_url && (
                                                <label className="text-xs text-[#7A756C]">
                                                  <input
                                                    type="checkbox"
                                                    checked={editUpdRemoveAtt}
                                                    onChange={(e) =>
                                                      setEditUpdRemoveAtt(e.target.checked)
                                                    }
                                                    className="mr-1"
                                                  />
                                                  Remove existing attachment
                                                </label>
                                              )}
                                              <input
                                                type="file"
                                                onChange={(e) =>
                                                  setEditUpdFile(e.target.files?.[0] || null)
                                                }
                                                className="text-xs"
                                              />
                                            </div>
                                            <div className="space-x-2 pt-1">
                                              <button
                                                onClick={() => saveUpdateEdit(t.id, u.id)}
                                                className="font-semibold text-[#9C4C22]"
                                              >
                                                Save
                                              </button>
                                              <button
                                                onClick={() => setEditingUpdateId(null)}
                                                className="font-semibold text-[#7A756C]"
                                              >
                                                Cancel
                                              </button>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    }

                                    return (
                                      <div key={u.id} className="flex gap-3">
                                        {/* Dot & line */}
                                        <div className="flex flex-col items-center">
                                          <div
                                            className={`w-2.5 h-2.5 rounded-full mt-1.5 shadow-xs ${
                                              idx === 0 ? 'bg-[#C1622E]' : 'bg-[#D8D4CA]'
                                            }`}
                                          />
                                          {idx < (taskUpdates[t.id]?.length || 0) - 1 && (
                                            <div className="w-0.5 grow bg-[#E6E2D9] mt-1" />
                                          )}
                                        </div>

                                        {/* Body */}
                                        <div className="grow min-w-0 pb-3">
                                          <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0 grow">
                                              <div className="text-xs font-bold text-[#4A4740]">
                                                {u.entry_date}
                                              </div>

                                              {u.kind === 'grid' && u.grid_data ? (
                                                <div className="mt-1.5">
                                                  <GridView
                                                    gridData={u.grid_data}
                                                    colWidths={colWidths}
                                                  />
                                                </div>
                                              ) : (
                                                <div className="text-xs text-[#1C1A17] mt-1 leading-relaxed whitespace-pre-wrap">
                                                  {u.note}
                                                </div>
                                              )}

                                              {u.attachment_url && (
                                                <div className="text-xs text-[#9C4C22] mt-1 font-medium">
                                                  📎{' '}
                                                  <a
                                                    href={u.attachment_url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="underline hover:text-[#C1622E]"
                                                  >
                                                    {u.attachment_name || 'View Attachment'}
                                                  </a>
                                                </div>
                                              )}
                                            </div>

                                            {/* Actions */}
                                            <div className="flex items-center gap-1.5 shrink-0">
                                              {u.kind === 'grid' && (
                                                <>
                                                  <button
                                                    onClick={() => handleDownloadGridExcel(u)}
                                                    title="Download this grid as Excel"
                                                    className="w-7 h-7 rounded border border-[#E6E2D9] bg-white flex items-center justify-center text-[#2F6B49] hover:bg-[#FAF9F6] shadow-xs"
                                                  >
                                                    📊
                                                  </button>
                                                  <button
                                                    onClick={() => handleDownloadGridPNG(u)}
                                                    title="Download this grid as PNG"
                                                    className="w-7 h-7 rounded border border-[#E6E2D9] bg-white flex items-center justify-center text-[#2F5580] hover:bg-[#FAF9F6] shadow-xs"
                                                  >
                                                    🖼️
                                                  </button>
                                                </>
                                              )}
                                              <button
                                                onClick={() => startEditUpdate(u)}
                                                className="text-[11px] font-semibold text-[#9C4C22] hover:underline px-1"
                                              >
                                                Edit
                                              </button>
                                              <button
                                                onClick={() => deleteUpdate(t.id, u.id)}
                                                className="text-[11px] font-semibold text-[#B5432E] hover:underline px-1"
                                              >
                                                Delete
                                              </button>
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    );
                                  })
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

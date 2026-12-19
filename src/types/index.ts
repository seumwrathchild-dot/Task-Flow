export type UserRole = 'admin' | 'member';

export interface UserProfile {
  id: string;
  name: string;
  login_id: string;
  role: UserRole;
  created_at?: string;
}

export type TaskStatus = 'open' | 'in_progress' | 'completed' | 'closed';

export interface TaskItem {
  id: string;
  code: string;
  name: string;
  assigned_to: string;
  assignees?: string[] | null;
  created_by?: string;
  status: TaskStatus;
  deadline?: string | null;
  details?: string | null;
  created_at: string;
  completed_at?: string | null;
  closed_at?: string | null;
  assignee?: { name: string } | null;
}

export interface GridCellData {
  v: string;
  bg?: string;
  b?: boolean;
  i?: boolean;
  bd?: boolean;
  span?: number;
  rowSpan?: number;
  hidden?: boolean;
}

export type GridRowData = (GridCellData | string)[];

export interface TaskUpdateItem {
  id: string;
  task_id: string;
  note: string;
  entry_date: string;
  created_by?: string;
  created_at?: string;
  attachment_url?: string | null;
  attachment_name?: string | null;
  kind?: 'line' | 'grid';
  grid_data?: GridRowData[] | null;
}

export interface GridSelectionRange {
  gridId: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

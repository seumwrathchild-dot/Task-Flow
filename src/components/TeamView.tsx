import React, { useState } from 'react';
import { UserProfile } from '../types';
import { supabase } from '../lib/supabase';

interface TeamViewProps {
  currentUser: UserProfile;
  members: UserProfile[];
  onRefreshMembers: () => Promise<void>;
  openModal: (cfg: any) => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export function TeamView({
  currentUser,
  members,
  onRefreshMembers,
  openModal,
  showToast,
}: TeamViewProps) {
  const [newName, setNewName] = useState('');
  const [newLoginId, setNewLoginId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [isAdding, setIsAdding] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editLoginId, setEditLoginId] = useState('');
  const [editRole, setEditRole] = useState<'member' | 'admin'>('member');

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newLoginId.trim() || !newPassword.trim()) {
      showToast('Please fill in all member fields.', 'error');
      return;
    }

    setIsAdding(true);
    try {
      const { error } = await supabase.rpc('tt_add_member', {
        p_name: newName.trim(),
        p_login_id: newLoginId.trim(),
        p_password: newPassword,
        p_role: newRole,
      });

      if (error) {
        showToast(error.message || 'That login ID might already be taken.', 'error');
        return;
      }

      setNewName('');
      setNewLoginId('');
      setNewPassword('');
      setNewRole('member');
      showToast('Team member added successfully.', 'success');
      await onRefreshMembers();
    } catch (err: any) {
      showToast(err.message || 'Failed to add member.', 'error');
    } finally {
      setIsAdding(false);
    }
  };

  const startEdit = (m: UserProfile) => {
    setEditingMemberId(m.id);
    setEditName(m.name);
    setEditLoginId(m.login_id);
    setEditRole(m.role);
  };

  const cancelEdit = () => {
    setEditingMemberId(null);
  };

  const saveEdit = async (id: string) => {
    if (!editName.trim() || !editLoginId.trim()) {
      showToast('Name and Login ID cannot be empty.', 'error');
      return;
    }

    try {
      const { error } = await supabase
        .from('tt_profiles')
        .update({
          name: editName.trim(),
          login_id: editLoginId.trim(),
          role: editRole,
        })
        .eq('id', id);

      if (error) {
        showToast(error.message || 'Failed to update member.', 'error');
        return;
      }

      setEditingMemberId(null);
      showToast('Member profile updated.', 'success');
      await onRefreshMembers();
    } catch (err: any) {
      showToast(err.message || 'Error updating member.', 'error');
    }
  };

  const handleResetPassword = (member: UserProfile) => {
    openModal({
      isOpen: true,
      title: `Reset password for ${member.name}`,
      message: 'Enter a new temporary password for this team member:',
      type: 'prompt',
      placeholder: 'New password...',
      confirmText: 'Reset Password',
      onConfirm: async (newPw?: string) => {
        if (!newPw || !newPw.trim()) {
          showToast('Password cannot be empty.', 'error');
          return;
        }
        try {
          const { error } = await supabase.rpc('tt_reset_password', {
            p_profile_id: member.id,
            p_new_password: newPw.trim(),
          });
          if (error) throw error;
          showToast(`Password updated for ${member.name}.`, 'success');
        } catch (err: any) {
          showToast(err.message || 'Failed to reset password.', 'error');
        }
      },
    });
  };

  const handleRemoveMember = (member: UserProfile) => {
    openModal({
      isOpen: true,
      title: `Remove ${member.name}?`,
      message: 'Their assigned tasks will remain in the system but become unassigned.',
      type: 'confirm',
      danger: true,
      confirmText: 'Remove Member',
      onConfirm: async () => {
        try {
          const { error } = await supabase.from('tt_profiles').delete().eq('id', member.id);
          if (error) throw error;
          showToast(`Removed ${member.name}.`, 'success');
          await onRefreshMembers();
        } catch (err: any) {
          showToast(err.message || 'Failed to remove member.', 'error');
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between pb-2">
        <h1 className="text-2xl font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
          Team Management
        </h1>
      </div>

      {/* Add Member Card */}
      <div className="bg-white border border-[#E6E2D9] rounded-xl overflow-hidden shadow-xs">
        <div className="p-5 border-b border-[#EFEDE7] bg-[#FEFDFB]">
          <h3 className="text-sm font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
            Add a team member
          </h3>
          <p className="text-xs text-[#7A756C] mt-0.5">
            Create an account and assign a role for your organization.
          </p>
        </div>

        <form onSubmit={handleAddMember} className="p-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                Full name
              </label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Nusrat Ahmed"
                className="w-full h-10 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                Login ID
              </label>
              <input
                type="text"
                value={newLoginId}
                onChange={(e) => setNewLoginId(e.target.value)}
                placeholder="e.g. nusrat.a"
                className="w-full h-10 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                Temporary password
              </label>
              <input
                type="text"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="e.g. Welcome123"
                className="w-full h-10 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] focus:ring-2 focus:ring-[#C1622E]/15 transition-all"
              />
            </div>

            <div className="flex gap-2.5">
              <div className="grow">
                <label className="block text-xs font-semibold text-[#4A4740] mb-1.5">
                  Role
                </label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as 'member' | 'admin')}
                  className="w-full h-10 px-3 border border-[#E6E2D9] rounded-lg text-sm bg-white focus:outline-none focus:border-[#C1622E] transition-all"
                >
                  <option value="member">Team member</option>
                  <option value="admin">Admin</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={isAdding}
                className="h-10 px-5 bg-[#C1622E] hover:bg-[#9C4C22] text-white text-xs font-bold rounded-lg shadow-sm self-end active:translate-y-px transition-all disabled:opacity-50"
              >
                {isAdding ? 'Adding...' : '+ Add'}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Members List */}
      <div className="bg-white border border-[#E6E2D9] rounded-xl overflow-hidden shadow-xs">
        <div className="p-5 border-b border-[#EFEDE7] bg-[#FEFDFB] flex items-center justify-between">
          <h3 className="text-sm font-bold font-['Space_Grotesk'] text-[#1C1A17] tracking-tight">
            All members ({members.length})
          </h3>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E6E2D9] bg-[#FBFAF7] text-[10.5px] font-bold uppercase tracking-wider text-[#7A756C]">
                <th className="py-3 px-5">Name</th>
                <th className="py-3 px-5">Login ID</th>
                <th className="py-3 px-5">Role</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEDE7]">
              {members.map((m) => {
                const isEditing = editingMemberId === m.id;
                const isCurrent = m.id === currentUser.id;

                if (isEditing) {
                  return (
                    <tr key={m.id} className="bg-[#FAF9F6]">
                      <td className="py-3 px-5">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="h-8 w-full max-w-[200px] border border-[#E6E2D9] rounded-md px-2 text-xs"
                        />
                      </td>
                      <td className="py-3 px-5">
                        <input
                          type="text"
                          value={editLoginId}
                          onChange={(e) => setEditLoginId(e.target.value)}
                          className="h-8 w-full max-w-[160px] border border-[#E6E2D9] rounded-md px-2 text-xs font-mono"
                        />
                      </td>
                      <td className="py-3 px-5">
                        <select
                          value={editRole}
                          onChange={(e) => setEditRole(e.target.value as 'member' | 'admin')}
                          className="h-8 border border-[#E6E2D9] rounded-md px-2 text-xs"
                        >
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                        </select>
                      </td>
                      <td className="py-3 px-5 text-right space-x-2">
                        <button
                          onClick={() => saveEdit(m.id)}
                          className="text-xs font-semibold text-[#9C4C22] hover:underline"
                        >
                          Save
                        </button>
                        <button
                          onClick={cancelEdit}
                          className="text-xs font-semibold text-[#7A756C] hover:underline"
                        >
                          Cancel
                        </button>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr key={m.id} className="hover:bg-[#FCFBF8] transition-colors">
                    <td className="py-3.5 px-5 font-medium text-[#1C1A17]">
                      {m.name}
                      {isCurrent && (
                        <span className="ml-1.5 text-xs text-[#7A756C] font-normal">
                          (You)
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-5 font-mono text-xs text-[#4A4740]">
                      {m.login_id}
                    </td>
                    <td className="py-3.5 px-5">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full tracking-wider uppercase ${
                          m.role === 'admin'
                            ? 'bg-[#E6DCF2] text-[#59397F]'
                            : 'bg-[#DCEDE2] text-[#2F6B49]'
                        }`}
                      >
                        {m.role}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right space-x-3">
                      <button
                        onClick={() => startEdit(m)}
                        className="text-xs font-semibold text-[#9C4C22] hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleResetPassword(m)}
                        className="text-xs font-semibold text-[#4A4740] hover:underline"
                      >
                        Reset password
                      </button>
                      {!isCurrent && (
                        <button
                          onClick={() => handleRemoveMember(m)}
                          className="text-xs font-semibold text-[#B5432E] hover:underline"
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

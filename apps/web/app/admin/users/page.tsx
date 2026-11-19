"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell, input } from "@/components/admin/AdminShell";
import { adminApi, type AdminUserRow } from "@/lib/adminApi";

/** ADMIN only (the API returns 403 to editors): invite, change role, deactivate. */
export default function Users() {
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("EDITOR");
  const [temp, setTemp] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const load = useCallback(() => adminApi.users().then(setUsers).catch((e) => toast.error((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  const update = (id: string, b: { role?: string; active?: boolean }) => adminApi.updateUser(id, b).then(load).catch((e) => toast.error((e as Error).message));

  return (
    <AdminShell title="Users">
      <form onSubmit={(e) => { e.preventDefault(); adminApi.invite(email, role).then((r) => { setTemp(r); setEmail(""); void load(); }).catch((err) => toast.error((err as Error).message)); }} className="flex flex-wrap gap-2">
        <input type="email" required placeholder="email@example.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={`${input} max-w-xs`} />
        <select aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)} className={`${input} max-w-[140px]`}><option>EDITOR</option><option>ADMIN</option></select>
        <button className="pill pill-solid">Invite</button>
      </form>
      {temp && (
        <div role="status" className="mt-4 rounded-lg border border-warn/50 p-4 text-sm">
          Temporary password for <b>{temp.email}</b> (shown once, share it privately; they must change it on first sign-in):
          <code className="ml-2 rounded bg-white/10 px-2 py-1 font-mono">{temp.temporaryPassword}</code>
        </div>
      )}
      <table className="mt-8 w-full text-left text-sm">
        <thead className="label text-[10px] text-text-muted"><tr><th className="py-2">Email</th><th>Role</th><th>Status</th><th /></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className="border-t border-[var(--border)]">
              <td className="py-3">{u.email}{u.mustChangePassword && <span className="ml-2 text-xs text-warn">must change password</span>}</td>
              <td><select aria-label={`Role of ${u.email}`} value={u.role} onChange={(e) => void update(u.id, { role: e.target.value })} className={`${input} w-32`}><option>EDITOR</option><option>ADMIN</option></select></td>
              <td>{u.active ? "active" : <span className="text-text-muted">deactivated</span>}</td>
              <td className="text-right"><button onClick={() => void update(u.id, { active: !u.active })} className="pill pill-glass h-8 text-xs">{u.active ? "Deactivate" : "Reactivate"}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </AdminShell>
  );
}

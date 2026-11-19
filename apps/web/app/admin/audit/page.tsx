"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { adminApi, type AuditRow } from "@/lib/adminApi";

/** ADMIN only: who changed what, when (latest 200). */
export default function Audit() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  useEffect(() => { adminApi.audit().then(setRows).catch((e) => toast.error((e as Error).message)); }, []);
  return (
    <AdminShell title="Audit log">
      <table className="w-full text-left text-sm">
        <thead className="label text-[10px] text-text-muted"><tr><th className="py-2">When</th><th>Who</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-[var(--border)] align-top">
              <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs text-text-muted">{new Date(r.createdAt).toLocaleString()}</td>
              <td className="pr-4">{r.user?.email ?? "system"}</td>
              <td className="pr-4 font-mono text-xs">{r.action}</td>
              <td className="pr-4 text-xs text-text-muted">{r.entity}</td>
              <td className="max-w-md truncate font-mono text-xs text-text-muted" title={JSON.stringify(r.diff)}>{JSON.stringify(r.diff)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </AdminShell>
  );
}

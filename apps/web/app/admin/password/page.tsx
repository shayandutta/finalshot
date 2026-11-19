"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthCard, field } from "@/components/admin/AuthCard";
import { adminApi } from "@/lib/adminApi";

/** Forced on first login (SPEC_ADDENDUM_2 §3.1); also reachable later to change it. */
export default function ChangePassword() {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== repeat) return setError("the new passwords don't match");
    try {
      await adminApi.changePassword(current, next);
      router.replace("/admin");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <AuthCard title="New password">
      <p className="mb-6 text-sm text-text-muted">Choose a password only you know (at least 12 characters). Other devices will be signed out.</p>
      <form onSubmit={submit} className="space-y-3">
        <input type="password" autoComplete="current-password" required placeholder="Current password" aria-label="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} className={field} />
        <input type="password" autoComplete="new-password" required minLength={12} placeholder="New password" aria-label="New password" value={next} onChange={(e) => setNext(e.target.value)} className={field} />
        <input type="password" autoComplete="new-password" required minLength={12} placeholder="Repeat new password" aria-label="Repeat new password" value={repeat} onChange={(e) => setRepeat(e.target.value)} className={field} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <button className="pill pill-solid w-full justify-center">Save password <span aria-hidden>↗</span></button>
      </form>
    </AuthCard>
  );
}

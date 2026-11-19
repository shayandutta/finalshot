"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AuthCard, field } from "@/components/admin/AuthCard";
import { adminApi } from "@/lib/adminApi";

export default function AdminLogin() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const me = await adminApi.login(email, password);
      router.replace(me.mustChangePassword ? "/admin/password" : "/admin");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Sign in">
      <form onSubmit={submit} className="space-y-3">
        <input type="email" autoComplete="username" required placeholder="Email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
        <input type="password" autoComplete="current-password" required placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} className={field} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <button disabled={busy} className="pill pill-solid w-full justify-center disabled:opacity-50">Sign in <span aria-hidden>↗</span></button>
      </form>
    </AuthCard>
  );
}
